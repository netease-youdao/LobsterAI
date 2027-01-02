use std::env;
use std::process;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use lobster_companion_native::{
    query_cursor_kind, query_foreground, query_user_busy, supported_capabilities,
    NativeMonitorEvent, SubscriptionConfig, SIDECAR_ROLE,
};
use lobster_ipc::{
    connect_ipc, read_frame, write_frame, Envelope, Frame, HelloAckPayload, HelloPayload,
    IpcWriter, MessageKind, PROTOCOL_VERSION,
};
use serde_json::{json, Value};

const ENV_IPC_SOCKET: &str = "LOBSTERAI_RUST_IPC_SOCKET";
const ENV_IPC_SECRET: &str = "LOBSTERAI_RUST_IPC_SECRET";
const ENV_IPC_EPOCH: &str = "LOBSTERAI_RUST_IPC_EPOCH";

fn send_envelope(writer: &Arc<Mutex<IpcWriter>>, env: &Envelope) -> bool {
    let mut guard = match writer.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    write_frame(&mut *guard, env, &[]).is_ok()
}

fn send_event(writer: &Arc<Mutex<IpcWriter>>, epoch: u64, op: &str, body: Value) -> bool {
    let env = Envelope {
        protocol_version: PROTOCOL_VERSION,
        kind: MessageKind::Event,
        epoch,
        request_id: None,
        op: Some(op.to_string()),
        timeout_ms: None,
        error_code: None,
        error_message: None,
        transient: None,
        capabilities: None,
        body: Some(body),
    };
    send_envelope(writer, &env)
}

fn main() {
    let socket = match env::var(ENV_IPC_SOCKET) {
        Ok(val) if !val.trim().is_empty() => val,
        _ => {
            eprintln!("[lobster-companion-native] missing {ENV_IPC_SOCKET}");
            process::exit(2);
        }
    };
    let secret = match env::var(ENV_IPC_SECRET) {
        Ok(val) if !val.is_empty() => val,
        _ => {
            eprintln!("[lobster-companion-native] missing {ENV_IPC_SECRET}");
            process::exit(2);
        }
    };
    let epoch: u64 = env::var(ENV_IPC_EPOCH)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);

    env::remove_var(ENV_IPC_SECRET);

    let (mut reader, writer_stream) = match connect_ipc(&socket) {
        Ok(pair) => pair,
        Err(err) => {
            eprintln!("[lobster-companion-native] failed to connect IPC: {err}");
            process::exit(3);
        }
    };
    let writer = Arc::new(Mutex::new(writer_stream));

    let hello = Envelope {
        protocol_version: PROTOCOL_VERSION,
        kind: MessageKind::Hello,
        epoch,
        request_id: None,
        op: None,
        timeout_ms: None,
        error_code: None,
        error_message: None,
        transient: None,
        capabilities: Some(supported_capabilities()),
        body: serde_json::to_value(HelloPayload {
            secret,
            role: SIDECAR_ROLE.to_string(),
            pid: process::id(),
            capabilities: supported_capabilities(),
        })
        .ok(),
    };
    if !send_envelope(&writer, &hello) {
        eprintln!("[lobster-companion-native] hello write failed");
        process::exit(4);
    }

    let ack_frame = match read_frame(&mut reader) {
        Ok(frame) => frame,
        Err(err) => {
            eprintln!("[lobster-companion-native] hello ack read failed: {err}");
            process::exit(5);
        }
    };
    let ack_ok = ack_frame.envelope.kind == MessageKind::HelloAck
        && ack_frame.envelope.protocol_version == PROTOCOL_VERSION
        && ack_frame.envelope.epoch == epoch
        && ack_frame
            .envelope
            .body
            .and_then(|v| serde_json::from_value::<HelloAckPayload>(v).ok())
            .is_some_and(|ack| ack.accepted);
    if !ack_ok {
        eprintln!("[lobster-companion-native] handshake rejected");
        process::exit(5);
    }

    let stop = Arc::new(AtomicBool::new(false));
    let drag_enabled = Arc::new(AtomicBool::new(false));
    let foreground_enabled = Arc::new(AtomicBool::new(false));

    let monitor_handle = {
        let stop_flag = Arc::clone(&stop);
        let drag_flag = Arc::clone(&drag_enabled);
        let fg_flag = Arc::clone(&foreground_enabled);
        let ev_writer = Arc::clone(&writer);
        thread::spawn(move || {
            let emit = move |event: NativeMonitorEvent| match event {
                NativeMonitorEvent::DragStart { paths } => {
                    let _ = send_event(&ev_writer, epoch, "drag_start", json!({ "paths": paths }));
                }
                NativeMonitorEvent::DragEnd => {
                    let _ = send_event(&ev_writer, epoch, "drag_end", json!({}));
                }
                NativeMonitorEvent::ForegroundChange { app_id, pid } => {
                    let _ = send_event(
                        &ev_writer,
                        epoch,
                        "foreground_change",
                        json!({ "appId": app_id, "pid": pid }),
                    );
                }
            };
            #[cfg(target_os = "macos")]
            lobster_companion_native::macos::run_monitor_loop(
                stop_flag, drag_flag, fg_flag, emit,
            );
            #[cfg(windows)]
            lobster_companion_native::windows::run_monitor_loop(
                stop_flag, drag_flag, fg_flag, emit,
            );
            #[cfg(not(any(target_os = "macos", windows)))]
            {
                let _ = (drag_flag, fg_flag, emit);
                while !stop_flag.load(Ordering::Relaxed) {
                    thread::sleep(std::time::Duration::from_millis(250));
                }
            }
        })
    };

    loop {
        let Frame { envelope, .. } = match read_frame(&mut reader) {
            Ok(f) => f,
            Err(_) => break,
        };
        if envelope.protocol_version != PROTOCOL_VERSION || envelope.epoch != epoch {
            continue;
        }
        if envelope.kind == MessageKind::Heartbeat {
            let pong = Envelope {
                protocol_version: PROTOCOL_VERSION,
                kind: MessageKind::Heartbeat,
                epoch,
                request_id: envelope.request_id,
                op: None,
                timeout_ms: None,
                error_code: None,
                error_message: None,
                transient: None,
                capabilities: None,
                body: None,
            };
            if !send_envelope(&writer, &pong) {
                break;
            }
            continue;
        }
        if envelope.kind != MessageKind::Request {
            continue;
        }
        let Some(request_id) = envelope.request_id else {
            continue;
        };
        let op = envelope.op.as_deref().unwrap_or("");
        let reply_body = match op {
            "set_subscriptions" => {
                if let Some(cfg) = envelope
                    .body
                    .and_then(|v| serde_json::from_value::<SubscriptionConfig>(v).ok())
                {
                    drag_enabled.store(cfg.drag, Ordering::Relaxed);
                    foreground_enabled.store(cfg.foreground, Ordering::Relaxed);
                    json!({ "drag": cfg.drag, "foreground": cfg.foreground })
                } else {
                    json!({
                        "drag": drag_enabled.load(Ordering::Relaxed),
                        "foreground": foreground_enabled.load(Ordering::Relaxed),
                    })
                }
            }
            "queryState" | "query_state" => {
                let fg = query_foreground();
                json!({
                    "appId": fg.app_id,
                    "pid": fg.pid,
                    "cursorKind": query_cursor_kind(),
                    "userBusy": query_user_busy(),
                })
            }
            "cursorKind" | "cursor_kind" => json!({ "cursorKind": query_cursor_kind() }),
            "userBusy" | "user_busy" => json!({ "userBusy": query_user_busy() }),
            _ => json!({}),
        };
        let resp = Envelope {
            protocol_version: PROTOCOL_VERSION,
            kind: MessageKind::Response,
            epoch,
            request_id: Some(request_id),
            op: Some(op.to_string()),
            timeout_ms: None,
            error_code: None,
            error_message: None,
            transient: None,
            capabilities: None,
            body: Some(reply_body),
        };
        if !send_envelope(&writer, &resp) {
            break;
        }
    }

    stop.store(true, Ordering::Relaxed);
    let _ = monitor_handle.join();
}
