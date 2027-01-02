use std::io::ErrorKind;
use std::sync::{Arc, Mutex, MutexGuard};

use rustls::{ClientConfig, RootCertStore};
use rustls_pki_types::{pem::PemObject, CertificateDer};

/// Recover lock guard even if another panic poisoned the mutex (workspace uses panic=abort,
/// but this guarantees zero runtime `.unwrap()` panics on lock acquisition).
pub fn lock_unpoison<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// Build a single shared `rustls::ClientConfig` populated with OS native root certificates
/// plus optional controlled CA PEM content delivered by the supervisor process.
/// Both `reqwest` (HTTPS) and `tokio-tungstenite` (WSS) consume this exact config.
pub fn build_shared_tls_config(extra_ca_pem: Option<&str>) -> Result<Arc<ClientConfig>, String> {
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    let _ = provider.clone().install_default();
    let provider = Arc::new(provider);

    let mut roots = RootCertStore::empty();
    let native = rustls_native_certs::load_native_certs();
    for cert in native.certs {
        let _ = roots.add(cert);
    }

    if let Some(pem) = extra_ca_pem {
        let trimmed = pem.trim();
        if !trimmed.is_empty() {
            let mut added = 0usize;
            for item in CertificateDer::pem_slice_iter(trimmed.as_bytes()) {
                let cert = item.map_err(|err| format!("invalid extra CA PEM certificate: {err}"))?;
                roots
                    .add(cert)
                    .map_err(|err| format!("failed to add extra CA certificate: {err}"))?;
                added += 1;
            }
            if added == 0 {
                return Err("extra CA PEM contained no valid certificates".to_string());
            }
        }
    }

    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|err| format!("failed to configure TLS protocol versions: {err}"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

pub fn map_io_system_code(err: &std::io::Error) -> Option<&'static str> {
    match err.kind() {
        ErrorKind::ConnectionRefused => Some("ECONNREFUSED"),
        ErrorKind::ConnectionReset => Some("ECONNRESET"),
        ErrorKind::TimedOut => Some("ETIMEDOUT"),
        ErrorKind::BrokenPipe => Some("EPIPE"),
        ErrorKind::ConnectionAborted => Some("ECONNABORTED"),
        _ => map_tls_error_message(&err.to_string()),
    }
}

pub fn map_tls_error_message(msg: &str) -> Option<&'static str> {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("expired") {
        return Some("CERT_HAS_EXPIRED");
    }
    if lower.contains("self-signed") || lower.contains("self signed") {
        return Some("SELF_SIGNED_CERT_IN_CHAIN");
    }
    if lower.contains("unknownissuer")
        || lower.contains("unknown issuer")
        || lower.contains("invalid peer certificate")
    {
        return Some("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    }
    if lower.contains("notvalidforname")
        || lower.contains("not valid for name")
        || lower.contains("altname")
    {
        return Some("ERR_TLS_CERT_ALTNAME_INVALID");
    }
    if lower.contains("handshake") && lower.contains("timeout") {
        return Some("ERR_TLS_HANDSHAKE_TIMEOUT");
    }
    if lower.contains("wrong version number") {
        return Some("ERR_SSL_WRONG_VERSION_NUMBER");
    }
    if lower.contains("dns") || lower.contains("failed to lookup address") {
        return Some("ENOTFOUND");
    }
    None
}
