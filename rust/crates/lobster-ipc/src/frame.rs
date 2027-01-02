use std::io::{self, Read, Write};

use crate::envelope::Envelope;

pub const MAX_HEADER_BYTES: usize = 1024 * 1024; // 1 MiB
pub const MAX_PAYLOAD_BYTES: usize = 16 * 1024 * 1024; // 16 MiB

#[derive(Debug)]
pub struct Frame {
    pub envelope: Envelope,
    pub payload: Vec<u8>,
}

#[derive(Debug)]
pub enum FrameError {
    Eof,
    HeaderTooLarge(usize),
    PayloadTooLarge(usize),
    Io(io::Error),
    Json(serde_json::Error),
}

impl FrameError {
    pub fn is_size_limit(&self) -> bool {
        matches!(
            self,
            FrameError::HeaderTooLarge(_) | FrameError::PayloadTooLarge(_)
        )
    }
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FrameError::Eof => write!(f, "IPC stream closed"),
            FrameError::HeaderTooLarge(n) => write!(f, "IPC frame header too large: {n} bytes"),
            FrameError::PayloadTooLarge(n) => write!(f, "IPC frame payload too large: {n} bytes"),
            FrameError::Io(err) => write!(f, "IPC I/O error: {err}"),
            FrameError::Json(err) => write!(f, "IPC JSON error: {err}"),
        }
    }
}

impl std::error::Error for FrameError {}

impl From<io::Error> for FrameError {
    fn from(value: io::Error) -> Self {
        if value.kind() == io::ErrorKind::UnexpectedEof {
            FrameError::Eof
        } else {
            FrameError::Io(value)
        }
    }
}

impl From<serde_json::Error> for FrameError {
    fn from(value: serde_json::Error) -> Self {
        FrameError::Json(value)
    }
}

/// Wire layout:
///   [4 bytes u32 BE: header_len]
///   [4 bytes u32 BE: payload_len]
///   [header_len bytes: UTF-8 JSON Envelope]
///   [payload_len bytes: optional raw binary payload]
pub fn encode_frame(envelope: &Envelope, payload: &[u8]) -> Result<Vec<u8>, FrameError> {
    let header_bytes = serde_json::to_vec(envelope)?;
    if header_bytes.is_empty() || header_bytes.len() > MAX_HEADER_BYTES {
        return Err(FrameError::HeaderTooLarge(header_bytes.len()));
    }
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(FrameError::PayloadTooLarge(payload.len()));
    }
    let mut out = Vec::with_capacity(8 + header_bytes.len() + payload.len());
    out.extend_from_slice(&(header_bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&header_bytes);
    if !payload.is_empty() {
        out.extend_from_slice(payload);
    }
    Ok(out)
}

pub fn write_frame<W: Write>(
    writer: &mut W,
    envelope: &Envelope,
    payload: &[u8],
) -> Result<(), FrameError> {
    let header_bytes = serde_json::to_vec(envelope)?;
    if header_bytes.is_empty() || header_bytes.len() > MAX_HEADER_BYTES {
        return Err(FrameError::HeaderTooLarge(header_bytes.len()));
    }
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(FrameError::PayloadTooLarge(payload.len()));
    }
    let mut prefix = [0u8; 8];
    prefix[0..4].copy_from_slice(&(header_bytes.len() as u32).to_be_bytes());
    prefix[4..8].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    writer.write_all(&prefix)?;
    writer.write_all(&header_bytes)?;
    if !payload.is_empty() {
        writer.write_all(payload)?;
    }
    writer.flush()?;
    Ok(())
}

pub fn read_frame<R: Read>(reader: &mut R) -> Result<Frame, FrameError> {
    let mut prefix = [0u8; 8];
    match reader.read_exact(&mut prefix) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => return Err(FrameError::Eof),
        Err(err) => return Err(FrameError::Io(err)),
    }
    let header_len = u32::from_be_bytes([prefix[0], prefix[1], prefix[2], prefix[3]]) as usize;
    let payload_len = u32::from_be_bytes([prefix[4], prefix[5], prefix[6], prefix[7]]) as usize;
    if header_len == 0 || header_len > MAX_HEADER_BYTES {
        return Err(FrameError::HeaderTooLarge(header_len));
    }
    if payload_len > MAX_PAYLOAD_BYTES {
        return Err(FrameError::PayloadTooLarge(payload_len));
    }

    let mut header_buf = vec![0u8; header_len];
    reader.read_exact(&mut header_buf)?;
    let envelope: Envelope = serde_json::from_slice(&header_buf)?;

    let mut payload = vec![0u8; payload_len];
    if payload_len > 0 {
        reader.read_exact(&mut payload)?;
    }
    Ok(Frame { envelope, payload })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::envelope::PROTOCOL_VERSION;
    use std::io::Cursor;

    #[test]
    fn roundtrip_envelope_and_binary_payload() {
        let env = Envelope {
            protocol_version: PROTOCOL_VERSION,
            kind: crate::envelope::MessageKind::Request,
            epoch: 7,
            request_id: Some("req-1".into()),
            op: Some("input".into()),
            timeout_ms: Some(30_000),
            error_code: None,
            error_message: None,
            transient: None,
            capabilities: None,
            body: Some(serde_json::json!({ "directory": "/tmp/a" })),
        };
        let payload = vec![0u8, 1, 2, 255, 42];
        let mut buf = Vec::new();
        write_frame(&mut buf, &env, &payload).expect("write frame");

        let mut cursor = Cursor::new(buf);
        let decoded = read_frame(&mut cursor).expect("read frame");
        assert_eq!(decoded.envelope.epoch, 7);
        assert_eq!(decoded.envelope.request_id.as_deref(), Some("req-1"));
        assert_eq!(decoded.payload, payload);
    }

    #[test]
    fn rejects_oversized_header_as_size_limit_error() {
        let env = Envelope {
            protocol_version: PROTOCOL_VERSION,
            kind: crate::envelope::MessageKind::Event,
            epoch: 1,
            request_id: None,
            op: Some("result".into()),
            timeout_ms: None,
            error_code: None,
            error_message: None,
            transient: None,
            capabilities: None,
            body: Some(serde_json::json!({ "big": "x".repeat(MAX_HEADER_BYTES + 16) })),
        };
        let err = encode_frame(&env, &[]).expect_err("must reject oversized header");
        assert!(err.is_size_limit());
    }
}
