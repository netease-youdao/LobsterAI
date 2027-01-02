pub mod fs_ops;
pub mod zip_seal;

pub use fs_ops::{
    capture, write_input, verify, CaptureArgs, FileSnapshot, HtmlBundleArgs, HtmlBundleMember,
    InputArgs, SnapshotError, VerifyArgs, VerifySnapshotRef, LIMIT_BYTES,
};
pub use zip_seal::seal_html_bundle;

pub const SIDECAR_ROLE: &str = "file-snapshot";

pub fn supported_capabilities() -> Vec<String> {
    vec![
        "capture".to_string(),
        "verify".to_string(),
        "input".to_string(),
        "htmlBundle".to_string(),
    ]
}
