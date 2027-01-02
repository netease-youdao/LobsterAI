#![cfg(windows)]

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use windows_sys::Win32::Foundation::{CloseHandle, HWND};
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
use windows_sys::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME,
    QUNS_RUNNING_D3D_FULL_SCREEN,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, FindWindowW, GetCursorInfo, GetForegroundWindow, GetMessageW,
    GetWindowThreadProcessId, IsWindowVisible, LoadCursorW, PostThreadMessageW, TranslateMessage,
    CURSORINFO, CURSOR_SHOWING, EVENT_SYSTEM_FOREGROUND, IDC_APPSTARTING, IDC_ARROW, IDC_CROSS,
    IDC_HAND, IDC_HELP, IDC_IBEAM, IDC_NO, IDC_SIZEALL, IDC_SIZENESW, IDC_SIZENS, IDC_SIZENWSE,
    IDC_SIZEWE, IDC_UPARROW, IDC_WAIT, MSG, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
    WM_QUIT,
};

use crate::{ForegroundState, NativeMonitorEvent};

const MAX_PATH_CHARS: usize = 1024;
const KEY_DOWN_MASK: i16 = -32768; // 0x8000

fn process_name_for_pid(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    static CACHE: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(hit) = cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&pid)
        .cloned()
    {
        return Some(hit);
    }

    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return None;
    }
    let mut buf = vec![0u16; MAX_PATH_CHARS];
    let mut len = buf.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) };
    unsafe { CloseHandle(handle) };
    if ok == 0 || len == 0 {
        return None;
    }
    let full = String::from_utf16_lossy(&buf[..len as usize]);
    let name = full.rsplit('\\').next()?.to_ascii_lowercase();
    if name.is_empty() {
        return None;
    }
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() > 256 {
        guard.clear();
    }
    guard.insert(pid, name.clone());
    Some(name)
}

fn foreground_from_hwnd(hwnd: HWND) -> ForegroundState {
    if hwnd.is_null() {
        return ForegroundState {
            app_id: None,
            pid: None,
        };
    }
    let mut pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    let app_id = process_name_for_pid(pid);
    ForegroundState {
        app_id,
        pid: if pid > 0 { Some(pid) } else { None },
    }
}

pub fn query_foreground() -> ForegroundState {
    let hwnd = unsafe { GetForegroundWindow() };
    foreground_from_hwnd(hwnd)
}

pub fn query_user_busy() -> bool {
    let mut state: i32 = 0;
    let hr = unsafe { SHQueryUserNotificationState(&mut state) };
    if hr != 0 {
        return false;
    }
    matches!(
        state,
        QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE | QUNS_QUIET_TIME
    )
}

pub fn query_cursor_kind() -> Option<&'static str> {
    let text_cursor = unsafe { LoadCursorW(std::ptr::null_mut(), IDC_IBEAM) };
    if text_cursor.is_null() {
        return None;
    }
    let non_text = [
        IDC_ARROW,
        IDC_WAIT,
        IDC_CROSS,
        IDC_UPARROW,
        IDC_SIZENWSE,
        IDC_SIZENESW,
        IDC_SIZEWE,
        IDC_SIZENS,
        IDC_SIZEALL,
        IDC_NO,
        IDC_HAND,
        IDC_APPSTARTING,
        IDC_HELP,
    ];
    let mut info: CURSORINFO = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<CURSORINFO>() as u32;
    let ok = unsafe { GetCursorInfo(&mut info) };
    if ok == 0 || (info.flags & CURSOR_SHOWING) == 0 || info.hCursor.is_null() {
        return None;
    }
    if info.hCursor == text_cursor {
        return Some("text");
    }
    for id in non_text {
        let h = unsafe { LoadCursorW(std::ptr::null_mut(), id) };
        if h == info.hCursor {
            return Some("system");
        }
    }
    Some("custom")
}

fn is_left_button_down() -> bool {
    unsafe { (GetAsyncKeyState(VK_LBUTTON as i32) & KEY_DOWN_MASK) != 0 }
}

fn is_shell_drag_visible() -> bool {
    let class_name: Vec<u16> = "SysDragImage\0".encode_utf16().collect();
    let hwnd = unsafe { FindWindowW(class_name.as_ptr(), std::ptr::null()) };
    !hwnd.is_null() && unsafe { IsWindowVisible(hwnd) != 0 }
}

static FG_CALLBACK: OnceLock<Mutex<Option<Box<dyn Fn(NativeMonitorEvent) + Send + Sync>>>> =
    OnceLock::new();
static FG_ENABLED_FLAG: OnceLock<Arc<AtomicBool>> = OnceLock::new();

unsafe extern "system" fn win_event_proc(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    _id_object: i32,
    _id_child: i32,
    _event_thread: u32,
    _event_time: u32,
) {
    if !FG_ENABLED_FLAG
        .get()
        .is_some_and(|flag| flag.load(Ordering::Relaxed))
    {
        return;
    }
    let fg = foreground_from_hwnd(hwnd);
    if let Some(app_id) = fg.app_id {
        if let Some(slot) = FG_CALLBACK.get() {
            if let Ok(guard) = slot.lock() {
                if let Some(cb) = guard.as_ref() {
                    cb(NativeMonitorEvent::ForegroundChange {
                        app_id,
                        pid: fg.pid,
                    });
                }
            }
        }
    }
}

/// Event-driven Win32 foreground hook (`SetWinEventHook`) + shell drag monitor,
/// eliminating 1-second `koffi` foreground polling.
pub fn run_monitor_loop<F>(
    stop: Arc<AtomicBool>,
    drag_enabled: Arc<AtomicBool>,
    foreground_enabled: Arc<AtomicBool>,
    emit: F,
) where
    F: Fn(NativeMonitorEvent) + Send + Sync + 'static,
{
    let _ = FG_ENABLED_FLAG.set(Arc::clone(&foreground_enabled));
    let emitter = Arc::new(emit);
    {
        let cb_emit = Arc::clone(&emitter);
        let slot = FG_CALLBACK.get_or_init(|| Mutex::new(None));
        *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(move |ev| cb_emit(ev)));
    }

    // Dedicated message-pump thread for zero-polling EVENT_SYSTEM_FOREGROUND callbacks.
    let hook_tid = Arc::new(Mutex::new(0u32));
    let hook_tid_writer = Arc::clone(&hook_tid);
    let hook_thread = thread::spawn(move || unsafe {
        let tid = windows_sys::Win32::System::Threading::GetCurrentThreadId();
        *hook_tid_writer.lock().unwrap_or_else(|e| e.into_inner()) = tid;
        let hook = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            std::ptr::null_mut(),
            Some(win_event_proc),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if !hook.is_null() {
            UnhookWinEvent(hook);
        }
    });

    let mut dragging = false;
    while !stop.load(Ordering::Relaxed) {
        if !drag_enabled.load(Ordering::Relaxed) {
            if dragging {
                dragging = false;
                emitter(NativeMonitorEvent::DragEnd);
            }
            thread::sleep(Duration::from_millis(250));
            continue;
        }
        let down = is_left_button_down();
        if down && !dragging && is_shell_drag_visible() {
            dragging = true;
            emitter(NativeMonitorEvent::DragStart { paths: Vec::new() });
        } else if !down && dragging {
            dragging = false;
            emitter(NativeMonitorEvent::DragEnd);
        }
        thread::sleep(Duration::from_millis(if down { 80 } else { 180 }));
    }

    let tid = *hook_tid.lock().unwrap_or_else(|e| e.into_inner());
    if tid != 0 {
        unsafe { PostThreadMessageW(tid, WM_QUIT, 0, 0) };
    }
    let _ = hook_thread.join();
}
