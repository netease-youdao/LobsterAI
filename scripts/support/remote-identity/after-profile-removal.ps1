# Called only by the explicit delete-app-data uninstall, after the stock profile removal.
param([Parameter(Mandatory=$true)][string]$AppData)
$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 can report a long directory as absent, even when
# its files still exist. Use extended-length Win32 paths only for disk I/O.
# The identity hash must use the same ordinary path as Node's realpathSync.
if (-not [IO.Path]::IsPathRooted($AppData)) { exit 1 }
$windowsHost = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
if ($windowsHost) {
    $AppData = $AppData.Replace('/', '\')
    if ($AppData -notmatch '^(?:[a-z]:\\|\\\\[^\\?.]+[^\\]*\\[^\\]+)' -or
        $AppData -match '(^|\\)\.{1,2}(\\|$)') { exit 1 }
}
$AppData = $AppData.TrimEnd([IO.Path]::DirectorySeparatorChar)
$profilePath = [IO.Path]::Combine($AppData, 'LobsterAI')

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class ProfileCleanup {
    private static readonly bool Windows = Environment.OSVersion.Platform == PlatformID.Win32NT;
    private const int FileNotFound = 2, PathNotFound = 3, NoMoreFiles = 18;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FindData {
        public FileAttributes Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint SizeHigh, SizeLow, Reserved0, Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFileAttributes(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindFirstFile(string pattern, out FindData data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool FindNextFile(IntPtr handle, out FindData data);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FindClose(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool DeleteFile(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool RemoveDirectory(string path);

    private static string Extended(string path) {
        return path.StartsWith(@"\\", StringComparison.Ordinal)
            ? @"\\?\UNC\" + path.Substring(2) : @"\\?\" + path;
    }

    public static FileAttributes? Attributes(string path) {
        if (!Windows) {
            try { return File.GetAttributes(path); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }
        uint value = GetFileAttributes(Extended(path));
        if (value != UInt32.MaxValue) return (FileAttributes)value;
        int error = Marshal.GetLastWin32Error();
        if (error == FileNotFound || error == PathNotFound) return null;
        throw new Win32Exception(error);
    }

    public static bool PlainDirectory(string path) {
        const FileAttributes mask = FileAttributes.Directory | FileAttributes.ReparsePoint;
        return (Attributes(path) & mask) == FileAttributes.Directory;
    }

    public static IEnumerable<string> Names(string path) {
        if (!Windows) {
            foreach (string child in Directory.EnumerateFileSystemEntries(path))
                yield return Path.GetFileName(child);
            yield break;
        }
        FindData data;
        IntPtr handle = FindFirstFile(Extended(path) + @"\*", out data);
        if (handle == new IntPtr(-1)) {
            int error = Marshal.GetLastWin32Error();
            if (error == FileNotFound) yield break;
            throw new Win32Exception(error);
        }
        try {
            do {
                if (data.Name != "." && data.Name != "..") yield return data.Name;
            } while (FindNextFile(handle, out data));
            int error = Marshal.GetLastWin32Error();
            if (error != NoMoreFiles) throw new Win32Exception(error);
        } finally { FindClose(handle); }
    }

    public static void RemoveTree(string path) {
        FileAttributes? attributes = Attributes(path);
        if (!attributes.HasValue) return;
        if ((attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Refusing to traverse a redirected identity entry.");
        if ((attributes & FileAttributes.Directory) != 0) {
            foreach (string name in Names(path)) RemoveTree(Path.Combine(path, name));
            if (!Windows) Directory.Delete(path);
            else if (!RemoveDirectory(Extended(path))) throw new Win32Exception(Marshal.GetLastWin32Error());
        } else {
            if (!Windows) File.Delete(path);
            else if (!DeleteFile(Extended(path))) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
'@

if ($null -ne [ProfileCleanup]::Attributes($profilePath)) { exit 1 }
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($profilePath))
    $profileHash = [BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant()
} finally { $sha.Dispose() }

function Remove-ProfileIdentity($parent) {
    $root = [IO.Path]::Combine($parent, 'LobsterAI-remote-identity')
    if (![ProfileCleanup]::PlainDirectory($root)) { return }
    $target = [IO.Path]::Combine($root, $profileHash)
    if ([ProfileCleanup]::PlainDirectory($target)) {
        [ProfileCleanup]::RemoveTree($target)
        if ($null -ne [ProfileCleanup]::Attributes($target)) { throw 'Identity cleanup incomplete.' }
    }
}

Remove-ProfileIdentity $AppData
$restores = [IO.Path]::Combine($AppData, 'LobsterAI-remote-restores')
if ([ProfileCleanup]::PlainDirectory($restores)) {
    foreach ($name in [ProfileCleanup]::Names($restores)) {
        if ($name -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') { continue }
        $namespace = [IO.Path]::Combine($restores, $name)
        if ([ProfileCleanup]::PlainDirectory($namespace)) { Remove-ProfileIdentity $namespace }
    }
}
