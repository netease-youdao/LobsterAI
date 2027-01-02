use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method};
use rustls::ClientConfig;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc, Notify};
use tokio::task::JoinHandle;
use url::Url;

use crate::net_config::lock_unpoison;
use crate::policy::{
    is_binary_download, is_bounded_json, is_canonical_base64, is_request_allowed,
    is_valid_request_id_lower, now_epoch_ms, request_lane, upload_limit_bytes, Lane,
    LIMIT_BINARY_BYTES, LIMIT_BINARY_CHUNK_BYTES, LIMIT_BINARY_TIMEOUT_MS, LIMIT_BODY_BYTES,
    LIMIT_HEADER_BYTES, LIMIT_REQUESTS, LIMIT_STANDARD_TIMEOUT_MS,
};

#[derive(Debug)]
pub struct OutboundEvent {
    pub op: String,
    pub request_id: Option<String>,
    pub body: Value,
    pub payload: Vec<u8>,
}

impl OutboundEvent {
    pub fn with_id(op: &str, id: impl Into<String>, body: Value, payload: Vec<u8>) -> Self {
        Self {
            op: op.to_string(),
            request_id: Some(id.into()),
            body,
            payload,
        }
    }

    pub fn system(op: &str, body: Value) -> Self {
        Self {
            op: op.to_string(),
            request_id: None,
            body,
            payload: Vec::new(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchMessage {
    pub id: String,
    pub url: String,
    #[serde(default = "default_get")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub body_encoding: Option<String>,
    #[serde(default)]
    pub body_kind: Option<String>,
}

fn default_get() -> String {
    "GET".to_string()
}

pub struct StreamCredit {
    pub next_seq: Mutex<u64>,
    pub has_credit: Mutex<bool>,
    pub notify: Notify,
}

impl StreamCredit {
    pub fn new() -> Self {
        Self {
            next_seq: Mutex::new(0),
            has_credit: Mutex::new(false),
            notify: Notify::new(),
        }
    }

    pub fn grant(&self, seq: u64) {
        let expected = *lock_unpoison(&self.next_seq);
        let mut credit = lock_unpoison(&self.has_credit);
        if seq == expected && !*credit {
            *credit = true;
            self.notify.notify_one();
        }
    }
}

pub struct ActiveRequest {
    pub lane: Lane,
    pub cancel_tx: Option<tokio::sync::oneshot::Sender<()>>,
    pub stream: Option<Arc<StreamCredit>>,
    pub handle: Option<JoinHandle<()>>,
}

pub struct HttpDispatcher {
    client: Client,
    allow_insecure_loopback: bool,
    active: Arc<Mutex<HashMap<String, ActiveRequest>>>,
    out_tx: mpsc::Sender<OutboundEvent>,
}

impl HttpDispatcher {
    pub fn new(
        out_tx: mpsc::Sender<OutboundEvent>,
        allow_insecure_loopback: bool,
        tls_config: Arc<ClientConfig>,
    ) -> Result<Self, String> {
        // Explicit `.no_proxy()` matches Node's `remoteNetworkWorker` (`undici`) direct-connect
        // behavior so stale shell proxy env vars never break remote connectivity.
        let client = Client::builder()
            .no_proxy()
            .use_preconfigured_tls((*tls_config).clone())
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(6)
            .build()
            .map_err(|err| format!("failed to build reqwest client: {err}"))?;
        Ok(Self {
            client,
            allow_insecure_loopback,
            active: Arc::new(Mutex::new(HashMap::new())),
            out_tx,
        })
    }

    pub fn dispatch_fetch(&self, msg: FetchMessage, binary_payload: Vec<u8>) {
        let id = msg.id.clone();
        if !is_valid_request_id_lower(&id) {
            return;
        }
        let parsed_url = match Url::parse(&msg.url) {
            Ok(u) => u,
            Err(_) => {
                self.emit_error_sync(&id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0);
                return;
            }
        };
        let lane = request_lane(&parsed_url, &msg.method, self.allow_insecure_loopback);
        let stream_credit = if is_binary_download(&parsed_url, &msg.method, self.allow_insecure_loopback) {
            Some(Arc::new(StreamCredit::new()))
        } else {
            None
        };

        let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
        {
            let mut guard = lock_unpoison(&self.active);
            if guard.contains_key(&id) {
                return;
            }
            let lane_count = guard.values().filter(|r| r.lane == lane).count();
            if guard.len() >= LIMIT_REQUESTS || lane_count >= lane.capacity() {
                drop(guard);
                self.emit_error_sync(&id, "REMOTE_NETWORK_BUSY", 0.0);
                return;
            }
            guard.insert(
                id.clone(),
                ActiveRequest {
                    lane,
                    cancel_tx: Some(cancel_tx),
                    stream: stream_credit.clone(),
                    handle: None,
                },
            );
        }

        let client = self.client.clone();
        let active = Arc::clone(&self.active);
        let out_tx = self.out_tx.clone();
        let allow_insecure = self.allow_insecure_loopback;

        let lookup_id = id.clone();
        let handle = tokio::spawn(async move {
            run_fetch_task(
                client,
                msg,
                parsed_url,
                binary_payload,
                allow_insecure,
                stream_credit,
                cancel_rx,
                out_tx,
            )
            .await;
            lock_unpoison(&active).remove(&id);
        });

        if let Some(entry) = lock_unpoison(&self.active).get_mut(&lookup_id) {
            entry.handle = Some(handle);
        }
    }

    pub fn cancel_request(&self, id: &str) {
        let mut guard = lock_unpoison(&self.active);
        if let Some(entry) = guard.get_mut(id) {
            if let Some(tx) = entry.cancel_tx.take() {
                let _ = tx.send(());
            }
            if let Some(stream) = &entry.stream {
                stream.notify.notify_waiters();
            }
        }
    }

    pub fn pull_stream(&self, id: &str, seq: u64) {
        let guard = lock_unpoison(&self.active);
        if let Some(entry) = guard.get(id) {
            if let Some(stream) = &entry.stream {
                stream.grant(seq);
            }
        }
    }

    pub fn cancel_all(&self) {
        let mut guard = lock_unpoison(&self.active);
        for (_, entry) in guard.iter_mut() {
            if let Some(tx) = entry.cancel_tx.take() {
                let _ = tx.send(());
            }
            if let Some(stream) = &entry.stream {
                stream.notify.notify_waiters();
            }
            if let Some(handle) = entry.handle.take() {
                handle.abort();
            }
        }
        guard.clear();
    }

    fn emit_error_sync(&self, id: &str, error_code: &str, transport_ms: f64) {
        let ev = OutboundEvent::with_id(
            "result",
            id,
            json!({
                "type": "result",
                "id": id,
                "error": error_code,
                "transportMs": transport_ms,
                "sentAtEpochMs": now_epoch_ms(),
            }),
            Vec::new(),
        );
        let tx = self.out_tx.clone();
        if tx.try_send(ev).is_err() {
            // Bounded channel transiently full; fall back to async send on runtime.
            let fallback = OutboundEvent::with_id(
                "result",
                id,
                json!({
                    "type": "result",
                    "id": id,
                    "error": error_code,
                    "transportMs": transport_ms,
                    "sentAtEpochMs": now_epoch_ms(),
                }),
                Vec::new(),
            );
            tokio::spawn(async move {
                let _ = tx.send(fallback).await;
            });
        }
    }
}

async fn emit_result(
    out_tx: &mpsc::Sender<OutboundEvent>,
    id: &str,
    body: Value,
    payload: Vec<u8>,
) {
    let _ = out_tx
        .send(OutboundEvent::with_id("result", id, body, payload))
        .await;
}

async fn emit_error(
    out_tx: &mpsc::Sender<OutboundEvent>,
    id: &str,
    error: &str,
    transport_ms: f64,
) {
    emit_result(
        out_tx,
        id,
        json!({
            "type": "result",
            "id": id,
            "error": error,
            "transportMs": transport_ms,
            "sentAtEpochMs": now_epoch_ms(),
        }),
        Vec::new(),
    )
    .await;
}

#[allow(clippy::too_many_arguments)]
async fn run_fetch_task(
    client: Client,
    msg: FetchMessage,
    url: Url,
    binary_payload: Vec<u8>,
    allow_insecure: bool,
    stream_credit: Option<Arc<StreamCredit>>,
    mut cancel_rx: tokio::sync::oneshot::Receiver<()>,
    out_tx: mpsc::Sender<OutboundEvent>,
) {
    let id = msg.id.clone();
    let binary_dl = is_binary_download(&url, &msg.method, allow_insecure);
    let upload_cap = upload_limit_bytes(&url, &msg.method, allow_insecure);
    let timeout_ms = if binary_dl || upload_cap > 0 {
        LIMIT_BINARY_TIMEOUT_MS
    } else {
        LIMIT_STANDARD_TIMEOUT_MS
    };

    // Validate request route and header budget before issuing HTTP traffic.
    let headers_json_len = serde_json::to_vec(&msg.headers)
        .map(|v| v.len())
        .unwrap_or(usize::MAX);
    if !is_request_allowed(&url, &msg.method, allow_insecure)
        || headers_json_len > LIMIT_HEADER_BYTES
    {
        emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
        return;
    }

    let req_body: Option<Vec<u8>> = match msg.body_kind.as_deref() {
        Some("utf8") => {
            if binary_payload.len() > LIMIT_BODY_BYTES {
                emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_BUDGET", 0.0).await;
                return;
            }
            Some(binary_payload)
        }
        Some("binary") => {
            if upload_cap == 0 {
                emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
                return;
            }
            if binary_payload.len() > upload_cap {
                emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_BUDGET", 0.0).await;
                return;
            }
            Some(binary_payload)
        }
        Some("none") => None,
        _ => {
            if !binary_payload.is_empty() {
                if upload_cap == 0 {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
                    return;
                }
                if binary_payload.len() > upload_cap {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_BUDGET", 0.0).await;
                    return;
                }
                Some(binary_payload)
            } else if let Some(enc) = msg.body_encoding.as_deref() {
                if enc != "base64" || upload_cap == 0 {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
                    return;
                }
                let Some(raw) = msg.body.as_deref() else {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
                    return;
                };
                if raw.len() > 4 * upload_cap.div_ceil(3) {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_BUDGET", 0.0).await;
                    return;
                }
                if !is_canonical_base64(raw) {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
                    return;
                }
                match base64::engine::general_purpose::STANDARD.decode(raw) {
                    Ok(decoded) if decoded.len() <= upload_cap => Some(decoded),
                    Ok(_) => {
                        emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_BUDGET", 0.0).await;
                        return;
                    }
                    Err(_) => {
                        emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
                        return;
                    }
                }
            } else if let Some(text) = msg.body {
                if text.len() > LIMIT_BODY_BYTES {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_BUDGET", 0.0).await;
                    return;
                }
                Some(text.into_bytes())
            } else {
                None
            }
        }
    };

    let Ok(method) = Method::from_bytes(msg.method.as_bytes()) else {
        emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
        return;
    };

    let mut header_map = HeaderMap::new();
    for (k, v) in &msg.headers {
        let Ok(name) = HeaderName::from_bytes(k.as_bytes()) else {
            emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
            return;
        };
        let Ok(val) = HeaderValue::from_str(v) else {
            emit_error(&out_tx, &id, "REMOTE_NETWORK_REQUEST_INVALID", 0.0).await;
            return;
        };
        header_map.insert(name, val);
    }

    let _ = out_tx
        .send(OutboundEvent::with_id(
            "fetch_started",
            &id,
            json!({ "type": "fetch_started", "id": id }),
            Vec::new(),
        ))
        .await;

    let started = Instant::now();
    let mut req = client.request(method, url).headers(header_map);
    if let Some(body_bytes) = req_body {
        req = req.body(body_bytes);
    }

    let response = tokio::select! {
        _ = &mut cancel_rx => {
            emit_error(&out_tx, &id, "REMOTE_NETWORK_CANCELLED", started.elapsed().as_secs_f64() * 1000.0).await;
            return;
        }
        res = tokio::time::timeout(Duration::from_millis(timeout_ms), req.send()) => {
            match res {
                Ok(Ok(resp)) => resp,
                Ok(Err(_)) => {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_FAILED", started.elapsed().as_secs_f64() * 1000.0).await;
                    return;
                }
                Err(_) => {
                    emit_error(&out_tx, &id, "REMOTE_NETWORK_CANCELLED", started.elapsed().as_secs_f64() * 1000.0).await;
                    return;
                }
            }
        }
    };

    let status = response.status().as_u16();
    let mut resp_headers: HashMap<String, String> = HashMap::new();
    for (k, v) in response.headers() {
        if let Ok(s) = v.to_str() {
            resp_headers.insert(k.as_str().to_ascii_lowercase(), s.to_string());
        }
    }
    let resp_hdr_len = serde_json::to_vec(&resp_headers)
        .map(|v| v.len())
        .unwrap_or(usize::MAX);
    if resp_hdr_len > LIMIT_HEADER_BYTES {
        emit_error(
            &out_tx,
            &id,
            "REMOTE_NETWORK_RESPONSE_BUDGET",
            started.elapsed().as_secs_f64() * 1000.0,
        )
        .await;
        return;
    }

    // Raw binary streaming download with credit-based backpressure (zero Base64).
    if binary_dl && status == 200 {
        if let Some(cl) = resp_headers.get("content-length") {
            let valid_len = cl.bytes().all(|b| b.is_ascii_digit())
                && cl.parse::<usize>().is_ok_and(|n| n <= LIMIT_BINARY_BYTES);
            if !valid_len {
                emit_error(
                    &out_tx,
                    &id,
                    "REMOTE_NETWORK_RESPONSE_BUDGET",
                    started.elapsed().as_secs_f64() * 1000.0,
                )
                .await;
                return;
            }
        }
        let credit = stream_credit.unwrap_or_else(|| Arc::new(StreamCredit::new()));
        let _ = out_tx
            .send(OutboundEvent::with_id(
                "stream_start",
                &id,
                json!({
                    "type": "stream_start",
                    "id": id,
                    "status": status,
                    "headers": resp_headers,
                }),
                Vec::new(),
            ))
            .await;

        let mut stream = response.bytes_stream();
        let mut total_bytes: usize = 0;
        let mut buf: Vec<u8> = Vec::new();
        let mut offset: usize = 0;
        let deadline = started + Duration::from_millis(timeout_ms);

        loop {
            loop {
                let granted = {
                    let mut g = lock_unpoison(&credit.has_credit);
                    if *g {
                        *g = false;
                        true
                    } else {
                        false
                    }
                };
                if granted {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    emit_error(
                        &out_tx,
                        &id,
                        "REMOTE_NETWORK_CANCELLED",
                        started.elapsed().as_secs_f64() * 1000.0,
                    )
                    .await;
                    return;
                }
                tokio::select! {
                    _ = &mut cancel_rx => {
                        emit_error(&out_tx, &id, "REMOTE_NETWORK_CANCELLED", started.elapsed().as_secs_f64() * 1000.0).await;
                        return;
                    }
                    _ = tokio::time::timeout(remaining, credit.notify.notified()) => {}
                }
            }

            while offset >= buf.len() {
                let remaining = deadline.saturating_duration_since(Instant::now());
                let next_item = tokio::select! {
                    _ = &mut cancel_rx => {
                        emit_error(&out_tx, &id, "REMOTE_NETWORK_CANCELLED", started.elapsed().as_secs_f64() * 1000.0).await;
                        return;
                    }
                    item = tokio::time::timeout(remaining, stream.next()) => item,
                };
                match next_item {
                    Ok(Some(Ok(chunk))) => {
                        buf = chunk.to_vec();
                        offset = 0;
                    }
                    Ok(None) => {
                        let _ = out_tx
                            .send(OutboundEvent::with_id(
                                "stream_end",
                                &id,
                                json!({
                                    "type": "stream_end",
                                    "id": id,
                                    "bytes": total_bytes,
                                    "transportMs": started.elapsed().as_secs_f64() * 1000.0,
                                    "sentAtEpochMs": now_epoch_ms(),
                                }),
                                Vec::new(),
                            ))
                            .await;
                        return;
                    }
                    Ok(Some(Err(_))) => {
                        emit_error(
                            &out_tx,
                            &id,
                            "REMOTE_NETWORK_FAILED",
                            started.elapsed().as_secs_f64() * 1000.0,
                        )
                        .await;
                        return;
                    }
                    Err(_) => {
                        emit_error(
                            &out_tx,
                            &id,
                            "REMOTE_NETWORK_CANCELLED",
                            started.elapsed().as_secs_f64() * 1000.0,
                        )
                        .await;
                        return;
                    }
                }
            }

            let take = LIMIT_BINARY_CHUNK_BYTES.min(buf.len() - offset);
            total_bytes = total_bytes.saturating_add(take);
            if total_bytes > LIMIT_BINARY_BYTES {
                emit_error(
                    &out_tx,
                    &id,
                    "REMOTE_NETWORK_RESPONSE_BUDGET",
                    started.elapsed().as_secs_f64() * 1000.0,
                )
                .await;
                return;
            }
            let chunk_bytes = buf[offset..offset + take].to_vec();
            offset += take;
            let seq = {
                let mut seq_guard = lock_unpoison(&credit.next_seq);
                let current = *seq_guard;
                *seq_guard = current + 1;
                current
            };
            let _ = out_tx
                .send(OutboundEvent::with_id(
                    "stream_chunk",
                    &id,
                    json!({
                        "type": "stream_chunk",
                        "id": id,
                        "seq": seq,
                        "binaryFrame": true,
                    }),
                    chunk_bytes,
                ))
                .await;
        }
    }

    // Standard bounded body read (<= 2 MiB) + JSON syntax/depth/node validation.
    // Body bytes travel in the binary IPC payload slot (<= 16 MiB) so Envelope Header
    // stays tiny (< 16 KiB) and never hits the 1 MiB header limit or duplicates JSON.
    let mut body_bytes = Vec::new();
    let mut stream = response.bytes_stream();
    let deadline = started + Duration::from_millis(timeout_ms);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let next = tokio::select! {
            _ = &mut cancel_rx => {
                emit_error(&out_tx, &id, "REMOTE_NETWORK_CANCELLED", started.elapsed().as_secs_f64() * 1000.0).await;
                return;
            }
            item = tokio::time::timeout(remaining, stream.next()) => item,
        };
        match next {
            Ok(Some(Ok(chunk))) => {
                if body_bytes.len().saturating_add(chunk.len()) > LIMIT_BODY_BYTES {
                    emit_error(
                        &out_tx,
                        &id,
                        "REMOTE_NETWORK_RESPONSE_BUDGET",
                        started.elapsed().as_secs_f64() * 1000.0,
                    )
                    .await;
                    return;
                }
                body_bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Ok(Some(Err(_))) => {
                emit_error(
                    &out_tx,
                    &id,
                    "REMOTE_NETWORK_FAILED",
                    started.elapsed().as_secs_f64() * 1000.0,
                )
                .await;
                return;
            }
            Err(_) => {
                emit_error(
                    &out_tx,
                    &id,
                    "REMOTE_NETWORK_CANCELLED",
                    started.elapsed().as_secs_f64() * 1000.0,
                )
                .await;
                return;
            }
        }
    }

    let body_text = String::from_utf8_lossy(&body_bytes);
    let json_valid = match serde_json::from_str::<Value>(&body_text) {
        Ok(v) => {
            if !is_bounded_json(&v) {
                emit_error(
                    &out_tx,
                    &id,
                    "REMOTE_NETWORK_RESPONSE_BUDGET",
                    started.elapsed().as_secs_f64() * 1000.0,
                )
                .await;
                return;
            }
            true
        }
        Err(_) => false,
    };

    emit_result(
        &out_tx,
        &id,
        json!({
            "type": "result",
            "id": id,
            "status": status,
            "headers": resp_headers,
            "bodyFrame": true,
            "jsonValid": json_valid,
            "transportMs": started.elapsed().as_secs_f64() * 1000.0,
            "sentAtEpochMs": now_epoch_ms(),
        }),
        body_bytes,
    )
    .await;
}
