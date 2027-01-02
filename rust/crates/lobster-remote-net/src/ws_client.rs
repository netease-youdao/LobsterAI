use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use futures_util::{SinkExt, StreamExt};
use rustls::ClientConfig;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::Connector;
use url::Url;

use crate::http_client::OutboundEvent;
use crate::net_config::{lock_unpoison, map_io_system_code, map_tls_error_message};
use crate::policy::{
    is_allowed_ws_url, is_bounded_json, is_valid_request_id_lower, is_valid_uuid,
    map_peer_close_reason, parse_retry_after_ms, LIMIT_WS_FRAMES_PENDING,
    LIMIT_WS_FRAMES_PER_SECOND, LIMIT_WS_FRAME_BYTES, LIMIT_WS_SEND_BYTES, LIMIT_WS_URL_BYTES,
};

enum WsCmd {
    Send(String),
    Ack(u64),
    Close,
}

pub struct WsManager {
    allow_insecure_loopback: bool,
    tls_config: Arc<ClientConfig>,
    out_tx: mpsc::Sender<OutboundEvent>,
    current: Mutex<Option<(String, mpsc::UnboundedSender<WsCmd>, JoinHandle<()>)>>,
}

impl WsManager {
    pub fn new(
        out_tx: mpsc::Sender<OutboundEvent>,
        allow_insecure_loopback: bool,
        tls_config: Arc<ClientConfig>,
    ) -> Self {
        Self {
            allow_insecure_loopback,
            tls_config,
            out_tx,
            current: Mutex::new(None),
        }
    }

    pub fn open(&self, id: String, raw_url: String) {
        if !is_valid_request_id_lower(&id) {
            return;
        }
        self.close_current();

        if raw_url.len() > LIMIT_WS_URL_BYTES {
            self.emit_closed_sync(
                &id,
                1002,
                false,
                Some(false),
                "SOCKET_INVALID_URL",
                None,
                None,
                None,
                None,
            );
            return;
        }
        let Ok(url) = Url::parse(&raw_url) else {
            self.emit_closed_sync(
                &id,
                1002,
                false,
                Some(false),
                "SOCKET_INVALID_URL",
                None,
                None,
                None,
                None,
            );
            return;
        };
        if !is_allowed_ws_url(&url, self.allow_insecure_loopback) {
            self.emit_closed_sync(
                &id,
                1002,
                false,
                Some(false),
                "SOCKET_INVALID_URL",
                None,
                None,
                None,
                None,
            );
            return;
        }

        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<WsCmd>();
        let out_tx = self.out_tx.clone();
        let sock_id = id.clone();
        let tls_config = Arc::clone(&self.tls_config);

        let handle = tokio::spawn(async move {
            let connector = Connector::Rustls(tls_config);
            let connect_res = tokio_tungstenite::connect_async_tls_with_config(
                raw_url,
                None,
                false,
                Some(connector),
            )
            .await;
            let (ws_stream, _) = match connect_res {
                Ok(pair) => pair,
                Err(err) => {
                    let mut http_status: Option<u16> = None;
                    let mut retry_after_ms: Option<u64> = None;
                    let mut req_id: Option<String> = None;
                    let mut sys_code: Option<&'static str> = None;
                    let reason = match err {
                        tokio_tungstenite::tungstenite::Error::Http(resp) => {
                            let status = resp.status().as_u16();
                            if status != 101 {
                                http_status = Some(status);
                                if status == 429 || status >= 500 {
                                    retry_after_ms = parse_retry_after_ms(
                                        resp.headers()
                                            .get("retry-after")
                                            .and_then(|v| v.to_str().ok()),
                                    );
                                }
                                if let Some(rid) = resp
                                    .headers()
                                    .get("x-remote-request-id")
                                    .and_then(|v| v.to_str().ok())
                                {
                                    if is_valid_uuid(rid) {
                                        req_id = Some(rid.to_string());
                                    }
                                }
                            }
                            "SOCKET_UPGRADE_REJECTED"
                        }
                        tokio_tungstenite::tungstenite::Error::Io(io_err) => {
                            sys_code = map_io_system_code(&io_err);
                            "SOCKET_TRANSPORT_ERROR"
                        }
                        tokio_tungstenite::tungstenite::Error::Tls(tls_err) => {
                            sys_code = map_tls_error_message(&tls_err.to_string());
                            "SOCKET_TRANSPORT_ERROR"
                        }
                        other => {
                            sys_code = map_tls_error_message(&other.to_string());
                            "SOCKET_TRANSPORT_ERROR"
                        }
                    };
                    emit_closed_event(
                        &out_tx,
                        &sock_id,
                        1006,
                        false,
                        Some(false),
                        reason,
                        http_status,
                        retry_after_ms,
                        req_id.as_deref(),
                        sys_code,
                    )
                    .await;
                    return;
                }
            };

            let _ = out_tx
                .send(OutboundEvent::with_id(
                    "socket_opened",
                    &sock_id,
                    json!({ "type": "socket_opened", "id": sock_id }),
                    Vec::new(),
                ))
                .await;

            let (mut write, mut read) = ws_stream.split();
            let pending_acks: Arc<Mutex<HashSet<u64>>> = Arc::new(Mutex::new(HashSet::new()));
            let mut frame_seq: u64 = 0;
            let mut window_start = Instant::now();
            let mut frames_in_window: usize = 0;

            loop {
                tokio::select! {
                    cmd = cmd_rx.recv() => {
                        match cmd {
                            Some(WsCmd::Ack(seq)) => {
                                lock_unpoison(&pending_acks).remove(&seq);
                            }
                            Some(WsCmd::Send(data)) => {
                                if data.len() > LIMIT_WS_SEND_BYTES {
                                    let _ = write.close().await;
                                    emit_closed_event(&out_tx, &sock_id, 1013, true, Some(false), "SOCKET_RATE_LIMITED", None, None, None, None).await;
                                    return;
                                }
                                if write.send(WsMessage::Text(data.into())).await.is_err() {
                                    emit_closed_event(&out_tx, &sock_id, 1006, true, Some(false), "SOCKET_SEND_FAILED", None, None, None, None).await;
                                    return;
                                }
                            }
                            Some(WsCmd::Close) | None => {
                                let _ = write.close().await;
                                emit_closed_event(&out_tx, &sock_id, 1000, true, Some(true), "SOCKET_CLOSED", None, None, None, None).await;
                                return;
                            }
                        }
                    }
                    inbound = read.next() => {
                        match inbound {
                            Some(Ok(WsMessage::Text(text))) => {
                                let raw = text.as_str();
                                if raw.len() > LIMIT_WS_FRAME_BYTES {
                                    let _ = write.close().await;
                                    emit_closed_event(&out_tx, &sock_id, 1009, true, Some(false), "SOCKET_PAYLOAD_TOO_LARGE", None, None, None, None).await;
                                    return;
                                }
                                if window_start.elapsed().as_millis() >= 1000 {
                                    window_start = Instant::now();
                                    frames_in_window = 0;
                                }
                                frames_in_window += 1;
                                let pending_len = lock_unpoison(&pending_acks).len();
                                if frames_in_window > LIMIT_WS_FRAMES_PER_SECOND || pending_len >= LIMIT_WS_FRAMES_PENDING {
                                    let _ = write.close().await;
                                    emit_closed_event(&out_tx, &sock_id, 1013, true, Some(false), "SOCKET_RATE_LIMITED", None, None, None, None).await;
                                    return;
                                }
                                let parsed = match serde_json::from_str::<Value>(raw) {
                                    Ok(v) => v,
                                    Err(_) => {
                                        let _ = write.close().await;
                                        emit_closed_event(&out_tx, &sock_id, 1002, true, Some(false), "SOCKET_PROTOCOL_ERROR", None, None, None, None).await;
                                        return;
                                    }
                                };
                                let valid_obj = is_bounded_json(&parsed)
                                    && parsed.as_object().is_some_and(|o| o.get("type").is_some_and(|t| t.is_string()));
                                if !valid_obj {
                                    let _ = write.close().await;
                                    emit_closed_event(&out_tx, &sock_id, 1002, true, Some(false), "SOCKET_PROTOCOL_ERROR", None, None, None, None).await;
                                    return;
                                }
                                frame_seq += 1;
                                lock_unpoison(&pending_acks).insert(frame_seq);
                                let _ = out_tx.send(OutboundEvent::with_id(
                                    "frame",
                                    &sock_id,
                                    json!({
                                        "type": "frame",
                                        "id": sock_id,
                                        "seq": frame_seq,
                                        "frame": parsed,
                                    }),
                                    Vec::new(),
                                )).await;
                            }
                            Some(Ok(WsMessage::Binary(_))) => {
                                let _ = write.close().await;
                                emit_closed_event(&out_tx, &sock_id, 1009, true, Some(false), "SOCKET_PAYLOAD_TOO_LARGE", None, None, None, None).await;
                                return;
                            }
                            Some(Ok(WsMessage::Ping(payload))) => {
                                let _ = write.send(WsMessage::Pong(payload)).await;
                            }
                            Some(Ok(WsMessage::Pong(_))) => {}
                            Some(Ok(WsMessage::Close(frame))) => {
                                let (code, reason_str) = frame
                                    .map(|f| (u16::from(f.code), f.reason.to_string()))
                                    .unwrap_or((1000, String::new()));
                                let mapped = map_peer_close_reason(code, &reason_str);
                                emit_closed_event(&out_tx, &sock_id, code, true, Some(true), mapped, None, None, None, None).await;
                                return;
                            }
                            Some(Ok(WsMessage::Frame(_))) => {}
                            Some(Err(err)) => {
                                let sys_code = match err {
                                    tokio_tungstenite::tungstenite::Error::Io(io_err) => map_io_system_code(&io_err),
                                    tokio_tungstenite::tungstenite::Error::Tls(tls_err) => map_tls_error_message(&tls_err.to_string()),
                                    _ => None,
                                };
                                emit_closed_event(&out_tx, &sock_id, 1006, true, Some(false), "SOCKET_TRANSPORT_ERROR", None, None, None, sys_code).await;
                                return;
                            }
                            None => {
                                emit_closed_event(&out_tx, &sock_id, 1006, true, Some(false), "SOCKET_CLOSED", None, None, None, None).await;
                                return;
                            }
                        }
                    }
                }
            }
        });

        *lock_unpoison(&self.current) = Some((id, cmd_tx, handle));
    }

    pub fn send(&self, id: &str, data: String) {
        let guard = lock_unpoison(&self.current);
        if let Some((curr_id, tx, _)) = guard.as_ref() {
            if curr_id == id {
                let _ = tx.send(WsCmd::Send(data));
            }
        }
    }

    pub fn ack(&self, id: &str, seq: u64) {
        let guard = lock_unpoison(&self.current);
        if let Some((curr_id, tx, _)) = guard.as_ref() {
            if curr_id == id {
                let _ = tx.send(WsCmd::Ack(seq));
            }
        }
    }

    pub fn close_for_id(&self, id: &str) {
        let mut guard = lock_unpoison(&self.current);
        if let Some((curr_id, _, _)) = guard.as_ref() {
            if curr_id == id {
                if let Some((_, tx, _)) = guard.take() {
                    let _ = tx.send(WsCmd::Close);
                }
            }
        }
    }

    pub fn close_current(&self) {
        let mut guard = lock_unpoison(&self.current);
        if let Some((_, tx, _)) = guard.take() {
            let _ = tx.send(WsCmd::Close);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_closed_sync(
        &self,
        id: &str,
        code: u16,
        opened: bool,
        was_clean: Option<bool>,
        reason: &str,
        http_status: Option<u16>,
        retry_after_ms: Option<u64>,
        request_id: Option<&str>,
        system_code: Option<&str>,
    ) {
        let ev = build_closed_event(
            id,
            code,
            opened,
            was_clean,
            reason,
            http_status,
            retry_after_ms,
            request_id,
            system_code,
        );
        let tx = self.out_tx.clone();
        if tx.try_send(ev).is_err() {
            let ev2 = build_closed_event(
                id,
                code,
                opened,
                was_clean,
                reason,
                http_status,
                retry_after_ms,
                request_id,
                system_code,
            );
            tokio::spawn(async move {
                let _ = tx.send(ev2).await;
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn build_closed_event(
    id: &str,
    code: u16,
    opened: bool,
    was_clean: Option<bool>,
    reason: &str,
    http_status: Option<u16>,
    retry_after_ms: Option<u64>,
    request_id: Option<&str>,
    system_code: Option<&str>,
) -> OutboundEvent {
    let mut diag = serde_json::Map::new();
    diag.insert("opened".into(), json!(opened));
    if let Some(clean) = was_clean {
        diag.insert("wasClean".into(), json!(clean));
    }
    diag.insert("reason".into(), json!(reason));
    if let Some(status) = http_status {
        diag.insert("httpStatus".into(), json!(status));
    }
    if let Some(retry) = retry_after_ms {
        diag.insert("retryAfterMs".into(), json!(retry));
    }
    if let Some(rid) = request_id {
        diag.insert("requestId".into(), json!(rid));
    }
    if let Some(sys) = system_code {
        diag.insert("systemCode".into(), json!(sys));
    }
    OutboundEvent::with_id(
        "socket_closed",
        id,
        json!({
            "type": "socket_closed",
            "id": id,
            "code": code,
            "diagnostic": Value::Object(diag),
        }),
        Vec::new(),
    )
}

#[allow(clippy::too_many_arguments)]
async fn emit_closed_event(
    out_tx: &mpsc::Sender<OutboundEvent>,
    id: &str,
    code: u16,
    opened: bool,
    was_clean: Option<bool>,
    reason: &str,
    http_status: Option<u16>,
    retry_after_ms: Option<u64>,
    request_id: Option<&str>,
    system_code: Option<&str>,
) {
    let _ = out_tx
        .send(build_closed_event(
            id,
            code,
            opened,
            was_clean,
            reason,
            http_status,
            retry_after_ms,
            request_id,
            system_code,
        ))
        .await;
}
