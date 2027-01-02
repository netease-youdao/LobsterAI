pub mod http_client;
pub mod net_config;
pub mod policy;
pub mod ws_client;

pub const SIDECAR_ROLE: &str = "remote-net";

pub fn supported_capabilities() -> Vec<String> {
    vec![
        "fetch".to_string(),
        "binaryUpload".to_string(),
        "binaryDownload".to_string(),
        "binaryBody".to_string(),
        "websocket".to_string(),
    ]
}
