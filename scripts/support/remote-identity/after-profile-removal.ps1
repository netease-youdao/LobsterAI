# Called only by the explicit delete-app-data uninstall, after the stock profile removal.
param([Parameter(Mandatory=$true)][string]$AppData)
$ErrorActionPreference = 'Stop'
if (-not [IO.Path]::IsPathRooted($appData)) { exit 1 }
$profilePath = Join-Path $appData 'LobsterAI'
if (Test-Path -LiteralPath $profilePath) { exit 1 }

$sha = [Security.Cryptography.SHA256]::Create()
try {
    $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($profilePath))
    $profileHash = [BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant()
} finally { $sha.Dispose() }

function Test-PlainDirectory($path) {
    if (-not [IO.Directory]::Exists($path)) { return $false }
    return ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -eq 0
}

function Remove-ProfileIdentity($root) {
    if (!(Test-PlainDirectory $root)) { return }
    $target = Join-Path $root $profileHash
    if (Test-PlainDirectory $target) {
        [IO.Directory]::Delete($target, $true)
    }
}

Remove-ProfileIdentity (Join-Path $appData 'LobsterAI-remote-identity')
$restores = Join-Path $appData 'LobsterAI-remote-restores'
if (Test-PlainDirectory $restores) {
    foreach ($namespace in [IO.Directory]::EnumerateDirectories($restores)) {
        if ([IO.Path]::GetFileName($namespace) -cmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -and (Test-PlainDirectory $namespace)) {
            Remove-ProfileIdentity (Join-Path $namespace 'LobsterAI-remote-identity')
        }
    }
}
