#![cfg(target_os = "macos")]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSPasteboard, NSWorkspace};
use objc2_foundation::{NSString, NSURL};

use crate::{ForegroundState, NativeMonitorEvent};

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
}

const CG_EVENT_SOURCE_COMBINED_SESSION_STATE: i32 = 0;
const CG_MOUSE_BUTTON_LEFT: u32 = 0;
const MAX_DRAG_PATHS: usize = 20;

pub fn is_left_button_down() -> bool {
    unsafe { CGEventSourceButtonState(CG_EVENT_SOURCE_COMBINED_SESSION_STATE, CG_MOUSE_BUTTON_LEFT) }
}

pub fn query_foreground() -> ForegroundState {
    autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let Some(front) = workspace.frontmostApplication() else {
            return ForegroundState {
                app_id: None,
                pid: None,
            };
        };
        let app_id = front.bundleIdentifier().map(|s| s.to_string());
        let raw_pid = front.processIdentifier();
        let pid = if raw_pid > 0 {
            Some(raw_pid as u32)
        } else {
            None
        };
        ForegroundState { app_id, pid }
    })
}

fn read_drag_pasteboard_paths(pb: &NSPasteboard) -> Vec<String> {
    let mut files = Vec::new();
    let file_url_type = NSString::from_str("public.file-url");

    if let Some(items) = pb.pasteboardItems() {
        let count = items.count().min(MAX_DRAG_PATHS);
        for idx in 0..count {
            let item = items.objectAtIndex(idx);
            let Some(url_str) = item.stringForType(&file_url_type) else {
                continue;
            };
            let Some(file_url) = NSURL::URLWithString(&url_str) else {
                continue;
            };
            if file_url.isFileURL() {
                if let Some(path) = file_url.path() {
                    files.push(path.to_string());
                }
            }
        }
    }

    if files.is_empty() {
        let legacy_type = NSString::from_str("NSFilenamesPboardType");
        if let Some(raw_list) = pb.propertyListForType(&legacy_type) {
            if let Ok(arr) = raw_list.downcast::<objc2_foundation::NSArray>() {
                let count = arr.count().min(MAX_DRAG_PATHS);
                for idx in 0..count {
                    let obj = arr.objectAtIndex(idx);
                    if let Ok(s) = obj.downcast::<NSString>() {
                        files.push(s.to_string());
                    }
                }
            }
        }
    }

    files
}

/// Native macOS monitor loop using type-safe `objc2-app-kit` bindings (zero hand-rolled
/// `objc_msgSend` transmutes and ~5x lower RSS than the legacy JXA `osascript` sidecar),
/// without triggering macOS Accessibility prompts.
pub fn run_monitor_loop<F>(
    stop: Arc<AtomicBool>,
    drag_enabled: Arc<AtomicBool>,
    foreground_enabled: Arc<AtomicBool>,
    mut emit: F,
) where
    F: FnMut(NativeMonitorEvent),
{
    let mut last_change_count: Option<isize> = None;
    let mut drag_emitted = false;
    let mut last_fg: Option<(String, Option<u32>)> = None;

    while !stop.load(Ordering::Relaxed) {
        let want_drag = drag_enabled.load(Ordering::Relaxed);
        let want_fg = foreground_enabled.load(Ordering::Relaxed);

        if !want_drag && !want_fg {
            if drag_emitted {
                drag_emitted = false;
                emit(NativeMonitorEvent::DragEnd);
            }
            last_change_count = None;
            thread::sleep(Duration::from_millis(250));
            continue;
        }

        let mut pressed = false;
        autoreleasepool(|_| {
            if want_drag {
                let drag_pb_name = NSString::from_str("Apple CFPasteboard drag");
                let pb = NSPasteboard::pasteboardWithName(&drag_pb_name);
                let count = pb.changeCount();
                let prev = last_change_count.get_or_insert(count);
                pressed = is_left_button_down();
                if pressed {
                    if !drag_emitted && count != *prev {
                        *prev = count;
                        let paths = read_drag_pasteboard_paths(&pb);
                        if !paths.is_empty() {
                            drag_emitted = true;
                            emit(NativeMonitorEvent::DragStart { paths });
                        }
                    }
                } else {
                    if drag_emitted {
                        drag_emitted = false;
                        emit(NativeMonitorEvent::DragEnd);
                    }
                    *prev = count;
                }
            } else if drag_emitted {
                drag_emitted = false;
                emit(NativeMonitorEvent::DragEnd);
                last_change_count = None;
            }

            if want_fg {
                let fg = query_foreground();
                if let Some(app_id) = fg.app_id {
                    let next = (app_id.clone(), fg.pid);
                    if last_fg.as_ref() != Some(&next) {
                        last_fg = Some(next);
                        emit(NativeMonitorEvent::ForegroundChange {
                            app_id,
                            pid: fg.pid,
                        });
                    }
                }
            }
        });

        let sleep_ms = if pressed { 80 } else { 250 };
        thread::sleep(Duration::from_millis(sleep_ms));
    }
}
