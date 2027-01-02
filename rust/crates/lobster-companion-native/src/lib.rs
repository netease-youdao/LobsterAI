#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
pub mod windows;

use serde::{Deserialize, Serialize};

pub const SIDECAR_ROLE: &str = "companion-native";

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionConfig {
    #[serde(default)]
    pub drag: bool,
    #[serde(default)]
    pub foreground: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundState {
    pub app_id: Option<String>,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NativeMonitorEvent {
    DragStart { paths: Vec<String> },
    DragEnd,
    ForegroundChange { app_id: String, pid: Option<u32> },
}

pub fn supported_capabilities() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        vec![
            "dragMonitor".to_string(),
            "foregroundMonitor".to_string(),
            "set_subscriptions".to_string(),
            "queryState".to_string(),
        ]
    }
    #[cfg(windows)]
    {
        vec![
            "dragMonitor".to_string(),
            "foregroundMonitor".to_string(),
            "set_subscriptions".to_string(),
            "cursorKind".to_string(),
            "userBusy".to_string(),
            "queryState".to_string(),
        ]
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        vec!["set_subscriptions".to_string(), "queryState".to_string()]
    }
}

pub fn query_foreground() -> ForegroundState {
    #[cfg(target_os = "macos")]
    {
        macos::query_foreground()
    }
    #[cfg(windows)]
    {
        windows::query_foreground()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        ForegroundState {
            app_id: None,
            pid: None,
        }
    }
}

pub fn query_cursor_kind() -> Option<&'static str> {
    #[cfg(windows)]
    {
        windows::query_cursor_kind()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn query_user_busy() -> bool {
    #[cfg(windows)]
    {
        windows::query_user_busy()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capabilities_are_non_empty() {
        let caps = supported_capabilities();
        assert!(caps.contains(&"queryState".to_string()));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_queries_frontmost_app_without_crashing() {
        let fg = query_foreground();
        // Headless CI may have no GUI session; verify call succeeds cleanly either way.
        if let Some(app_id) = fg.app_id {
            assert!(!app_id.is_empty());
        }
    }
}
