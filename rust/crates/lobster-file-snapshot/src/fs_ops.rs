use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const LIMIT_BYTES: u64 = 200 * 1024 * 1024;
pub const GLOBAL_LIMIT_BYTES: u64 = 1024 * 1024 * 1024;
pub const MIN_DISK_FREE_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_INPUT_BYTES: usize = 10 * 1024 * 1024;
const ACCOUNT_FILE_LIMIT: usize = 4096;
const GLOBAL_ENTRY_LIMIT: usize = 16384;
const CHUNK_SIZE: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileSnapshot {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub validated_utf8: Option<bool>,
    pub path: String,
    pub size_bytes: String,
    pub sha256: String,
    pub identity: String,
    pub cache_identity: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureArgs {
    pub source: String,
    pub directory: String,
    pub target: Option<String>,
    pub maximum_bytes: u64,
    #[serde(default)]
    pub validate_utf8: bool,
    #[serde(default)]
    pub require_canonical: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifySnapshotRef {
    pub path: String,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub identity: Option<String>,
    #[serde(default)]
    pub cache_identity: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyArgs {
    pub snapshot: VerifySnapshotRef,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub validate_utf8: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputArgs {
    pub directory: String,
    pub target: Option<String>,
    #[serde(default)]
    pub base64: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlBundleMember {
    pub name: String,
    pub snapshot: VerifySnapshotRef,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlBundleArgs {
    pub directory: String,
    pub target: Option<String>,
    pub files: Vec<HtmlBundleMember>,
    pub maximum_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct SnapshotError {
    pub code: String,
    pub transient: bool,
}

impl SnapshotError {
    pub fn domain(code: &str) -> Self {
        let transient = matches!(
            code,
            "FILE_TRANSFER_BUSY" | "FILE_ACCESS_DENIED" | "FINAL_SNAPSHOT_UNAVAILABLE"
        );
        Self {
            code: code.to_string(),
            transient,
        }
    }

    pub fn from_io(err: io::Error) -> Self {
        let raw = err.raw_os_error();
        let transient = is_transient_io(&err, raw);
        let code = match err.kind() {
            io::ErrorKind::NotFound => format!("ENOENT: {err}"),
            io::ErrorKind::PermissionDenied => format!("EACCES: {err}"),
            _ => err.to_string(),
        };
        Self { code, transient }
    }
}

impl std::fmt::Display for SnapshotError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.code)
    }
}

impl std::error::Error for SnapshotError {}

impl From<io::Error> for SnapshotError {
    fn from(value: io::Error) -> Self {
        Self::from_io(value)
    }
}

fn is_transient_io(err: &io::Error, raw: Option<i32>) -> bool {
    if matches!(
        err.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::OutOfMemory
    ) {
        return true;
    }
    #[cfg(unix)]
    if let Some(code) = raw {
        return matches!(
            code,
            libc::EIO
                | libc::EBUSY
                | libc::EAGAIN
                | libc::EMFILE
                | libc::ENFILE
                | libc::ENOMEM
                | libc::ENOSPC
                | libc::ETIMEDOUT
        );
    }
    #[cfg(not(unix))]
    let _ = raw;
    false
}

#[inline]
pub fn check_cancel(cancel: &AtomicBool) -> Result<(), SnapshotError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(SnapshotError::domain("FILE_ACCESS_DENIED"));
    }
    Ok(())
}

/// Format a file identity tuple identically to Node's default (non-bigint) `fs.Stats`:
/// `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`.
///
/// Both macOS APFS (high-bit system/firmlink inodes >= 2^60) and Windows NTFS
/// (64-bit File Reference Numbers with MFT sequence >= 32, i.e. >= 2^53) produce
/// `u64` inodes beyond JS `Number.MAX_SAFE_INTEGER`. Casting to `f64` matches
/// Node/libuv's `static_cast<double>(st_ino)`. Use ECMAScript formatting for
/// every field: Rust Display can round equidistant decimal strings differently
/// from V8, and persisted identities are compared byte for byte.
pub fn format_js_file_identity(
    dev: u64,
    ino: u64,
    size: u64,
    mtime_ms: f64,
    ctime_ms: f64,
) -> String {
    format!(
        "{}:{}:{}:{}:{}",
        ryu_js::Buffer::new().format_finite(dev as f64),
        ryu_js::Buffer::new().format_finite(ino as f64),
        ryu_js::Buffer::new().format_finite(size as f64),
        ryu_js::Buffer::new().format_finite(mtime_ms),
        ryu_js::Buffer::new().format_finite(ctime_ms),
    )
}

#[cfg(unix)]
pub fn file_identity_for_file(_file: &File, meta: &Metadata) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let mtime_ms = (meta.mtime() as f64) * 1000.0 + (meta.mtime_nsec() as f64) / 1_000_000.0;
    let ctime_ms = (meta.ctime() as f64) * 1000.0 + (meta.ctime_nsec() as f64) / 1_000_000.0;
    Ok(format_js_file_identity(
        meta.dev(),
        meta.ino(),
        meta.size(),
        mtime_ms,
        ctime_ms,
    ))
}

#[cfg(unix)]
pub fn file_identity_for_path(path: &Path, follow_symlinks: bool) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = if follow_symlinks {
        fs::metadata(path)?
    } else {
        fs::symlink_metadata(path)?
    };
    let mtime_ms = (meta.mtime() as f64) * 1000.0 + (meta.mtime_nsec() as f64) / 1_000_000.0;
    let ctime_ms = (meta.ctime() as f64) * 1000.0 + (meta.ctime_nsec() as f64) / 1_000_000.0;
    Ok(format_js_file_identity(
        meta.dev(),
        meta.ino(),
        meta.size(),
        mtime_ms,
        ctime_ms,
    ))
}

#[cfg(windows)]
fn filetime_to_unix_ms(ft: i64) -> f64 {
    // Match libuv `uv__filetime_to_timespec` + Node's `tv_sec * 1e3 + tv_nsec / 1e6`
    // for bit-exact Windows `mtimeMs` / `ctimeMs` parity with `fs.statSync`.
    const EPOCH_DIFF_100NS: i64 = 116_444_736_000_000_000;
    let ticks = ft.saturating_sub(EPOCH_DIFF_100NS);
    let sec = ticks.div_euclid(10_000_000);
    let nsec = ticks.rem_euclid(10_000_000) * 100;
    (sec as f64) * 1000.0 + (nsec as f64) / 1_000_000.0
}

#[cfg(windows)]
fn file_identity_from_raw_handle(handle: windows_sys::Win32::Foundation::HANDLE) -> io::Result<String> {
    use windows_sys::Win32::Storage::FileSystem::{
        FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO,
    };

    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(handle, &mut info) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }

    let mut basic: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
    let basic_ok = unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileBasicInfo,
            &mut basic as *mut FILE_BASIC_INFO as *mut _,
            std::mem::size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if basic_ok == 0 {
        return Err(io::Error::last_os_error());
    }

    let dev = info.dwVolumeSerialNumber as u64;
    let ino = ((info.nFileIndexHigh as u64) << 32) | (info.nFileIndexLow as u64);
    let size = ((info.nFileSizeHigh as u64) << 32) | (info.nFileSizeLow as u64);
    let mtime_ms = filetime_to_unix_ms(basic.LastWriteTime);
    // Node/libuv maps `ctimeMs` to NTFS `ChangeTime` (metadata change time), NOT `CreationTime`.
    let ctime_ms = filetime_to_unix_ms(basic.ChangeTime);
    Ok(format_js_file_identity(dev, ino, size, mtime_ms, ctime_ms))
}

#[cfg(windows)]
pub fn file_identity_for_file(file: &File, _meta: &Metadata) -> io::Result<String> {
    use std::os::windows::io::AsRawHandle;
    file_identity_from_raw_handle(file.as_raw_handle() as _)
}

#[cfg(windows)]
pub fn file_identity_for_path(path: &Path, follow_symlinks: bool) -> io::Result<String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    };
    let mut flags = FILE_FLAG_BACKUP_SEMANTICS;
    if !follow_symlinks {
        flags |= FILE_FLAG_OPEN_REPARSE_POINT;
    }
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(flags)
        .open(path)?;
    file_identity_for_file(&file, &file.metadata()?)
}

#[cfg(unix)]
fn file_nlink(meta: &Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    meta.nlink()
}

#[cfg(windows)]
fn file_nlink_for_path(path: &Path) -> io::Result<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let file = File::open(path)?;
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.nNumberOfLinks as u64)
}

#[cfg(unix)]
fn open_readonly_nofollow(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

#[cfg(windows)]
fn open_readonly_nofollow(path: &Path) -> io::Result<File> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "FILE_SOURCE_CHANGED",
        ));
    }
    OpenOptions::new().read(true).open(path)
}

#[cfg(unix)]
pub fn open_exclusive_0600(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

#[cfg(windows)]
pub fn open_exclusive_0600(path: &Path) -> io::Result<File> {
    OpenOptions::new().write(true).create_new(true).open(path)
}

/// Match Node's `fs.fsyncSync(fd)` syscall semantics (`fsync` on POSIX rather than
/// macOS `F_FULLFSYNC` triggered by `File::sync_all()`).
pub fn fsync_file(file: &File) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::io::AsRawFd;
        let rc = unsafe { libc::fsync(file.as_raw_fd()) };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        file.sync_all()
    }
}

pub fn mkdir_all_0700(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)?;
    }
    Ok(())
}

#[cfg(unix)]
fn available_disk_bytes(path: &Path) -> io::Result<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let cpath = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid path"))?;
    let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statfs(cpath.as_ptr(), &mut stat) };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    let avail = (stat.f_bavail as u128).saturating_mul(stat.f_bsize as u128);
    Ok(avail.min(u64::MAX as u128) as u64)
}

#[cfg(windows)]
fn available_disk_bytes(path: &Path) -> io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free_bytes: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_bytes,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(free_bytes)
}

fn account_usage(directory: &Path, cancel: &AtomicBool) -> Result<u64, SnapshotError> {
    let account_dir = directory
        .parent()
        .ok_or_else(|| SnapshotError::domain("FILE_SOURCE_CHANGED"))?;
    let mut used: u64 = 0;
    let mut count: usize = 0;
    for scope_res in fs::read_dir(account_dir)? {
        check_cancel(cancel)?;
        let scope = scope_res?;
        if !scope.file_type()?.is_dir() {
            return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
        }
        for file_res in fs::read_dir(scope.path())? {
            check_cancel(cancel)?;
            let file = file_res?;
            count += 1;
            if !file.file_type()?.is_file() || count > ACCOUNT_FILE_LIMIT {
                return Err(SnapshotError::domain("FILE_TRANSFER_BUSY"));
            }
            used = used.saturating_add(fs::metadata(file.path())?.len());
        }
    }
    Ok(used)
}

pub fn admit(directory: &Path, additional: u64, cancel: &AtomicBool) -> Result<u64, SnapshotError> {
    let account_bytes = account_usage(directory, cancel)?;
    if account_bytes.saturating_add(additional) > LIMIT_BYTES {
        return Err(SnapshotError::domain("FINAL_SNAPSHOT_UNAVAILABLE"));
    }
    let root = directory
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| SnapshotError::domain("FILE_SOURCE_CHANGED"))?;

    let mut global_bytes: u64 = 0;
    let mut count: usize = 0;
    for account_res in fs::read_dir(root)? {
        check_cancel(cancel)?;
        let account = account_res?;
        count += 1;
        if !account.file_type()?.is_dir() || count > GLOBAL_ENTRY_LIMIT {
            return Err(SnapshotError::domain("FILE_TRANSFER_BUSY"));
        }
        for scope_res in fs::read_dir(account.path())? {
            check_cancel(cancel)?;
            let scope = scope_res?;
            count += 1;
            if !scope.file_type()?.is_dir() || count > GLOBAL_ENTRY_LIMIT {
                return Err(SnapshotError::domain("FILE_TRANSFER_BUSY"));
            }
            for file_res in fs::read_dir(scope.path())? {
                check_cancel(cancel)?;
                let file = file_res?;
                count += 1;
                if !file.file_type()?.is_file() || count > GLOBAL_ENTRY_LIMIT {
                    return Err(SnapshotError::domain("FILE_TRANSFER_BUSY"));
                }
                global_bytes = global_bytes.saturating_add(fs::symlink_metadata(file.path())?.len());
            }
        }
    }
    if global_bytes.saturating_add(additional) > GLOBAL_LIMIT_BYTES {
        return Err(SnapshotError::domain("FINAL_SNAPSHOT_UNAVAILABLE"));
    }
    let avail = available_disk_bytes(root)?;
    if avail < additional.saturating_add(MIN_DISK_FREE_BYTES) {
        return Err(SnapshotError::domain("FINAL_SNAPSHOT_UNAVAILABLE"));
    }
    Ok(global_bytes)
}

fn is_disallowed_control(ch: char) -> bool {
    matches!(
        ch,
        '\u{0000}'..='\u{0008}'
            | '\u{000b}'
            | '\u{000c}'
            | '\u{000e}'..='\u{001f}'
            | '\u{007f}'..='\u{009f}'
    )
}

struct StreamingUtf8Validator {
    pending: [u8; 4],
    pending_len: usize,
}

impl StreamingUtf8Validator {
    fn new() -> Self {
        Self {
            pending: [0u8; 4],
            pending_len: 0,
        }
    }

    fn feed(&mut self, chunk: &[u8]) -> Result<(), SnapshotError> {
        let mut combined_buf;
        let slice: &[u8] = if self.pending_len > 0 {
            combined_buf = Vec::with_capacity(self.pending_len + chunk.len());
            combined_buf.extend_from_slice(&self.pending[..self.pending_len]);
            combined_buf.extend_from_slice(chunk);
            self.pending_len = 0;
            &combined_buf
        } else {
            chunk
        };

        match std::str::from_utf8(slice) {
            Ok(valid) => {
                if valid.chars().any(is_disallowed_control) {
                    return Err(SnapshotError::domain("FILE_CONTENT_INVALID"));
                }
                Ok(())
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    let valid = &slice[..valid_up_to];
                    let text = std::str::from_utf8(valid)
                        .map_err(|_| SnapshotError::domain("FILE_CONTENT_INVALID"))?;
                    if text.chars().any(is_disallowed_control) {
                        return Err(SnapshotError::domain("FILE_CONTENT_INVALID"));
                    }
                }
                match err.error_len() {
                    Some(_) => Err(SnapshotError::domain("FILE_CONTENT_INVALID")),
                    None => {
                        let remainder = &slice[valid_up_to..];
                        if remainder.len() > 4 {
                            return Err(SnapshotError::domain("FILE_CONTENT_INVALID"));
                        }
                        self.pending[..remainder.len()].copy_from_slice(remainder);
                        self.pending_len = remainder.len();
                        Ok(())
                    }
                }
            }
        }
    }

    fn finish(self) -> Result<(), SnapshotError> {
        if self.pending_len != 0 {
            return Err(SnapshotError::domain("FILE_CONTENT_INVALID"));
        }
        Ok(())
    }
}

pub fn hash_file(
    file_path: &Path,
    cancel: &AtomicBool,
    expected_identity: Option<&str>,
    validate_utf8: bool,
) -> Result<String, SnapshotError> {
    let mut file = open_readonly_nofollow(file_path)?;
    let before = file.metadata()?;
    let before_id = file_identity_for_file(&file, &before)?;
    if !before.is_file()
        || before.len() > LIMIT_BYTES
        || expected_identity.is_some_and(|exp| exp != before_id)
    {
        return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
    }

    let mut digest = Sha256::new();
    let mut buffer = vec![0u8; CHUNK_SIZE];
    let mut utf8 = if validate_utf8 {
        Some(StreamingUtf8Validator::new())
    } else {
        None
    };

    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        check_cancel(cancel)?;
        let chunk = &buffer[..read];
        if let Some(validator) = utf8.as_mut() {
            validator.feed(chunk)?;
        }
        digest.update(chunk);
    }

    if let Some(validator) = utf8 {
        validator.finish()?;
    }

    let after_fd = file.metadata()?;
    if file_identity_for_file(&file, &after_fd)? != before_id
        || file_identity_for_path(file_path, false)? != before_id
    {
        return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
    }
    check_cancel(cancel)?;
    Ok(hex_lower(&digest.finalize()))
}

fn is_lowercase_uuid(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

pub fn resolve_output_path(
    directory: &Path,
    target: Option<&str>,
) -> Result<PathBuf, SnapshotError> {
    match target {
        None => Ok(directory.join(Uuid::new_v4().to_string())),
        Some(raw) => {
            let candidate = PathBuf::from(raw);
            let parent_ok = candidate.parent() == Some(directory);
            let name_ok = candidate
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(is_lowercase_uuid);
            if !parent_ok || !name_ok {
                return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
            }
            Ok(candidate)
        }
    }
}

fn canonical_path_string(path: &Path) -> io::Result<PathBuf> {
    let canonical = fs::canonicalize(path)?;
    #[cfg(windows)]
    {
        if let Some(raw) = canonical.to_str() {
            if let Some(stripped) = raw.strip_prefix(r"\\?\") {
                return Ok(PathBuf::from(stripped));
            }
        }
    }
    Ok(canonical)
}

pub fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn capture(args: &CaptureArgs, cancel: &AtomicBool) -> Result<FileSnapshot, SnapshotError> {
    check_cancel(cancel)?;
    let source = Path::new(&args.source);
    if !source.is_absolute() || fs::symlink_metadata(source)?.file_type().is_symlink() {
        return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
    }
    let canonical = canonical_path_string(source)?;
    if args.require_canonical && canonical != source {
        return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
    }
    let before = fs::metadata(&canonical)?;
    if args.require_canonical {
        #[cfg(unix)]
        let links = file_nlink(&before);
        #[cfg(windows)]
        let links = file_nlink_for_path(&canonical)?;
        if links != 1 {
            return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
        }
    }
    let cap = args.maximum_bytes.min(LIMIT_BYTES);
    if !before.is_file() || before.len() < 1 || before.len() > cap {
        return Err(SnapshotError::domain("FILE_TOO_LARGE"));
    }

    let directory = Path::new(&args.directory);
    mkdir_all_0700(directory)?;
    admit(directory, before.len(), cancel)?;
    let target = resolve_output_path(directory, args.target.as_deref())?;
    let before_id = file_identity_for_path(&canonical, true)?;

    let copy_and_verify = (|| -> Result<FileSnapshot, SnapshotError> {
        {
            let mut input = open_readonly_nofollow(&canonical)?;
            let mut output = open_exclusive_0600(&target)?;
            if file_identity_for_file(&input, &input.metadata()?)? != before_id {
                return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
            }
            let mut buffer = vec![0u8; CHUNK_SIZE];
            let mut total: u64 = 0;
            loop {
                let read = input.read(&mut buffer)?;
                if read == 0 {
                    break;
                }
                check_cancel(cancel)?;
                total = total.saturating_add(read as u64);
                if total > before.len() {
                    return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
                }
                output.write_all(&buffer[..read])?;
            }
            if total != before.len() {
                return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
            }
            fsync_file(&output)?;
        }

        let sha256 = hash_file(&target, cancel, None, args.validate_utf8)?;
        let source_sha = hash_file(&canonical, cancel, Some(&before_id), false)?;
        if sha256 != source_sha || canonical_path_string(source)? != canonical {
            return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
        }
        check_cancel(cancel)?;
        let cache_id = file_identity_for_path(&target, true)?;
        Ok(FileSnapshot {
            validated_utf8: if args.validate_utf8 { Some(true) } else { None },
            path: target.to_string_lossy().into_owned(),
            size_bytes: before.len().to_string(),
            sha256,
            identity: before_id,
            cache_identity: cache_id,
        })
    })();

    if copy_and_verify.is_err() {
        let _ = fs::remove_file(&target);
    }
    copy_and_verify
}

pub fn verify(args: &VerifyArgs, cancel: &AtomicBool) -> Result<String, SnapshotError> {
    check_cancel(cancel)?;
    let snap_path = Path::new(&args.snapshot.path);
    let value = hash_file(
        snap_path,
        cancel,
        args.snapshot.cache_identity.as_deref(),
        args.validate_utf8,
    )?;
    if let Some(expected_sha) = args.snapshot.sha256.as_deref() {
        if !expected_sha.is_empty() && value != expected_sha {
            return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
        }
    }
    if let Some(source) = args.source.as_deref() {
        let src_sha = hash_file(
            Path::new(source),
            cancel,
            args.snapshot.identity.as_deref(),
            false,
        )?;
        if value != src_sha {
            return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
        }
    }
    Ok(value)
}

pub fn write_input(
    args: &InputArgs,
    binary_payload: &[u8],
    cancel: &AtomicBool,
) -> Result<String, SnapshotError> {
    check_cancel(cancel)?;
    let owned_decoded: Vec<u8>;
    let bytes: &[u8] = if !binary_payload.is_empty() {
        binary_payload
    } else if let Some(b64) = args.base64.as_deref() {
        owned_decoded = decode_lenient_base64(b64);
        &owned_decoded
    } else {
        &[]
    };
    if bytes.is_empty() || bytes.len() > MAX_INPUT_BYTES {
        return Err(SnapshotError::domain("FILE_TOO_LARGE"));
    }
    let directory = Path::new(&args.directory);
    mkdir_all_0700(directory)?;
    admit(directory, bytes.len() as u64, cancel)?;
    let target = resolve_output_path(directory, args.target.as_deref())?;
    let write_res = (|| -> Result<(), SnapshotError> {
        let mut output = open_exclusive_0600(&target)?;
        output.write_all(bytes)?;
        fsync_file(&output)?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&target);
        return Err(err);
    }
    if cancel.load(Ordering::Relaxed) {
        let _ = fs::remove_file(&target);
        return Err(SnapshotError::domain("FILE_ACCESS_DENIED"));
    }
    Ok(target.to_string_lossy().into_owned())
}

/// Match Node's `Buffer.from(str, 'base64')` lenient whitespace handling.
fn decode_lenient_base64(raw: &str) -> Vec<u8> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '+' || *c == '/' || *c == '=')
        .collect();
    base64::engine::general_purpose::STANDARD
        .decode(cleaned)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn make_cache_dir(root: &Path) -> PathBuf {
        let dir = root.join("acct").join("scope");
        mkdir_all_0700(&dir).expect("mkdir");
        dir
    }

    #[test]
    fn capture_verify_and_utf8_multibyte_boundary() {
        let tmp = TempDir::new().expect("tmp");
        let cache = make_cache_dir(&tmp.path().join("cache"));
        let source = tmp.path().join("sample.txt");

        // Place a 4-byte emoji right across the 64 KiB read boundary.
        let mut content = vec![b'a'; CHUNK_SIZE - 2];
        content.extend_from_slice("🦞中文\t\r\n".as_bytes());
        fs::write(&source, &content).expect("write source");

        let cancel = AtomicBool::new(false);
        let snap = capture(
            &CaptureArgs {
                source: source.to_string_lossy().into_owned(),
                directory: cache.to_string_lossy().into_owned(),
                target: None,
                maximum_bytes: 1024 * 1024,
                validate_utf8: true,
                require_canonical: false,
            },
            &cancel,
        )
        .expect("capture ok");

        assert_eq!(snap.validated_utf8, Some(true));
        assert_eq!(snap.size_bytes, content.len().to_string());

        let verified = verify(
            &VerifyArgs {
                snapshot: VerifySnapshotRef {
                    path: snap.path.clone(),
                    sha256: Some(snap.sha256.clone()),
                    identity: Some(snap.identity.clone()),
                    cache_identity: Some(snap.cache_identity.clone()),
                },
                source: Some(source.to_string_lossy().into_owned()),
                validate_utf8: true,
            },
            &cancel,
        )
        .expect("verify ok");
        assert_eq!(verified, snap.sha256);
    }

    #[test]
    fn rejects_control_chars_and_invalid_utf8_and_cleans_up_target() {
        let tmp = TempDir::new().expect("tmp");
        let cache = make_cache_dir(&tmp.path().join("cache"));
        let source = tmp.path().join("bad.txt");
        fs::write(&source, b"hello\x00world").expect("write");

        let target = cache.join(Uuid::new_v4().to_string());
        let cancel = AtomicBool::new(false);
        let err = capture(
            &CaptureArgs {
                source: source.to_string_lossy().into_owned(),
                directory: cache.to_string_lossy().into_owned(),
                target: Some(target.to_string_lossy().into_owned()),
                maximum_bytes: 1024,
                validate_utf8: true,
                require_canonical: false,
            },
            &cancel,
        )
        .expect_err("must reject NUL control byte");
        assert_eq!(err.code, "FILE_CONTENT_INVALID");
        assert!(!err.transient);
        assert!(!target.exists(), "failed capture must remove partial target");
    }

    #[test]
    fn rejects_symlinks_hardlinks_and_invalid_targets() {
        let tmp = TempDir::new().expect("tmp");
        let cache = make_cache_dir(&tmp.path().join("cache"));
        let real = tmp.path().join("real.txt");
        fs::write(&real, b"data").expect("write");

        let cancel = AtomicBool::new(false);
        #[cfg(unix)]
        {
            let link = tmp.path().join("sym.txt");
            std::os::unix::fs::symlink(&real, &link).expect("symlink");
            let err = capture(
                &CaptureArgs {
                    source: link.to_string_lossy().into_owned(),
                    directory: cache.to_string_lossy().into_owned(),
                    target: None,
                    maximum_bytes: 1024,
                    validate_utf8: false,
                    require_canonical: false,
                },
                &cancel,
            )
            .expect_err("must reject symlink");
            assert_eq!(err.code, "FILE_SOURCE_CHANGED");

            let hard = tmp.path().join("hard.txt");
            fs::hard_link(&real, &hard).expect("hardlink");
            let err = capture(
                &CaptureArgs {
                    source: fs::canonicalize(&real)
                        .expect("canon")
                        .to_string_lossy()
                        .into_owned(),
                    directory: cache.to_string_lossy().into_owned(),
                    target: None,
                    maximum_bytes: 1024,
                    validate_utf8: false,
                    require_canonical: true,
                },
                &cancel,
            )
            .expect_err("must reject nlink > 1 when require_canonical=true");
            assert_eq!(err.code, "FILE_SOURCE_CHANGED");
        }

        let bad_target = cache.join("not-a-uuid");
        let err = write_input(
            &InputArgs {
                directory: cache.to_string_lossy().into_owned(),
                target: Some(bad_target.to_string_lossy().into_owned()),
                base64: None,
            },
            b"abc",
            &cancel,
        )
        .expect_err("must reject non-uuid target");
        assert_eq!(err.code, "FILE_SOURCE_CHANGED");
    }

    #[test]
    fn write_input_supports_raw_binary_and_cancel() {
        let tmp = TempDir::new().expect("tmp");
        let cache = make_cache_dir(&tmp.path().join("cache"));
        let cancel = AtomicBool::new(false);

        let path = write_input(
            &InputArgs {
                directory: cache.to_string_lossy().into_owned(),
                target: None,
                base64: None,
            },
            &[0u8, 1, 2, 255],
            &cancel,
        )
        .expect("write raw binary");
        assert_eq!(fs::read(&path).expect("read"), vec![0u8, 1, 2, 255]);

        cancel.store(true, Ordering::Relaxed);
        let err = write_input(
            &InputArgs {
                directory: cache.to_string_lossy().into_owned(),
                target: None,
                base64: None,
            },
            b"hello",
            &cancel,
        )
        .expect_err("cancelled must fail");
        assert_eq!(err.code, "FILE_ACCESS_DENIED");
        assert!(err.transient);
    }

    #[test]
    fn matches_shared_file_snapshot_contract_fixture() {
        let raw = include_str!("../../../../src/shared/rustContracts/fileSnapshotContract.json");
        let spec: serde_json::Value = serde_json::from_str(raw).expect("valid snapshot contract");

        assert_eq!(spec["limits"]["accountCacheBytes"].as_u64().unwrap(), LIMIT_BYTES);
        assert_eq!(spec["limits"]["globalCacheBytes"].as_u64().unwrap(), GLOBAL_LIMIT_BYTES);
        assert_eq!(spec["limits"]["minDiskFreeBytes"].as_u64().unwrap(), MIN_DISK_FREE_BYTES);
        assert_eq!(spec["limits"]["maxInputBytes"].as_u64().unwrap() as usize, MAX_INPUT_BYTES);

        for (_, entry) in spec["errorCodes"].as_object().unwrap() {
            let code = entry["code"].as_str().unwrap();
            let transient = entry["transient"].as_bool().unwrap();
            let err = SnapshotError::domain(code);
            assert_eq!(err.code, code);
            assert_eq!(err.transient, transient, "transient mismatch for {code}");
        }

        let decode_hex = |hex: &str| -> Vec<u8> {
            (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
                .collect()
        };

        for hex in spec["disallowedControlHex"].as_array().unwrap() {
            let bytes = decode_hex(hex.as_str().unwrap());
            let mut validator = StreamingUtf8Validator::new();
            assert!(
                validator.feed(&bytes).is_err(),
                "expected control rejection for hex {hex}"
            );
        }

        for hex in spec["allowedWhitespaceHex"].as_array().unwrap() {
            let bytes = decode_hex(hex.as_str().unwrap());
            let mut validator = StreamingUtf8Validator::new();
            assert!(
                validator.feed(&bytes).is_ok() && validator.finish().is_ok(),
                "expected whitespace allowed for hex {hex}"
            );
        }
    }

    #[test]
    fn file_identity_matches_node_at_decimal_rounding_boundaries() {
        // NTFS mtime and ctime samples where Rust Display and V8 break ties differently.
        assert_eq!(
            format_js_file_identity(1, 2, 3, 1_722_000_000_000.53125, 1_798_734_741_963.15625),
            "1:2:3:1722000000000.5312:1798734741963.1562"
        );
        assert_eq!(
            format_js_file_identity(1, 2, 3, -0.0, 0.0000001),
            "1:2:3:0:1e-7"
        );
    }

    #[test]
    fn format_js_file_identity_matches_v8_f64_representation() {
        // Safe integers (<= 2^53 - 1) format identically to exact decimal integers.
        assert_eq!(
            format_js_file_identity(16_777_234, 9_007_199_254_740_991, 4096, 1_700_000_000_000.0, 1_700_000_000_123.5),
            "16777234:9007199254740991:4096:1700000000000:1700000000123.5"
        );
        // 2^53 + 1 rounds to even (2^53), matching Node's `static_cast<double>(st_ino)`.
        assert_eq!(
            format_js_file_identity(1, 9_007_199_254_740_993, 1, 0.0, 0.0),
            "1:9007199254740992:1:0:0"
        );
        // High-bit macOS APFS system inodes (> 2^60) match V8 shortest-roundtrip formatting.
        assert_eq!(
            format_js_file_identity(16_777_234, 1_152_921_500_312_547_212, 512, 1000.0, 2000.0),
            "16777234:1152921500312547200:512:1000:2000"
        );
        assert_eq!(
            format_js_file_identity(16_777_234, 1_152_921_500_312_111_873, 512, 1000.0, 2000.0),
            "16777234:1152921500312111900:512:1000:2000"
        );
        // Extreme 64-bit NTFS FRN / u64::MAX also matches V8 `Number(u64::MAX).toString()`.
        assert_eq!(
            format_js_file_identity(0, u64::MAX, 0, 0.0, 0.0),
            "0:18446744073709552000:0:0:0"
        );
    }
}
