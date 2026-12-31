use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use url::Url;

pub const LIMIT_REQUESTS: usize = 6;
pub const LIMIT_BODY_BYTES: usize = 2 * 1024 * 1024;
pub const LIMIT_HEADER_BYTES: usize = 16 * 1024;
pub const LIMIT_ARTIFACT_PART_BYTES: usize = 4 * 1024 * 1024;
pub const LIMIT_INPUT_PART_BYTES: usize = 8 * 1024 * 1024;
pub const LIMIT_BINARY_BYTES: usize = 100 * 1024 * 1024;
pub const LIMIT_BINARY_CHUNK_BYTES: usize = 64 * 1024;
pub const LIMIT_STANDARD_TIMEOUT_MS: u64 = 30_000;
pub const LIMIT_BINARY_TIMEOUT_MS: u64 = 120_000;
pub const LIMIT_JSON_DEPTH: usize = 32;
pub const LIMIT_JSON_NODES: usize = 20_000;
pub const LIMIT_WS_URL_BYTES: usize = 8192;
pub const LIMIT_WS_FRAME_BYTES: usize = 64 * 1024;
pub const LIMIT_WS_SEND_BYTES: usize = 4096;
pub const LIMIT_WS_FRAMES_PENDING: usize = 16;
pub const LIMIT_WS_FRAMES_PER_SECOND: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Lane {
    Control,
    Live,
    Background,
}

impl Lane {
    pub fn capacity(self) -> usize {
        match self {
            Lane::Control => 3,
            Lane::Live => 2,
            Lane::Background => 1,
        }
    }
}

pub fn is_valid_uuid(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (i, &ch) in b.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if ch != b'-' {
                return false;
            }
        } else if !ch.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

pub fn is_valid_request_id_lower(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

fn is_safe_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 64
        && seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_positive_part_number(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 10
        && seg.as_bytes()[0] != b'0'
        && seg.bytes().all(|b| b.is_ascii_digit())
}

fn is_allowed_scheme(url: &Url, allow_insecure_loopback: bool) -> bool {
    if url.scheme() == "https" {
        return true;
    }
    if allow_insecure_loopback && url.scheme() == "http" {
        return matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1"));
    }
    false
}

pub fn is_allowed_ws_url(url: &Url, allow_insecure_loopback: bool) -> bool {
    let scheme_ok = if url.scheme() == "wss" {
        true
    } else if allow_insecure_loopback && url.scheme() == "ws" {
        matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1"))
    } else {
        false
    };
    scheme_ok && url.path().starts_with("/api/remote/v1/")
}

pub fn is_request_allowed(url: &Url, method: &str, allow_insecure_loopback: bool) -> bool {
    if !is_allowed_scheme(url, allow_insecure_loopback) {
        return false;
    }
    if !matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
        return false;
    }
    let path = url.path();
    if path.starts_with("/api/remote/v1/")
        || path.starts_with("/api/remote/v2/")
        || path.starts_with("/api/remote/v3/")
    {
        return true;
    }
    if method == "GET" {
        if let Some(rest) = path.strip_prefix("/api/remote/v4/devices/") {
            if let Some(device_id) = rest.strip_suffix("/commands/unresolved") {
                return is_safe_segment(device_id);
            }
        }
    }
    false
}

pub fn upload_limit_bytes(url: &Url, method: &str, allow_insecure_loopback: bool) -> usize {
    if !is_allowed_scheme(url, allow_insecure_loopback) || !method.eq_ignore_ascii_case("PUT") {
        return 0;
    }
    let Some(rest) = url.path().strip_prefix("/api/remote/v1/") else {
        return 0;
    };
    let parts: Vec<&str> = rest.split('/').collect();
    match parts.as_slice() {
        ["artifact-uploads", id, "parts", part]
            if is_safe_segment(id) && is_positive_part_number(part) =>
        {
            LIMIT_ARTIFACT_PART_BYTES
        }
        ["artifact-uploads", id, "preview-bundle" | "compatible-preview", "parts", part]
            if is_safe_segment(id) && is_positive_part_number(part) =>
        {
            LIMIT_ARTIFACT_PART_BYTES
        }
        ["input-assets", id, "parts", part]
            if is_safe_segment(id) && is_positive_part_number(part) =>
        {
            LIMIT_INPUT_PART_BYTES
        }
        _ => 0,
    }
}

pub fn is_binary_download(url: &Url, method: &str, allow_insecure_loopback: bool) -> bool {
    if !is_allowed_scheme(url, allow_insecure_loopback) || !method.eq_ignore_ascii_case("GET") {
        return false;
    }
    let Some(rest) = url.path().strip_prefix("/api/remote/v1/input-assets/") else {
        return false;
    };
    let Some(id) = rest.strip_suffix("/content") else {
        return false;
    };
    is_safe_segment(id)
}

fn contains_segment(path: &str, candidates: &[&str]) -> bool {
    path.split('/').any(|seg| candidates.contains(&seg))
}

pub fn request_lane(url: &Url, method: &str, allow_insecure_loopback: bool) -> Lane {
    let path = url.path();
    if path == "/api/remote/v1/automation-history/follow-up" {
        return Lane::Control;
    }
    if path == "/api/remote/v1/automation-history" {
        return Lane::Background;
    }
    if is_binary_download(url, method, allow_insecure_loopback)
        || upload_limit_bytes(url, method, allow_insecure_loopback) > 0
    {
        return Lane::Background;
    }
    let upper = method.to_ascii_uppercase();
    if upper == "POST" {
        if let Some(rest) = path.strip_prefix("/api/remote/v1/input-preparations/") {
            let parts: Vec<&str> = rest.split('/').collect();
            if parts.len() == 2 && !parts[0].is_empty() && matches!(parts[1], "renew" | "result") {
                return Lane::Control;
            }
        }
    }
    if upper == "GET" {
        if let Some(rest) = path
            .strip_prefix("/api/remote/v1/devices/")
            .or_else(|| path.strip_prefix("/api/remote/v2/devices/"))
        {
            let parts: Vec<&str> = rest.split('/').collect();
            if parts.len() == 2 && !parts[0].is_empty() && parts[1] == "input-preparations" {
                return Lane::Background;
            }
        }
    }

    let receipt = upper == "GET" && is_sync_receipt_path(path);
    let abort = is_sync_abort_path(path);
    let control_seg = contains_segment(
        path,
        &[
            "control",
            "commands",
            "connection-tickets",
            "capabilities",
            "mode-activations",
            "device-connections",
            "device-connection-operations",
        ],
    );
    let device_control = is_device_control_path(path);
    if receipt || abort || control_seg || device_control {
        return Lane::Control;
    }
    let live_seg = contains_segment(path, &["live-projections", "sessions", "devices"]);
    let file_or_content = path.contains("/files/") || path.contains("/contents/");
    if live_seg && !file_or_content {
        Lane::Live
    } else {
        Lane::Background
    }
}

fn is_sync_receipt_path(path: &str) -> bool {
    if path == "/api/remote/v3/sync/state" {
        return true;
    }
    if let Some(rest) = path.strip_prefix("/api/remote/v3/sync/") {
        let parts: Vec<&str> = rest.split('/').collect();
        if parts.len() == 2
            && !parts[1].is_empty()
            && matches!(parts[0], "recoveries" | "live-projections" | "mode-activations")
        {
            return true;
        }
    }
    if let Some(rest) = path.strip_prefix("/api/remote/v1/sync/imports/") {
        return !rest.is_empty() && !rest.contains('/');
    }
    false
}

fn is_sync_abort_path(path: &str) -> bool {
    if let Some(rest) = path
        .strip_prefix("/api/remote/v3/sync/recoveries/")
        .or_else(|| path.strip_prefix("/api/remote/v1/sync/imports/"))
    {
        let parts: Vec<&str> = rest.split('/').collect();
        return parts.len() == 2 && !parts[0].is_empty() && parts[1] == "abort";
    }
    false
}

fn is_device_control_path(path: &str) -> bool {
    let Some(idx) = path.find("/devices/") else {
        return false;
    };
    let rest = &path[idx + "/devices/".len()..];
    let parts: Vec<&str> = rest.split('/').collect();
    if matches!(parts.first().copied(), Some("register" | "connections")) {
        return true;
    }
    parts.len() >= 3
        && !parts[0].is_empty()
        && parts[1] == "connection"
        && matches!(parts[2], "remove" | "resume")
}

pub fn is_canonical_base64(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() % 4 != 0 {
        return false;
    }
    if b.is_empty() {
        return true;
    }
    let end = if value.ends_with("==") {
        b.len() - 2
    } else if value.ends_with('=') {
        b.len() - 1
    } else {
        b.len()
    };
    for &ch in &b[..end] {
        let ok = ch.is_ascii_alphanumeric() || ch == b'+' || ch == b'/';
        if !ok {
            return false;
        }
    }
    if end == b.len() - 2 {
        return matches!(b[end - 1], b'A' | b'Q' | b'g' | b'w');
    }
    if end == b.len() - 1 {
        return b"AEIMQUYcgkosw048".contains(&b[end - 1]);
    }
    true
}

pub fn is_bounded_json(value: &Value) -> bool {
    let mut stack: Vec<(&Value, usize)> = vec![(value, 0)];
    let mut nodes: usize = 0;
    while let Some((curr, depth)) = stack.pop() {
        nodes += 1;
        if nodes > LIMIT_JSON_NODES || depth > LIMIT_JSON_DEPTH {
            return false;
        }
        match curr {
            Value::Array(items) => {
                if items.len() + stack.len() + nodes > LIMIT_JSON_NODES {
                    return false;
                }
                for item in items {
                    stack.push((item, depth + 1));
                }
            }
            Value::Object(map) => {
                if map.len() + stack.len() + nodes > LIMIT_JSON_NODES {
                    return false;
                }
                for item in map.values() {
                    stack.push((item, depth + 1));
                }
            }
            _ => {}
        }
    }
    true
}

pub fn parse_retry_after_ms(header: Option<&str>) -> Option<u64> {
    let raw = header?.trim();
    if !raw.is_empty() && raw.bytes().all(|b| b.is_ascii_digit()) {
        return raw.parse::<u64>().ok()?.checked_mul(1000);
    }
    if raw.to_ascii_uppercase().ends_with("GMT") {
        let target = httpdate::parse_http_date(raw).ok()?;
        let now = SystemTime::now();
        let diff = target.duration_since(now).unwrap_or_default();
        return Some(diff.as_millis() as u64);
    }
    None
}

pub fn map_peer_close_reason(code: u16, reason: &str) -> &'static str {
    if code == 4403 && matches!(reason, "Device revoked" | "Authorization denied") {
        "SOCKET_AUTHORIZATION_DENIED"
    } else {
        "SOCKET_CLOSED"
    }
}

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_allowlist_and_lanes_match_ts_protocol() {
        let allowed = [
            ("https://example.invalid/api/remote/v1/devices/desktop/commands?state=unresolved", "GET"),
            ("https://example.invalid/api/remote/v2/device-connections", "GET"),
            ("https://example.invalid/api/remote/v3/sync/recoveries/r1", "GET"),
            ("https://example.invalid/api/remote/v4/devices/desktop-1/commands/unresolved", "GET"),
        ];
        for (raw, method) in allowed {
            let u = Url::parse(raw).unwrap();
            assert!(is_request_allowed(&u, method, false), "expected allow: {raw}");
        }

        let denied = [
            ("https://example.invalid/api/remote/v4/capabilities", "GET"),
            ("https://example.invalid/api/remote/v4/devices/desktop/commands/unresolved", "POST"),
            ("http://example.invalid/api/remote/v1/devices/register", "POST"),
        ];
        for (raw, method) in denied {
            let u = Url::parse(raw).unwrap();
            assert!(!is_request_allowed(&u, method, false), "expected deny: {raw}");
        }

        let upload = Url::parse("https://example.invalid/api/remote/v1/artifact-uploads/up-1/parts/1").unwrap();
        assert_eq!(upload_limit_bytes(&upload, "PUT", false), LIMIT_ARTIFACT_PART_BYTES);
        assert_eq!(request_lane(&upload, "PUT", false), Lane::Background);

        let dl = Url::parse("https://example.invalid/api/remote/v1/input-assets/a1/content").unwrap();
        assert!(is_binary_download(&dl, "GET", false));
        assert_eq!(request_lane(&dl, "GET", false), Lane::Background);

        let ctrl = Url::parse("https://example.invalid/api/remote/v1/input-preparations/p1/renew").unwrap();
        assert_eq!(request_lane(&ctrl, "POST", false), Lane::Control);
    }

    #[test]
    fn json_bounds_and_base64_checks() {
        let mut deep = Value::Null;
        for _ in 0..35 {
            deep = serde_json::json!({ "a": deep });
        }
        assert!(!is_bounded_json(&deep));
        assert!(is_bounded_json(&serde_json::json!({ "ok": [1, 2, 3] })));
        assert!(is_canonical_base64("YWJj"));
        assert!(!is_canonical_base64("YWJ="));
    }

    #[test]
    fn matches_shared_remote_network_policy_contract_fixture() {
        let raw = include_str!("../../../../src/shared/rustContracts/remoteNetworkPolicy.json");
        let spec: Value = serde_json::from_str(raw).expect("valid policy contract json");

        assert_eq!(spec["limits"]["requests"].as_u64().unwrap() as usize, LIMIT_REQUESTS);
        assert_eq!(spec["limits"]["bodyBytes"].as_u64().unwrap() as usize, LIMIT_BODY_BYTES);
        assert_eq!(spec["limits"]["headerBytes"].as_u64().unwrap() as usize, LIMIT_HEADER_BYTES);
        assert_eq!(
            spec["limits"]["artifactPartBytes"].as_u64().unwrap() as usize,
            LIMIT_ARTIFACT_PART_BYTES
        );
        assert_eq!(
            spec["limits"]["inputPartBytes"].as_u64().unwrap() as usize,
            LIMIT_INPUT_PART_BYTES
        );
        assert_eq!(spec["limits"]["binaryBytes"].as_u64().unwrap() as usize, LIMIT_BINARY_BYTES);
        assert_eq!(
            spec["limits"]["binaryChunkBytes"].as_u64().unwrap() as usize,
            LIMIT_BINARY_CHUNK_BYTES
        );
        assert_eq!(spec["limits"]["jsonDepth"].as_u64().unwrap() as usize, LIMIT_JSON_DEPTH);
        assert_eq!(spec["limits"]["jsonNodes"].as_u64().unwrap() as usize, LIMIT_JSON_NODES);

        assert_eq!(spec["laneCapacities"]["control"].as_u64().unwrap() as usize, Lane::Control.capacity());
        assert_eq!(spec["laneCapacities"]["live"].as_u64().unwrap() as usize, Lane::Live.capacity());
        assert_eq!(spec["laneCapacities"]["background"].as_u64().unwrap() as usize, Lane::Background.capacity());

        for case in spec["routeAllowlist"].as_array().unwrap() {
            let u = Url::parse(case["url"].as_str().unwrap()).unwrap();
            let method = case["method"].as_str().unwrap();
            let expected = case["allowed"].as_bool().unwrap();
            assert_eq!(is_request_allowed(&u, method, false), expected, "allowlist mismatch: {case}");
        }

        for case in spec["uploadLimits"].as_array().unwrap() {
            let u = Url::parse(case["url"].as_str().unwrap()).unwrap();
            let method = case["method"].as_str().unwrap();
            let expected = case["expectedBytes"].as_u64().unwrap() as usize;
            assert_eq!(upload_limit_bytes(&u, method, false), expected, "upload limit mismatch: {case}");
        }

        for case in spec["binaryDownloads"].as_array().unwrap() {
            let u = Url::parse(case["url"].as_str().unwrap()).unwrap();
            let method = case["method"].as_str().unwrap();
            let expected = case["expected"].as_bool().unwrap();
            assert_eq!(is_binary_download(&u, method, false), expected, "download mismatch: {case}");
        }

        for case in spec["requestLanes"].as_array().unwrap() {
            let u = Url::parse(case["url"].as_str().unwrap()).unwrap();
            let method = case["method"].as_str().unwrap();
            let expected = match case["expectedLane"].as_str().unwrap() {
                "control" => Lane::Control,
                "live" => Lane::Live,
                "background" => Lane::Background,
                other => panic!("unknown lane {other}"),
            };
            assert_eq!(request_lane(&u, method, false), expected, "lane mismatch: {case}");
        }

        for case in spec["peerCloseReasons"].as_array().unwrap() {
            let code = case["code"].as_u64().unwrap() as u16;
            let reason = case["reason"].as_str().unwrap();
            let expected = case["expected"].as_str().unwrap();
            assert_eq!(map_peer_close_reason(code, reason), expected, "close reason mismatch: {case}");
        }
    }
}
