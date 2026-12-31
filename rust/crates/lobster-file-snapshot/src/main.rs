use std::collections::HashMap;
use std::env;
use std::process;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

use lobster_file_snapshot::{
    capture, seal_html_bundle, supported_capabilities, verify, write_input, CaptureArgs,
    HtmlBundleArgs, InputArgs, SnapshotError, VerifyArgs, SIDECAR_ROLE,
};
use lobster_ipc::{
    connect_ipc, read_frame, write_frame, Envelope, Frame, HelloAckPayload, HelloPayload,
    IpcWriter, MessageKind, PROTOCOL_VERSION,
};
use serde_json::Value;

const ENV_IPC_SOCKET: &str = "LOBSTERAI_RUST_IPC_SOCKET";
const ENV_IPC_SECRET: &str = "LOBSTERAI_RUST_IPC_SECRET";
const ENV_IPC_EPOCH: &str = "LOBSTERAI_RUST_IPC_EPOCH";
const READ_WORKERS: usize = 2;

struct QueuedTask {
    request_id: String,
    op: String,
    epoch: u64,
    body: Option<Value>,
    payload: Vec<u8>,
    cancel: Arc<AtomicBool>,
}

fn dispatch_op(
    op: &str,
    body: Option<Value>,
    payload: &[u8],
    cancel: &AtomicBool,
) -> Result<Value, SnapshotError> {
    match op {
        "capture" => {
            let args: CaptureArgs = parse_body(body)?;
            let snap = capture(&args, cancel)?;
            serde_json::to_value(snap).map_err(|_| SnapshotError::domain("FILE_SOURCE_CHANGED"))
        }
        "verify" => {
            let args: VerifyArgs = parse_body(body)?;
            let digest = verify(&args, cancel)?;
            Ok(Value::String(digest))
        }
        "input" => {
            let args: InputArgs = parse_body(body)?;
            let target = write_input(&args, payload, cancel)?;
            Ok(Value::String(target))
        }
        "htmlBundle" => {
            let args: HtmlBundleArgs = parse_body(body)?;
            let snap = seal_html_bundle(&args, cancel)?;
            serde_json::to_value(snap).map_err(|_| SnapshotError::domain("FILE_SOURCE_CHANGED"))
        }
        _ => Err(SnapshotError::domain("FILE_TRANSFER_BUSY")),
    }
}

fn parse_body<T: serde::de::DeserializeOwned>(body: Option<Value>) -> Result<T, SnapshotError> {
    let val = body.ok_or_else(|| SnapshotError::domain("FILE_SOURCE_CHANGED"))?;
    serde_json::from_value(val).map_err(|_| SnapshotError::domain("FILE_SOURCE_CHANGED"))
}

fn send_response(writer: &Arc<Mutex<IpcWriter>>, response: &Envelope) -> bool {
    let mut guard = match writer.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    match write_frame(&mut *guard, response, &[]) {
        Ok(()) => true,
        Err(err) if err.is_size_limit() => {
            eprintln!("[lobster-file-snapshot] oversized response frame: {err}");
            let fallback = Envelope {
                protocol_version: PROTOCOL_VERSION,
                kind: MessageKind::Response,
                epoch: response.epoch,
                request_id: response.request_id.clone(),
                op: response.op.clone(),
                timeout_ms: None,
                error_code: Some("FILE_TOO_LARGE".to_string()),
                error_message: Some("FILE_TOO_LARGE".to_string()),
                transient: Some(false),
                capabilities: None,
                body: None,
            };
            write_frame(&mut *guard, &fallback, &[]).is_ok()
        }
        Err(_) => false,
    }
}

fn execute_task(
    task: QueuedTask,
    writer: &Arc<Mutex<IpcWriter>>,
    active_cancels: &Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
) -> bool {
    let outcome = dispatch_op(&task.op, task.body, &task.payload, &task.cancel);
    {
        let mut map = match active_cancels.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        map.remove(&task.request_id);
    }
    let response = match outcome {
        Ok(val) => Envelope {
            protocol_version: PROTOCOL_VERSION,
            kind: MessageKind::Response,
            epoch: task.epoch,
            request_id: Some(task.request_id),
            op: Some(task.op),
            timeout_ms: None,
            error_code: None,
            error_message: None,
            transient: None,
            capabilities: None,
            body: Some(val),
        },
        Err(err) => Envelope {
            protocol_version: PROTOCOL_VERSION,
            kind: MessageKind::Response,
            epoch: task.epoch,
            request_id: Some(task.request_id),
            op: Some(task.op),
            timeout_ms: None,
            error_code: Some(err.code.clone()),
            error_message: Some(err.code),
            transient: Some(err.transient),
            capabilities: None,
            body: None,
        },
    };
    send_response(writer, &response)
}

fn main() {
    let socket = match env::var(ENV_IPC_SOCKET) {
        Ok(val) if !val.trim().is_empty() => val,
        _ => {
            eprintln!("[lobster-file-snapshot] missing {ENV_IPC_SOCKET}");
            process::exit(2);
        }
    };
    let secret = match env::var(ENV_IPC_SECRET) {
        Ok(val) if !val.is_empty() => val,
        _ => {
            eprintln!("[lobster-file-snapshot] missing {ENV_IPC_SECRET}");
            process::exit(2);
        }
    };
    let epoch: u64 = env::var(ENV_IPC_EPOCH)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);

    // Clear the ephemeral secret from process environment immediately after reading.
    env::remove_var(ENV_IPC_SECRET);

    let (mut reader, writer_stream) = match connect_ipc(&socket) {
        Ok(pair) => pair,
        Err(err) => {
            eprintln!("[lobster-file-snapshot] failed to connect IPC: {err}");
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

    {
        let mut guard = match writer.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Err(err) = write_frame(&mut *guard, &hello, &[]) {
            eprintln!("[lobster-file-snapshot] hello write failed: {err}");
            process::exit(4);
        }
    }

    let ack_frame = match read_frame(&mut reader) {
        Ok(frame) => frame,
        Err(err) => {
            eprintln!("[lobster-file-snapshot] hello ack read failed: {err}");
            process::exit(5);
        }
    };
    if ack_frame.envelope.kind != MessageKind::HelloAck
        || ack_frame.envelope.protocol_version != PROTOCOL_VERSION
        || ack_frame.envelope.epoch != epoch
    {
        eprintln!("[lobster-file-snapshot] invalid hello ack envelope");
        process::exit(5);
    }
    let ack_ok = ack_frame
        .envelope
        .body
        .and_then(|v| serde_json::from_value::<HelloAckPayload>(v).ok())
        .is_some_and(|ack| ack.accepted);
    if !ack_ok {
        eprintln!("[lobster-file-snapshot] handshake rejected");
        process::exit(5);
    }

    let active_cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>> =
        Arc::new(Mutex::new(HashMap::new()));

    // 1 serialized writer lane (`capture`, `input`, `htmlBundle`) guarantees strict
    // directory quota atomicity (`admit`), while 2 concurrent reader lanes (`verify`)
    // prevent large captures from head-of-line blocking read-only hash verification.
    let (write_tx, write_rx) = mpsc::sync_channel::<QueuedTask>(16);
    let (read_tx, read_rx) = mpsc::sync_channel::<QueuedTask>(16);
    let shared_read_rx = Arc::new(Mutex::new(read_rx));

    let write_handle = {
        let w_writer = Arc::clone(&writer);
        let w_cancels = Arc::clone(&active_cancels);
        thread::spawn(move || {
            while let Ok(task) = write_rx.recv() {
                if !execute_task(task, &w_writer, &w_cancels) {
                    break;
                }
            }
        })
    };

    let mut read_handles = Vec::with_capacity(READ_WORKERS);
    for _ in 0..READ_WORKERS {
        let r_rx = Arc::clone(&shared_read_rx);
        let r_writer = Arc::clone(&writer);
        let r_cancels = Arc::clone(&active_cancels);
        read_handles.push(thread::spawn(move || loop {
            let task = {
                let guard = match r_rx.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.recv()
            };
            match task {
                Ok(t) => {
                    if !execute_task(t, &r_writer, &r_cancels) {
                        break;
                    }
                }
                Err(_) => break,
            }
        }));
    }

    // Reader loop owns cancellation and heartbeats without waiting on file I/O.
    loop {
        let Frame { envelope, payload } = match read_frame(&mut reader) {
            Ok(frame) => frame,
            Err(_) => break,
        };
        if envelope.protocol_version != PROTOCOL_VERSION || envelope.epoch != epoch {
            continue;
        }
        match envelope.kind {
            MessageKind::Heartbeat => {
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
                if !send_response(&writer, &pong) {
                    break;
                }
            }
            MessageKind::Cancel => {
                if let Some(req_id) = envelope.request_id {
                    let map = match active_cancels.lock() {
                        Ok(g) => g,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    if let Some(flag) = map.get(&req_id) {
                        flag.store(true, Ordering::Relaxed);
                    }
                }
            }
            MessageKind::Request => {
                let Some(request_id) = envelope.request_id else {
                    continue;
                };
                let Some(op) = envelope.op else {
                    continue;
                };
                let cancel = Arc::new(AtomicBool::new(false));
                {
                    let mut map = match active_cancels.lock() {
                        Ok(g) => g,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    map.insert(request_id.clone(), Arc::clone(&cancel));
                }
                let is_read_only = op == "verify";
                let task = QueuedTask {
                    request_id: request_id.clone(),
                    op: op.clone(),
                    epoch,
                    body: envelope.body,
                    payload,
                    cancel,
                };
                let enqueue_res = if is_read_only {
                    read_tx.try_send(task)
                } else {
                    write_tx.try_send(task)
                };
                if let Err(err) = enqueue_res {
                    {
                        let mut map = match active_cancels.lock() {
                            Ok(g) => g,
                            Err(poisoned) => poisoned.into_inner(),
                        };
                        map.remove(&request_id);
                    }
                    match err {
                        mpsc::TrySendError::Full(_) => {
                            let busy = Envelope {
                                protocol_version: PROTOCOL_VERSION,
                                kind: MessageKind::Response,
                                epoch,
                                request_id: Some(request_id),
                                op: Some(op),
                                timeout_ms: None,
                                error_code: Some("FILE_TRANSFER_BUSY".to_string()),
                                error_message: Some("FILE_TRANSFER_BUSY".to_string()),
                                transient: Some(true),
                                capabilities: None,
                                body: None,
                            };
                            if !send_response(&writer, &busy) {
                                break;
                            }
                        }
                        mpsc::TrySendError::Disconnected(_) => break,
                    }
                }
            }
            _ => {}
        }
    }

    // IPC closed: cooperatively cancel all in-flight work and exit without leaking orphans.
    {
        let map = match active_cancels.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        for flag in map.values() {
            flag.store(true, Ordering::Relaxed);
        }
    }
    drop(write_tx);
    drop(read_tx);
    let _ = write_handle.join();
    for handle in read_handles {
        let _ = handle.join();
    }
}
