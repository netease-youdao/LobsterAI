pub mod envelope;
pub mod frame;
pub mod transport;

pub use envelope::{Envelope, HelloAckPayload, HelloPayload, MessageKind, PROTOCOL_VERSION};
pub use frame::{
    encode_frame, read_frame, write_frame, Frame, FrameError, MAX_HEADER_BYTES, MAX_PAYLOAD_BYTES,
};
#[cfg(feature = "tokio")]
pub use transport::async_ipc;
pub use transport::{connect_ipc, IpcReader, IpcWriter};
