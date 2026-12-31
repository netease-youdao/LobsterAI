use std::io::{self, BufReader, Read, Write};

#[cfg(unix)]
use std::os::unix::net::UnixStream;

#[cfg(unix)]
pub struct IpcReader {
    inner: BufReader<UnixStream>,
}

#[cfg(unix)]
pub struct IpcWriter {
    inner: UnixStream,
}

#[cfg(unix)]
impl Read for IpcReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.inner.read(buf)
    }
}

#[cfg(unix)]
impl Write for IpcWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

#[cfg(unix)]
pub fn connect_ipc(address: &str) -> io::Result<(IpcReader, IpcWriter)> {
    let read_stream = UnixStream::connect(address)?;
    let write_stream = read_stream.try_clone()?;
    Ok((
        IpcReader {
            inner: BufReader::with_capacity(64 * 1024, read_stream),
        },
        IpcWriter {
            inner: write_stream,
        },
    ))
}

#[cfg(windows)]
mod win_overlapped {
    use std::ffi::OsStr;
    use std::io::{self, BufReader, Read, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use std::sync::Arc;
    use std::thread;
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_PIPE_BUSY,
        ERROR_PIPE_NOT_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, FILE_SHARE_NONE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Pipes::WaitNamedPipeW;
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent};
    use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};

    struct PipeHandle(HANDLE);
    // OS file/pipe handles opened with FILE_FLAG_OVERLAPPED support concurrent
    // read and write IRPs across threads when each direction uses its own OVERLAPPED + Event.
    unsafe impl Send for PipeHandle {}
    unsafe impl Sync for PipeHandle {}

    impl Drop for PipeHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    struct WinEvent(HANDLE);
    unsafe impl Send for WinEvent {}

    impl WinEvent {
        fn new_manual_reset() -> io::Result<Self> {
            let handle = unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }

        fn reset(&self) -> io::Result<()> {
            let ok = unsafe { ResetEvent(self.0) };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }

    impl Drop for WinEvent {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    struct RawOverlappedReader {
        pipe: Arc<PipeHandle>,
        event: WinEvent,
    }

    impl Read for RawOverlappedReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            self.event.reset()?;
            let to_read = buf.len().min(u32::MAX as usize) as u32;
            let mut transferred: u32 = 0;
            let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
            ov.hEvent = self.event.0;

            let ok = unsafe {
                ReadFile(
                    self.pipe.0,
                    buf.as_mut_ptr(),
                    to_read,
                    &mut transferred,
                    &mut ov,
                )
            };
            if ok != 0 {
                return Ok(transferred as usize);
            }
            let err = unsafe { GetLastError() };
            if err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED {
                return Ok(0);
            }
            if err != ERROR_IO_PENDING {
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            let waited = unsafe { GetOverlappedResult(self.pipe.0, &ov, &mut transferred, 1) };
            if waited != 0 {
                return Ok(transferred as usize);
            }
            let wait_err = unsafe { GetLastError() };
            if wait_err == ERROR_BROKEN_PIPE || wait_err == ERROR_PIPE_NOT_CONNECTED {
                return Ok(0);
            }
            Err(io::Error::from_raw_os_error(wait_err as i32))
        }
    }

    pub struct IpcReader {
        inner: BufReader<RawOverlappedReader>,
    }

    impl Read for IpcReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.inner.read(buf)
        }
    }

    pub struct IpcWriter {
        pipe: Arc<PipeHandle>,
        event: WinEvent,
    }

    impl Write for IpcWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            self.event.reset()?;
            let to_write = buf.len().min(u32::MAX as usize) as u32;
            let mut transferred: u32 = 0;
            let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
            ov.hEvent = self.event.0;

            let ok = unsafe {
                WriteFile(
                    self.pipe.0,
                    buf.as_ptr(),
                    to_write,
                    &mut transferred,
                    &mut ov,
                )
            };
            if ok != 0 {
                return Ok(transferred as usize);
            }
            let err = unsafe { GetLastError() };
            if err != ERROR_IO_PENDING {
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            let waited = unsafe { GetOverlappedResult(self.pipe.0, &ov, &mut transferred, 1) };
            if waited != 0 {
                return Ok(transferred as usize);
            }
            Err(io::Error::last_os_error())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// Connect to a Windows Named Pipe with `FILE_FLAG_OVERLAPPED` and return
    /// independent read/write halves with dedicated completion events so concurrent
    /// cross-thread reads and writes never serialize or deadlock on the pipe handle.
    pub fn connect_ipc(address: &str) -> io::Result<(IpcReader, IpcWriter)> {
        let wide: Vec<u16> = OsStr::new(address)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut last_err = ERROR_PIPE_BUSY;
        for _ in 0..25 {
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_NONE,
                    ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED,
                    ptr::null_mut(),
                )
            };
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                let pipe = Arc::new(PipeHandle(handle));
                let read_event = WinEvent::new_manual_reset()?;
                let write_event = WinEvent::new_manual_reset()?;
                return Ok((
                    IpcReader {
                        inner: BufReader::with_capacity(
                            64 * 1024,
                            RawOverlappedReader {
                                pipe: Arc::clone(&pipe),
                                event: read_event,
                            },
                        ),
                    },
                    IpcWriter {
                        pipe,
                        event: write_event,
                    },
                ));
            }
            last_err = unsafe { GetLastError() };
            if last_err == ERROR_PIPE_BUSY {
                let waited = unsafe { WaitNamedPipeW(wide.as_ptr(), 15) };
                if waited == 0 {
                    thread::sleep(Duration::from_millis(10));
                }
                continue;
            }
            return Err(io::Error::from_raw_os_error(last_err as i32));
        }

        Err(io::Error::from_raw_os_error(last_err as i32))
    }
}

#[cfg(windows)]
pub use win_overlapped::{connect_ipc, IpcReader, IpcWriter};

#[cfg(feature = "tokio")]
pub mod async_ipc {
    use std::io;

    use crate::envelope::Envelope;
    use crate::frame::{encode_frame, Frame, FrameError, MAX_HEADER_BYTES, MAX_PAYLOAD_BYTES};

    #[cfg(unix)]
    use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
    #[cfg(unix)]
    use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
    #[cfg(unix)]
    use tokio::net::UnixStream;

    #[cfg(windows)]
    use std::sync::Arc;
    #[cfg(windows)]
    use std::time::Duration;
    #[cfg(windows)]
    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};

    #[cfg(unix)]
    pub struct AsyncIpcReader {
        inner: BufReader<OwnedReadHalf>,
    }

    #[cfg(unix)]
    pub struct AsyncIpcWriter {
        inner: OwnedWriteHalf,
    }

    #[cfg(unix)]
    pub async fn connect_ipc_async(
        address: &str,
    ) -> io::Result<(AsyncIpcReader, AsyncIpcWriter)> {
        let stream = UnixStream::connect(address).await?;
        let (read_half, write_half) = stream.into_split();
        Ok((
            AsyncIpcReader {
                inner: BufReader::with_capacity(64 * 1024, read_half),
            },
            AsyncIpcWriter { inner: write_half },
        ))
    }

    #[cfg(unix)]
    impl AsyncIpcReader {
        async fn read_exact_bytes(&mut self, buf: &mut [u8]) -> Result<(), FrameError> {
            match self.inner.read_exact(buf).await {
                Ok(_) => Ok(()),
                Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => Err(FrameError::Eof),
                Err(err) => Err(FrameError::Io(err)),
            }
        }
    }

    #[cfg(unix)]
    impl AsyncIpcWriter {
        async fn write_all_bytes(&mut self, buf: &[u8]) -> Result<(), FrameError> {
            self.inner.write_all(buf).await?;
            self.inner.flush().await?;
            Ok(())
        }
    }

    #[cfg(windows)]
    pub struct AsyncIpcReader {
        pipe: Arc<NamedPipeClient>,
        buf: Vec<u8>,
        pos: usize,
        filled: usize,
    }

    #[cfg(windows)]
    pub struct AsyncIpcWriter {
        pipe: Arc<NamedPipeClient>,
    }

    #[cfg(windows)]
    pub async fn connect_ipc_async(
        address: &str,
    ) -> io::Result<(AsyncIpcReader, AsyncIpcWriter)> {
        const ERROR_PIPE_BUSY: i32 = 231;
        let mut last_err = None;
        for _ in 0..25 {
            match ClientOptions::new().open(address) {
                Ok(client) => {
                    let pipe = Arc::new(client);
                    return Ok((
                        AsyncIpcReader {
                            pipe: Arc::clone(&pipe),
                            buf: vec![0u8; 64 * 1024],
                            pos: 0,
                            filled: 0,
                        },
                        AsyncIpcWriter { pipe },
                    ));
                }
                Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                    last_err = Some(err);
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Err(err) => return Err(err),
            }
        }
        Err(last_err.unwrap_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "pipe busy")))
    }

    #[cfg(windows)]
    impl AsyncIpcReader {
        async fn read_exact_bytes(&mut self, mut dst: &mut [u8]) -> Result<(), FrameError> {
            while !dst.is_empty() {
                if self.pos < self.filled {
                    let avail = self.filled - self.pos;
                    let take = avail.min(dst.len());
                    dst[..take].copy_from_slice(&self.buf[self.pos..self.pos + take]);
                    self.pos += take;
                    dst = &mut dst[take..];
                    continue;
                }
                self.pos = 0;
                self.filled = 0;
                loop {
                    self.pipe.readable().await?;
                    match self.pipe.try_read(&mut self.buf) {
                        Ok(0) => return Err(FrameError::Eof),
                        Ok(n) => {
                            self.filled = n;
                            break;
                        }
                        Err(err) if err.kind() == io::ErrorKind::WouldBlock => continue,
                        Err(err) if err.kind() == io::ErrorKind::BrokenPipe => {
                            return Err(FrameError::Eof);
                        }
                        Err(err) => return Err(FrameError::Io(err)),
                    }
                }
            }
            Ok(())
        }
    }

    #[cfg(windows)]
    impl AsyncIpcWriter {
        async fn write_all_bytes(&mut self, mut src: &[u8]) -> Result<(), FrameError> {
            while !src.is_empty() {
                self.pipe.writable().await?;
                match self.pipe.try_write(src) {
                    Ok(0) => return Err(FrameError::Eof),
                    Ok(n) => src = &src[n..],
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => continue,
                    Err(err) if err.kind() == io::ErrorKind::BrokenPipe => {
                        return Err(FrameError::Eof);
                    }
                    Err(err) => return Err(FrameError::Io(err)),
                }
            }
            Ok(())
        }
    }

    pub async fn read_frame_async(reader: &mut AsyncIpcReader) -> Result<Frame, FrameError> {
        let mut prefix = [0u8; 8];
        reader.read_exact_bytes(&mut prefix).await?;
        let header_len =
            u32::from_be_bytes([prefix[0], prefix[1], prefix[2], prefix[3]]) as usize;
        let payload_len =
            u32::from_be_bytes([prefix[4], prefix[5], prefix[6], prefix[7]]) as usize;
        if header_len == 0 || header_len > MAX_HEADER_BYTES {
            return Err(FrameError::HeaderTooLarge(header_len));
        }
        if payload_len > MAX_PAYLOAD_BYTES {
            return Err(FrameError::PayloadTooLarge(payload_len));
        }

        let mut header_buf = vec![0u8; header_len];
        reader.read_exact_bytes(&mut header_buf).await?;
        let envelope: Envelope = serde_json::from_slice(&header_buf)?;

        let mut payload = vec![0u8; payload_len];
        if payload_len > 0 {
            reader.read_exact_bytes(&mut payload).await?;
        }
        Ok(Frame { envelope, payload })
    }

    pub async fn write_frame_async(
        writer: &mut AsyncIpcWriter,
        envelope: &Envelope,
        payload: &[u8],
    ) -> Result<(), FrameError> {
        let encoded = encode_frame(envelope, payload)?;
        writer.write_all_bytes(&encoded).await
    }
}
