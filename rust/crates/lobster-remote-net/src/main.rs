use std::env;
use std::process;
use std::sync::Arc;
use std::time::Duration;

use lobster_ipc::async_ipc::{connect_ipc_async, read_frame_async, write_frame_async};
use lobster_ipc::{
    Envelope, Frame, HelloAckPayload, HelloPayload, MessageKind, PROTOCOL_VERSION,
};
use lobster_remote_net::http_client::{FetchMessage, HttpDispatcher, OutboundEvent};
use lobster_remote_net::net_config::build_shared_tls_config;
use lobster_remote_net::policy::now_epoch_ms;
use lobster_remote_net::ws_client::WsManager;
use lobster_remote_net::{supported_capabilities, SIDECAR_ROLE};
use serde_json::json;
use tokio::sync::mpsc;

const ENV_IPC_SOCKET: &str = "LOBSTERAI_RUST_IPC_SOCKET";
const ENV_IPC_SECRET: &str = "LOBSTERAI_RUST_IPC_SECRET";
const ENV_IPC_EPOCH: &str = "LOBSTERAI_RUST_IPC_EPOCH";
const ENV_ALLOW_INSECURE_LOOPBACK: &str = "LOBSTERAI_RUST_NET_ALLOW_LOOPBACK_HTTP";
const ENV_EXTRA_CA_PEM: &str = "LOBSTERAI_RUST_NET_EXTRA_CA_PEM";

/// Read true current live resident memory (not peak high-water mark).
fn current_rss_bytes() -> u64 {
    #[cfg(target_os = "macos")]
    {
        #[repr(C)]
        struct MachTaskBasicInfo {
            virtual_size: u64,
            resident_size: u64,
            resident_size_max: u64,
            user_time: [i32; 2],
            system_time: [i32; 2],
            policy: i32,
            suspend_count: i32,
        }
        extern "C" {
            fn mach_task_self() -> u32;
            fn task_info(
                target_task: u32,
                flavor: u32,
                task_info_out: *mut MachTaskBasicInfo,
                task_info_out_cnt: *mut u32,
            ) -> i32;
        }
        const MACH_TASK_BASIC_INFO: u32 = 20;
        let mut info: MachTaskBasicInfo = unsafe { std::mem::zeroed() };
        let mut count =
            (std::mem::size_of::<MachTaskBasicInfo>() / std::mem::size_of::<u32>()) as u32;
        let kr = unsafe { task_info(mach_task_self(), MACH_TASK_BASIC_INFO, &mut info, &mut count) };
        if kr == 0 {
            return info.resident_size;
        }
        return 0;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::ProcessStatus::{
            GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        let mut pmc: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
        pmc.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = unsafe { GetProcessMemoryInfo(GetCurrentProcess(), &mut pmc, pmc.cb) };
        if ok != 0 {
            return pmc.WorkingSetSize as u64;
        }
        return 0;
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(statm) = std::fs::read_to_string("/proc/self/statm") {
            if let Some(pages) = statm
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse::<u64>().ok())
            {
                let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
                let bytes_per_page = if page_size > 0 { page_size as u64 } else { 4096 };
                return pages.saturating_mul(bytes_per_page);
            }
        }
        return 0;
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        0
    }
}

fn main() {
    let socket = match env::var(ENV_IPC_SOCKET) {
        Ok(val) if !val.trim().is_empty() => val,
        _ => {
            eprintln!("[lobster-remote-net] missing {ENV_IPC_SOCKET}");
            process::exit(2);
        }
    };
    let secret = match env::var(ENV_IPC_SECRET) {
        Ok(val) if !val.is_empty() => val,
        _ => {
            eprintln!("[lobster-remote-net] missing {ENV_IPC_SECRET}");
            process::exit(2);
        }
    };
    let epoch: u64 = env::var(ENV_IPC_EPOCH)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);
    let env_allow_insecure_loopback = env::var(ENV_ALLOW_INSECURE_LOOPBACK)
        .ok()
        .is_some_and(|v| v.trim() == "1");
    let env_extra_ca_path = env::var(ENV_EXTRA_CA_PEM)
        .ok()
        .filter(|v| !v.trim().is_empty());

    // Clear ephemeral secret from environment immediately after reading.
    env::remove_var(ENV_IPC_SECRET);

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap_or_else(|err| {
            eprintln!("[lobster-remote-net] tokio runtime failed: {err}");
            process::exit(6);
        });

    rt.block_on(async move {
        let (mut reader, mut writer) = match connect_ipc_async(&socket).await {
            Ok(pair) => pair,
            Err(err) => {
                eprintln!("[lobster-remote-net] failed to connect IPC: {err}");
                process::exit(3);
            }
        };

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
        if let Err(err) = write_frame_async(&mut writer, &hello, &[]).await {
            eprintln!("[lobster-remote-net] hello write failed: {err}");
            process::exit(4);
        }

        let ack_frame = match read_frame_async(&mut reader).await {
            Ok(frame) => frame,
            Err(err) => {
                eprintln!("[lobster-remote-net] hello ack read failed: {err}");
                process::exit(5);
            }
        };
        let ack_payload = ack_frame
            .envelope
            .body
            .and_then(|v| serde_json::from_value::<HelloAckPayload>(v).ok());
        let ack_ok = ack_frame.envelope.kind == MessageKind::HelloAck
            && ack_frame.envelope.protocol_version == PROTOCOL_VERSION
            && ack_frame.envelope.epoch == epoch
            && ack_payload.as_ref().is_some_and(|ack| ack.accepted);
        if !ack_ok {
            eprintln!("[lobster-remote-net] handshake rejected");
            process::exit(5);
        }

        let ack = match ack_payload {
            Some(a) => a,
            None => process::exit(5),
        };
        let allow_insecure_loopback = ack
            .allow_insecure_loopback
            .unwrap_or(env_allow_insecure_loopback);
        // Prefer supervisor-delivered PEM content (zero disk reads by sidecar);
        // fall back to legacy env file path only when running standalone dev benchmarks.
        let ca_pem_content = match ack.ca_pem {
            Some(pem) if !pem.trim().is_empty() => Some(pem),
            _ => match env_extra_ca_path {
                Some(path) => match std::fs::read_to_string(&path) {
                    Ok(pem) => Some(pem),
                    Err(err) => {
                        eprintln!("[lobster-remote-net] failed to read extra CA {path}: {err}");
                        process::exit(7);
                    }
                },
                None => None,
            },
        };

        let tls_config = match build_shared_tls_config(ca_pem_content.as_deref()) {
            Ok(cfg) => cfg,
            Err(err) => {
                eprintln!("[lobster-remote-net] {err}");
                process::exit(7);
            }
        };

        // Bounded outbound channel prevents unbounded memory growth under IPC backpressure.
        let (out_tx, mut out_rx) = mpsc::channel::<OutboundEvent>(128);
        let dispatcher = match HttpDispatcher::new(
            out_tx.clone(),
            allow_insecure_loopback,
            Arc::clone(&tls_config),
        ) {
            Ok(d) => Arc::new(d),
            Err(err) => {
                eprintln!("[lobster-remote-net] {err}");
                process::exit(7);
            }
        };
        let ws = Arc::new(WsManager::new(
            out_tx.clone(),
            allow_insecure_loopback,
            tls_config,
        ));

        // Dedicated async writer task serializes outbound IPC frames without blocking or
        // killing the process on per-frame size-limit errors.
        let writer_handle = tokio::spawn(async move {
            while let Some(ev) = out_rx.recv().await {
                let kind = if ev.op == "__heartbeat" {
                    MessageKind::Heartbeat
                } else {
                    MessageKind::Event
                };
                let env = Envelope {
                    protocol_version: PROTOCOL_VERSION,
                    kind,
                    epoch,
                    request_id: if ev.op == "__heartbeat" {
                        ev.request_id.clone()
                    } else {
                        None
                    },
                    op: if ev.op == "__heartbeat" {
                        None
                    } else {
                        Some(ev.op)
                    },
                    timeout_ms: None,
                    error_code: None,
                    error_message: None,
                    transient: None,
                    capabilities: None,
                    body: if ev.body.is_null() { None } else { Some(ev.body) },
                };
                match write_frame_async(&mut writer, &env, &ev.payload).await {
                    Ok(()) => {}
                    Err(err) if err.is_size_limit() => {
                        eprintln!("[lobster-remote-net] dropping oversized frame: {err}");
                        if let Some(req_id) = ev.request_id {
                            let err_env = Envelope {
                                protocol_version: PROTOCOL_VERSION,
                                kind: MessageKind::Event,
                                epoch,
                                request_id: None,
                                op: Some("result".to_string()),
                                timeout_ms: None,
                                error_code: None,
                                error_message: None,
                                transient: None,
                                capabilities: None,
                                body: Some(json!({
                                    "type": "result",
                                    "id": req_id,
                                    "error": "REMOTE_NETWORK_RESPONSE_BUDGET",
                                    "transportMs": 0,
                                    "sentAtEpochMs": now_epoch_ms(),
                                })),
                            };
                            if write_frame_async(&mut writer, &err_env, &[]).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        // Periodic 1s alive heartbeat with current live RSS.
        let hb_tx = out_tx.clone();
        let hb_handle = tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(1));
            loop {
                ticker.tick().await;
                let ev = OutboundEvent::system(
                    "alive",
                    json!({ "type": "alive", "rss": current_rss_bytes() }),
                );
                if hb_tx.send(ev).await.is_err() {
                    break;
                }
            }
        });

        // Async IPC reader loop drives HTTP/WS dispatch concurrently with writes.
        loop {
            let Frame { envelope, payload } = match read_frame_async(&mut reader).await {
                Ok(f) => f,
                Err(_) => break,
            };
            if envelope.protocol_version != PROTOCOL_VERSION || envelope.epoch != epoch {
                continue;
            }
            if envelope.kind == MessageKind::Heartbeat {
                let _ = out_tx
                    .try_send(OutboundEvent {
                        op: "__heartbeat".to_string(),
                        request_id: envelope.request_id,
                        body: serde_json::Value::Null,
                        payload: Vec::new(),
                    });
                continue;
            }
            let op = envelope.op.as_deref().unwrap_or("");
            match (envelope.kind, op) {
                (MessageKind::Event | MessageKind::Request, "fetch") => {
                    if let Some(body) = envelope.body {
                        if let Ok(msg) = serde_json::from_value::<FetchMessage>(body) {
                            dispatcher.dispatch_fetch(msg, payload);
                        }
                    }
                }
                (MessageKind::Event | MessageKind::Cancel, "cancel")
                | (MessageKind::Cancel, _) => {
                    let id = envelope
                        .body
                        .as_ref()
                        .and_then(|v| v.get("id"))
                        .and_then(|v| v.as_str())
                        .or(envelope.request_id.as_deref());
                    if let Some(id) = id {
                        dispatcher.cancel_request(id);
                    }
                }
                (MessageKind::Event, "stream_pull") => {
                    if let Some(body) = envelope.body.as_ref() {
                        if let (Some(id), Some(seq)) = (
                            body.get("id").and_then(|v| v.as_str()),
                            body.get("seq").and_then(|v| v.as_u64()),
                        ) {
                            dispatcher.pull_stream(id, seq);
                        }
                    }
                }
                (MessageKind::Event, "socket") => {
                    if let Some(body) = envelope.body.as_ref() {
                        if let (Some(id), Some(url)) = (
                            body.get("id").and_then(|v| v.as_str()),
                            body.get("url").and_then(|v| v.as_str()),
                        ) {
                            ws.open(id.to_string(), url.to_string());
                        }
                    }
                }
                (MessageKind::Event, "socket_send") => {
                    if let Some(body) = envelope.body.as_ref() {
                        if let (Some(id), Some(data)) = (
                            body.get("id").and_then(|v| v.as_str()),
                            body.get("data").and_then(|v| v.as_str()),
                        ) {
                            ws.send(id, data.to_string());
                        }
                    }
                }
                (MessageKind::Event, "frame_ack") => {
                    if let Some(body) = envelope.body.as_ref() {
                        if let (Some(id), Some(seq)) = (
                            body.get("id").and_then(|v| v.as_str()),
                            body.get("seq").and_then(|v| v.as_u64()),
                        ) {
                            ws.ack(id, seq);
                        }
                    }
                }
                (MessageKind::Event, "socket_close") => {
                    if let Some(id) = envelope
                        .body
                        .as_ref()
                        .and_then(|v| v.get("id"))
                        .and_then(|v| v.as_str())
                    {
                        ws.close_for_id(id);
                    } else {
                        ws.close_current();
                    }
                }
                _ => {}
            }
        }

        hb_handle.abort();
        dispatcher.cancel_all();
        ws.close_current();
        drop(out_tx);
        drop(dispatcher);
        drop(ws);
        let _ = writer_handle.await;
    });
}
