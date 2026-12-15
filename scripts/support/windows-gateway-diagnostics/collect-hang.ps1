param(
    [string]$LogDirectory,
    [string]$OutputDirectory
)

# Windows PowerShell 5.1. Passing a log directory is the offline replay mode:
# no local machine inventory, process launches or Explorer in that mode.
$ErrorActionPreference = 'Stop'
if (-not (Get-Command Read-DiagnosticTail -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'diagnostic-common.ps1')
}
$offline = [bool]$LogDirectory
if (-not $offline) {
    if ($env:OS -ne 'Windows_NT') { throw 'This collector requires Windows.' }
    $LogDirectory = Join-Path $env:APPDATA 'LobsterAI\logs'
}
$runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$runRoot = Join-Path ([IO.Path]::GetTempPath()) ('lobsterai-hang-' + $runId)
$report = Join-Path $runRoot 'report'
[void][IO.Directory]::CreateDirectory($report)
$issues = New-Object 'System.Collections.Generic.List[string]'
$lags = New-Object 'System.Collections.Generic.List[double]'
$starts = New-Object 'System.Collections.Generic.List[double]'
$stats = [ordered]@{
    schema = 1; startedAt = (Get-Date).ToString('o'); offline = $offline
    inputs = @(); skippedRemoteLines = 0; mux1006 = 0; displayTimeouts = 0
    samples = 0; unresponsiveSamples = 0; probe = 'skipped'
}

function Add-Issue($Stage, $Failure) {
    # Localized error messages and stacks can include user paths or log text.
    $issues.Add(('{0} / {1} / line {2}' -f $Stage, $Failure.Exception.GetType().Name, $Failure.InvocationInfo.ScriptLineNumber))
}

function Get-Durations($Values) {
    if ($Values.Count -eq 0) { return @{ count = 0 } }
    $ordered = @($Values | Sort-Object)
    $middle = [int][math]::Floor($ordered.Count / 2)
    $median = $ordered[$middle]
    if ($ordered.Count % 2 -eq 0) { $median = ($median + $ordered[$middle - 1]) / 2 }
    return [ordered]@{ count = $ordered.Count; medianMs = [math]::Round($median, 2); maxMs = $ordered[-1] }
}

function Read-LogWindow($Path, [int]$Limit) {
    $file = Get-Item -LiteralPath $Path
    $stats.inputs += [ordered]@{ file = $file.Name; bytes = $file.Length; tailOnly = ($file.Length -gt $Limit) }
    return Read-DiagnosticTail $file.FullName $Limit
}

function Export-RemoteTiming {
    $lastSpawn = @{}
    $writer = [IO.File]::CreateText((Join-Path $report 'remote-timing.jsonl'))
    try {
        # Rotated file first, so a launch spanning the rotation can still match.
        foreach ($name in 'remote.old.log', 'remote.log') {
            $source = Join-Path $LogDirectory $name
            if (-not [IO.File]::Exists($source)) { continue }
            try { $text = Read-LogWindow $source 10MB } catch { Add-Issue $name $_; continue }
            foreach ($line in ($text -split '\r?\n')) {
                if ($line.Length -gt 8192 -or -not $line.Contains('[RemotePerformance]') -or $line.Contains('"event":"summary"')) { continue }
                try {
                    if ($line -cnotmatch '"timestamp"\s*:\s*"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z)"') { continue }
                    $time = $Matches[1]
                    $record = ConvertFrom-Json -InputObject $line
                    if ($record.message -cne '[RemotePerformance]') { continue }
                    $f = $record.fields
                    if ([string]$f.stage -cnotmatch '^(main_loop|display_worker|display_snapshot|network_worker|projection_worker|live_worker|import_worker)$' -or
                        [string]$f.event -cnotmatch '^(spawn|ready|exit|event_loop_lag|instant|span|recovery_started|recovery_completed)$') { continue }
                    $row = [ordered]@{ timestamp = $time; stage = [string]$f.stage; event = [string]$f.event }
                    foreach ($key in 'pid','monotonicMs','lagMs','workerPid','spanId','elapsedMs','exitWaitMs','killToExitMs','activeCount','queuedCount','watchdogDelayMs','lastAliveAgeMs','suppressed') {
                        $v = $f.$key
                        if ($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal]) { $row[$key] = $v }
                    }
                    if ([string]$f.reason -cmatch '^(none|timeout|aborted|unavailable|worker_exit|parent_delay|parent_recovered|context_changed|stale|budget|inconsistent|child_error|ipc_error)$') {
                        $row.reason = [string]$f.reason
                    }
                    if ([string]$f.outcome -cmatch '^(succeeded|failed|unknown|cancelled)$') { $row.outcome = [string]$f.outcome }
                    $owner = [string]$row.pid
                    if ($row.stage -eq 'display_worker') {
                        if ($row.event -eq 'spawn' -and $owner) { $lastSpawn[$owner] = $row }
                        if ($row.event -eq 'span' -and $row.reason -eq 'timeout') { $stats.displayTimeouts++ }
                    }
                    if ($row.stage -eq 'main_loop' -and $row.event -eq 'event_loop_lag') {
                        if ($row.lagMs -gt 5000) { $lags.Add($row.lagMs) }
                        $active = @($f.active | Where-Object { $_.stage -eq 'display_worker' })
                        if ($active.Count -eq 1) {
                            $row.displaySpanId = [long]$active[0].spanId
                            $row.displayElapsedMs = [double]$active[0].elapsedMs
                            $spawn = $lastSpawn[$owner]
                            # Both values use the same monotonic clock. Never compare
                            # against UTC file times, a prior process or a second stall.
                            if ($spawn -and $null -ne $spawn.monotonicMs -and $null -ne $row.monotonicMs) {
                                $delta = $row.monotonicMs - $spawn.monotonicMs
                                if ($delta -ge 0 -and $delta -le 100 -and $row.displayElapsedMs -ge $delta) {
                                    $row.spawnWorkerPid = $spawn.workerPid
                                    $row.estimatedStartMs = [math]::Round($row.displayElapsedMs - $delta, 2)
                                    if ($row.lagMs -gt 5000) { $starts.Add($row.estimatedStartMs) }
                                    $lastSpawn.Remove($owner)
                                }
                            }
                        }
                    }
                    $writer.WriteLine((ConvertTo-Json -InputObject $row -Compress))
                } catch { $stats.skippedRemoteLines++ }
            }
        }
    } finally { $writer.Dispose() }
}

function Export-MainTiming {
    $writer = [IO.File]::CreateText((Join-Path $report 'main-timing.jsonl'))
    try {
        $files = @(Get-ChildItem -LiteralPath $LogDirectory -File -Filter 'main-*.log' |
            Where-Object { $_.Name -match '^main-[0-9]{4}-[0-9]{2}-[0-9]{2}(\.old)?\.log$' } |
            Sort-Object LastWriteTime -Descending | Select-Object -First 4 | Sort-Object LastWriteTime)
        foreach ($file in $files) {
            try { $text = Read-LogWindow $file.FullName 8MB } catch { Add-Issue $file.Name $_; continue }
            $diagnosticsTime = $null
            foreach ($line in ($text -split '\r?\n')) {
                if ($diagnosticsTime -and $line -match '^\s*eventLoopMaxMs:\s*([0-9.]+)\s*,?\s*$') {
                    $writer.WriteLine((ConvertTo-Json -Compress -InputObject ([ordered]@{
                        localTime = $diagnosticsTime; event = 'loop_max'; ms = [double]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture)
                    })))
                    $diagnosticsTime = $null
                }
                if ($line -notmatch '^\[([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:.]+)\] \[\w+\]\s+(.{1,240})') { continue }
                $diagnosticsTime = $null
                $row = [ordered]@{ localTime = $Matches[1] }
                $message = $Matches[2]
                # Extract only known markers and numeric fields. Never copy a
                # complete log line, even after redaction.
                if ($message -match '^\[RemoteDiagnostics\]') { $diagnosticsTime = $row.localTime; continue }
                elseif ($message -match '^LobsterAI started') { $row.event = 'app_start' }
                elseif ($message -match '^\[CloudSyncDefaultPolicy\] initialized policy=(fresh_default_on|legacy_default_off)') { $row.event = $Matches[1] }
                elseif ($message -match '^\[DSH\] Mux disconnected \(pid=(\d+), closeCode=(\d+)') {
                    $row.event = 'dsh_disconnect'; $row.workerPid = [long]$Matches[1]; $row.code = [int]$Matches[2]
                    if ($row.code -eq 1006) { $stats.mux1006++ }
                }
                elseif ($message -match '\[DshStartup\] pid=(\d+) stage=(spawn|ready-url|host-ready) (prepareMs|spawnToUrlMs|phaseMs)=(\d+)') {
                    $row.event = 'dsh_' + $Matches[2]; $row.workerPid = [long]$Matches[1]; $row[$Matches[3]] = [long]$Matches[4]
                    if ($message -match ' runtime=(\d+\.\d+\.\d+(?:-rc\.\d+)?) ') { $row.runtime = $Matches[1] }
                }
                elseif ($message -match '^\[Main\] window load watchdog: still loading after (\d+)ms') {
                    $row.event = 'window_watchdog'; $row.ms = [long]$Matches[1]
                }
                elseif ($message -match '^\[MemoryTelemetry\] trigger=\w+ ') {
                    $row.event = 'memory'
                    foreach ($item in [regex]::Matches($message, '\b(totalWsMb|combinedWsMb|mainRssMb|mainHeapMb|tabWsMb|gpuWsMb)=([0-9]+(?:\.[0-9]+)?)')) {
                        $row[$item.Groups[1].Value] = [double]::Parse($item.Groups[2].Value, [Globalization.CultureInfo]::InvariantCulture)
                    }
                }
                elseif ($message -match '^\[CoworkIPC\] listed filtered sessions; .*returned (\d+) in (\d+)ms') {
                    $row.event = 'list_sessions'; $row.returned = [int]$Matches[1]; $row.ms = [long]$Matches[2]
                }
                elseif ($message -match '^\[OpenClawTokenProxy\] LLM request started') { $row.event = 'request_start' }
                elseif ($message -match '^\[Renderer\]\[CoworkService\] initialization stage \w+ failed: .*timed out after (\d+)ms') {
                    $row.event = 'init_timeout'; $row.ms = [long]$Matches[1]
                }
                else { continue }
                $writer.WriteLine((ConvertTo-Json -InputObject $row -Compress))
            }
        }
    } finally { $writer.Dispose() }
}

function Read-InstallTiming {
    $files = @((Join-Path $LogDirectory 'install-timing.log'))
    if (-not $offline) {
        $files += Join-Path $env:APPDATA 'LobsterAI\install-timing.log'
        $files += Join-Path $env:ProgramData 'LobsterAI\install-timing.log'
    }
    foreach ($file in $files) {
        if (-not [IO.File]::Exists($file)) { continue }
        $version = $null
        foreach ($line in ((Read-LogWindow $file 1MB) -split '\r?\n')) {
            if ($line -match ' installer_version=([0-9]+\.[0-9]+\.[0-9]+) ') { $version = $Matches[1] }
            if ($line -match '^([0-9-]+ [0-9:]+) phase=install-complete .* scenario=(fresh-install|upgrade|update|reinstall)\b') {
                [ordered]@{ localTime = $Matches[1]; scenario = $Matches[2]; version = $version }
            }
        }
    }
}

function Get-WindowsDetails {
    $system = [ordered]@{
        timeZoneOffset = [DateTimeOffset]::Now.ToString('zzz')
        processors = [Environment]::ProcessorCount; is64BitOS = [Environment]::Is64BitOperatingSystem
        powershell = $PSVersionTable.PSVersion.ToString()
    }
    try {
        $os = Get-CimInstance -ClassName Win32_OperatingSystem -Property Caption,Version,BuildNumber,TotalVisibleMemorySize,FreePhysicalMemory -OperationTimeoutSec 6
        $system.os = $os.Caption
        $system.version = $os.Version
        $system.build = $os.BuildNumber
        $system.ramMB = [math]::Round($os.TotalVisibleMemorySize / 1024)
        $system.freeRAMMB = [math]::Round($os.FreePhysicalMemory / 1024)
    } catch { Add-Issue 'os' $_ }
    try {
        $win = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
        $system.displayVersion = $win.DisplayVersion
        $system.buildNumber = ('{0}.{1}' -f $win.CurrentBuildNumber, $win.UBR)
    } catch { Add-Issue 'build' $_ }
    try {
        $system.antivirusNames = @(Get-CimInstance -Namespace 'root\SecurityCenter2' -ClassName AntiVirusProduct -Property displayName -OperationTimeoutSec 6 |
            Select-Object -ExpandProperty displayName -Unique)
    } catch { Add-Issue 'security_center' $_ }
    try {
        $filter = @{ LogName = 'Application'; Id = 1000,1001,1002; StartTime = (Get-Date).AddDays(-3) }
        $system.applicationEvents = @(Get-WinEvent -FilterHashtable $filter -MaxEvents 500 |
            Where-Object { $_.ToXml() -match '\bLobsterAI\.exe\b' } |
            ForEach-Object { [ordered]@{ localTime = $_.TimeCreated.ToString('o'); eventId = $_.Id } })
    } catch {
        if ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { $system.applicationEvents = @() }
        else { Add-Issue 'application_events' $_ }
    }
    return $system
}

function Watch-Lobster {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $exe = $null
    $writer = [IO.File]::CreateText((Join-Path $report 'windows-samples.jsonl'))
    try {
        do {
            $processes = @([Diagnostics.Process]::GetProcessesByName('LobsterAI'))
            if (-not $processes.Count) { break }
            $observed = Get-Date
            $windows = @()
            $workingSet = 0
            foreach ($app in $processes) {
                try {
                    if ($app.SessionId -ne $script:sessionId) { continue }
                    $workingSet += $app.WorkingSet64
                    if (-not $exe) {
                        $candidate = $app.MainModule.FileName
                        $dir = [IO.Path]::GetDirectoryName($candidate)
                        # Only use the running packaged client. Never execute a
                        # file found via PATH, an input log or a registry entry.
                        if ([IO.Path]::GetFileName($candidate) -ieq 'LobsterAI.exe' -and
                            [IO.File]::Exists((Join-Path $dir 'resources\app.asar')) -and
                            [IO.File]::Exists((Join-Path $dir 'resources\app.asar.unpacked\dist-electron\remoteDisplayHealthWorker.js'))) {
                            $exe = $candidate
                            if ($app.MainModule.FileVersionInfo.ProductVersion -match '^(\d+\.\d+\.\d+)') { $stats.appVersion = $Matches[1] }
                        }
                    }
                    if ($app.MainWindowHandle -eq [IntPtr]::Zero) { continue }
                    $check = [Diagnostics.Stopwatch]::StartNew()
                    $responding = $app.Responding
                    $windows += [ordered]@{
                        pid = $app.Id; responding = $responding; responseCheckMs = $check.ElapsedMilliseconds
                        cpuMs = [long]$app.TotalProcessorTime.TotalMilliseconds; handles = $app.HandleCount
                        workingSetMB = [math]::Round($app.WorkingSet64 / 1MB, 1)
                    }
                    if (-not $responding) { $stats.unresponsiveSamples++ }
                } catch { continue } finally { $app.Dispose() } # Processes can exit between samples.
            }
            if ($workingSet -eq 0 -and -not $windows.Count) { break }
            $stats.samples++
            $writer.WriteLine((ConvertTo-Json -InputObject ([ordered]@{
                localTime = $observed.ToString('o'); totalWorkingSetMB = [math]::Round($workingSet / 1MB, 1); windows = $windows
            }) -Compress -Depth 4))
            Write-Progress -Activity '正在观察 LobsterAI 窗口响应' -Status ('已观察 {0} 秒' -f [int]$clock.Elapsed.TotalSeconds) -PercentComplete ([math]::Min(100, $clock.Elapsed.TotalSeconds / 0.45))
            Start-Sleep -Milliseconds 1500
        } while ($clock.Elapsed.TotalSeconds -lt 45)
    } finally {
        $writer.Dispose()
        Write-Progress -Activity '正在观察 LobsterAI 窗口响应' -Completed
    }
    return $exe
}

function Measure-ChildStart([string]$Exe) {
    $probePath = Join-Path $runRoot 'hang-probe.cjs'
    if ($script:EmbeddedHangProbe) {
        [IO.File]::WriteAllText($probePath, $script:EmbeddedHangProbe, (New-Object Text.UTF8Encoding($false)))
    } else { Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'hang-probe.cjs') -Destination $probePath }
    $child = New-Object Diagnostics.Process
    try {
        $start = $child.StartInfo
        $start.FileName = $Exe
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.WorkingDirectory = $runRoot
        $start.Arguments = ConvertTo-DiagnosticArgument $probePath
        $start.RedirectStandardOutput = $true
        # Do not pass inherited API keys, proxy credentials or Node preloads to test processes.
        $start.EnvironmentVariables.Clear()
        foreach ($name in 'SystemRoot','WINDIR','ComSpec','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','SystemDrive','PROCESSOR_ARCHITECTURE') {
            $value = [Environment]::GetEnvironmentVariable($name)
            if ($value) { $start.EnvironmentVariables[$name] = $value }
        }
        $start.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
        $clock = [Diagnostics.Stopwatch]::StartNew()
        if (-not $child.Start()) { $stats.probe = 'launch_failed'; return }
        $stats.probeLaunchMs = $clock.ElapsedMilliseconds
        $output = $child.StandardOutput.ReadToEndAsync()
        $wait = [Diagnostics.Stopwatch]::StartNew()
        while (-not $child.WaitForExit(1000) -and $wait.Elapsed.TotalSeconds -lt 105) {
            Write-Progress -Activity '正在测量空进程启动耗时' -Status ('已用 {0} 秒' -f [int]$clock.Elapsed.TotalSeconds)
        }
        if (-not $child.HasExited) { $stats.probe = 'timeout'; return }
        if (-not $output.Wait(2000)) { $stats.probe = 'no_output'; return }
        $stats.probe = 'no_data'
        $stats.measurements = @()
        foreach ($line in ($output.Result -split '\r?\n')) {
            if (-not $line.StartsWith('{"mode":')) { continue }
            $item = ConvertFrom-Json -InputObject $line
            if ([string]$item.mode -cnotmatch '^(system|display|ipc)$' -or [string]$item.status -cnotmatch '^(ok|failed|launch_error|timeout)$') { continue }
            $sample = [ordered]@{ mode = [string]$item.mode; status = [string]$item.status }
            foreach ($key in 'envMs','callMs','cpuMs','readyMs','afterReturnMs') {
                if ($null -ne $item.$key) { $sample[$key] = [double]$item.$key }
            }
            $stats.measurements += $sample
        }
        if ($stats.measurements.Count -eq 3 -and $child.ExitCode -eq 0) { $stats.probe = 'complete' }
        elseif ($stats.measurements.Count) { $stats.probe = 'partial' }
    } finally {
        $child.Dispose()
        Write-Progress -Activity '正在测量空进程启动耗时' -Completed
    }
}

function Save-Report([string]$PriorPath) {
    $stats.finishedAt = (Get-Date).ToString('o')
    $stats.lagOver5s = Get-Durations $lags
    $stats.lagNearDisplaySpawn = Get-Durations $starts
    $stats.issues = $issues.ToArray()
    Write-DiagnosticJson (Join-Path $report 'summary.json') $stats
    $probeLabels = @{ skipped = '跳过'; pending = '尚未完成，已保存现场'; complete = '已完成'; partial = '部分完成'
        no_output = '没有收到输出'; no_data = '没有取得数据'; error = '运行出错'; launch_failed = '启动失败'; timeout = '等待超时' }
    $lines = @(
        'LobsterAI Windows 卡顿诊断'
        ('采集时间  {0} 至 {1}' -f $stats.startedAt, $stats.finishedAt)
        ('日志范围  {0} 个文件。下列统计覆盖已读取的历史日志，可能包含多次运行。' -f $stats.inputs.Count)
        ('主进程延迟超过 5 秒共 {0} 次，恢复时距状态进程启动记录不超过 100 毫秒的有 {1} 次。' -f $lags.Count, $starts.Count)
        ('状态进程超时 {0} 次，DSH 异常断连 1006 共 {1} 次。' -f $stats.displayTimeouts, $stats.mux1006)
        ('现场采样 {0} 轮，观察到窗口未响应 {1} 次。无可见窗口时无法判断响应性。' -f $stats.samples, $stats.unresponsiveSamples)
        ('空进程测速  {0}。采集异常 {1} 项。' -f $probeLabels[$stats.probe], $issues.Count)
    )
    if ($starts.Count) { $lines += ('按同一进程的单调时钟估算，匹配样本从任务开始到创建返回的中位数为 {0} 毫秒。' -f $stats.lagNearDisplaySpawn.medianMs) }
    if (-not $stats.inputs.Count) { $lines += '未找到可读取的应用日志，不能据此判断有无卡顿。' }
    $lines += 'main-timing 使用应用本地时间，remote-timing 使用 UTC。日志可能轮转或限流。'
    $modes = @{ system = '系统空进程'; display = '模拟同步状态进程'; ipc = '普通 IPC 子进程' }
    foreach ($result in $stats.measurements) {
        $lines += ('{0}  创建调用 {1} 毫秒，结果 {2}。' -f $modes[$result.mode], $result.callMs, $result.status)
    }
    $lines += '测速只运行空白任务。callMs 是进程创建调用的耗时，afterReturnMs 是返回后到退出或超时的耗时。'
    [IO.File]::WriteAllLines((Join-Path $report '摘要.txt'), $lines, (New-Object Text.UTF8Encoding($true)))
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if ($PriorPath) {
        # Keep a readable ZIP throughout the probe, even if Process.Start
        # itself hangs before a timeout can be armed.
        $updated = $PriorPath + '.tmp'
        [IO.Compression.ZipFile]::CreateFromDirectory($report, $updated)
        try { [IO.File]::Replace($updated, $PriorPath, [NullString]::Value) }
        catch {
            # Some desktop file systems cannot atomically replace a file.
            $full = [IO.Path]::ChangeExtension($PriorPath, 'complete.zip')
            [IO.File]::Move($updated, $full)
            return $full
        }
        return $PriorPath
    }
    $zipName = 'LobsterAI-Hang-Report-' + $runId + '.zip'
    $destinations = @($OutputDirectory)
    if (-not $OutputDirectory) {
        $destinations = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('UserProfile')) 'Downloads'), [IO.Path]::GetTempPath())
    }
    foreach ($dest in $destinations) {
        if (-not $dest) { continue }
        try {
            [void][IO.Directory]::CreateDirectory($dest)
            $zip = Join-Path $dest $zipName
            [IO.Compression.ZipFile]::CreateFromDirectory($report, $zip)
            return $zip
        } catch { continue }
    }
    throw 'Unable to create ZIP.'
}

Write-Host 'LobsterAI 卡顿诊断' -ForegroundColor Cyan
Write-Host '保留应用当前状态即可。只在本机生成报告，不会自动上传。'
Write-Host '采集性能日志、Windows 版本、防病毒软件名称和窗口响应，不收集聊天或账号信息。'
$exe = $null
if (-not $offline) {
    Write-Host '[1/4] 观察 45 秒，可照常操作一次。已经未响应时请保持现场。'
    $script:sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
    try { $exe = Watch-Lobster } catch { Add-Issue 'window_samples' $_ }
    if (-not $stats.samples) { Write-Host '未检测到运行中的客户端，将采集已有日志。' -ForegroundColor Yellow }
    Write-Host '[2/4] 读取系统版本和 LobsterAI 相关异常事件'
    try { $stats.windows = Get-WindowsDetails } catch { Add-Issue 'windows' $_ }
}
Write-Host '[3/4] 提取最近的卡顿和启动记录'
try { Export-RemoteTiming } catch { Add-Issue 'remote_log' $_ }
try { Export-MainTiming } catch { Add-Issue 'main_log' $_ }
try { $stats.installs = @(Read-InstallTiming) } catch { Add-Issue 'install_log' $_ }
if ($exe) { $stats.probe = 'pending' }
try { $zipPath = Save-Report } catch {
    Write-Host '未能生成 ZIP。已提取的诊断文件保留在以下文件夹。' -ForegroundColor Yellow
    Write-Host $report
    throw
}
if ($exe) {
    Write-Host '[4/4] 正在测量空进程启动耗时。若此步骤超过 3 分钟，可直接回传已保存的报告。'
    Write-Host $zipPath
    try { Measure-ChildStart $exe } catch { $stats.probe = 'error'; Add-Issue 'probe' $_ }
    try { $zipPath = Save-Report $zipPath }
    catch {
        Write-Host '未能追加测速结果，已保留原报告。' -ForegroundColor Yellow
    }
}
Remove-Item -LiteralPath $runRoot -Recurse -Force -ErrorAction SilentlyContinue
if (-not $stats.inputs.Count) { Write-Host '未找到可读取的应用日志。' -ForegroundColor Yellow }
if ($issues.Count) { Write-Host '有部分项目未能读取，其余结果已保存。' -ForegroundColor Yellow }
Write-Host '采集完成。请把下面的 Report 压缩包和卡顿时间发给技术支持。' -ForegroundColor Green
Write-Host $zipPath -ForegroundColor Cyan
if (-not $offline) {
    try { Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('/select,"' + $zipPath + '"') } catch { }
}
