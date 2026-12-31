use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use crc32fast::Hasher as Crc32;
use sha2::{Digest, Sha256};

use crate::fs_ops::{
    admit, check_cancel, file_identity_for_path, fsync_file, hash_file, hex_lower,
    open_exclusive_0600, resolve_output_path, FileSnapshot, HtmlBundleArgs, SnapshotError,
};

// Fixed DOS timestamp matching `new Date(2000, 0, 1)` with `forceDosTimestamp: true` in yazl:
// Date = ((2000 - 1980) << 9) | (1 << 5) | 1 = 0x2821; Time = 0x0000.
const FIXED_DOS_TIME: u16 = 0x0000;
const FIXED_DOS_DATE: u16 = 0x2821;
const VERSION_MADE_BY_UNIX_63: u16 = 0x033f;
const VERSION_NEEDED_20: u16 = 20;
const FLAG_UTF8: u16 = 0x0800;
const METHOD_STORE: u16 = 0;
// External file attributes for Unix mode 0o100600 shifted into upper 16 bits.
const EXTERNAL_ATTR_0100600: u32 = 0o100600u32 << 16;

struct CentralDirEntry {
    name: Vec<u8>,
    crc32: u32,
    size: u32,
    local_header_offset: u32,
}

/// Build an uncompressed deterministic ZIP archive byte-for-byte compatible with yazl.
pub fn build_deterministic_zip(
    entries: &[(&str, &[u8])],
    maximum_bytes: u64,
    cancel: &AtomicBool,
) -> Result<Option<Vec<u8>>, SnapshotError> {
    if entries.len() > u16::MAX as usize {
        return Ok(None);
    }

    let mut out = Vec::new();
    let mut central_dir = Vec::with_capacity(entries.len());

    for &(name, data) in entries {
        check_cancel(cancel)?;
        let name_bytes = name.as_bytes();
        if name_bytes.len() > u16::MAX as usize || data.len() > u32::MAX as usize {
            return Ok(None);
        }
        let local_offset = out.len();
        if local_offset > u32::MAX as usize {
            return Ok(None);
        }

        let projected = (out.len() as u64)
            .saturating_add(30)
            .saturating_add(name_bytes.len() as u64)
            .saturating_add(data.len() as u64);
        if projected > maximum_bytes {
            return Ok(None);
        }

        let mut crc_hasher = Crc32::new();
        crc_hasher.update(data);
        let crc = crc_hasher.finalize();
        let size = data.len() as u32;

        // Local file header (30 bytes + name)
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&VERSION_NEEDED_20.to_le_bytes());
        out.extend_from_slice(&FLAG_UTF8.to_le_bytes());
        out.extend_from_slice(&METHOD_STORE.to_le_bytes());
        out.extend_from_slice(&FIXED_DOS_TIME.to_le_bytes());
        out.extend_from_slice(&FIXED_DOS_DATE.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        central_dir.push(CentralDirEntry {
            name: name_bytes.to_vec(),
            crc32: crc,
            size,
            local_header_offset: local_offset as u32,
        });
    }

    let cd_offset = out.len();
    if cd_offset > u32::MAX as usize {
        return Ok(None);
    }

    for entry in &central_dir {
        check_cancel(cancel)?;
        let projected = (out.len() as u64)
            .saturating_add(46)
            .saturating_add(entry.name.len() as u64);
        if projected > maximum_bytes {
            return Ok(None);
        }
        // Central directory header (46 bytes + name)
        out.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        out.extend_from_slice(&VERSION_MADE_BY_UNIX_63.to_le_bytes());
        out.extend_from_slice(&VERSION_NEEDED_20.to_le_bytes());
        out.extend_from_slice(&FLAG_UTF8.to_le_bytes());
        out.extend_from_slice(&METHOD_STORE.to_le_bytes());
        out.extend_from_slice(&FIXED_DOS_TIME.to_le_bytes());
        out.extend_from_slice(&FIXED_DOS_DATE.to_le_bytes());
        out.extend_from_slice(&entry.crc32.to_le_bytes());
        out.extend_from_slice(&entry.size.to_le_bytes());
        out.extend_from_slice(&entry.size.to_le_bytes());
        out.extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(&0u16.to_le_bytes()); // comment len
        out.extend_from_slice(&0u16.to_le_bytes()); // disk start
        out.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        out.extend_from_slice(&EXTERNAL_ATTR_0100600.to_le_bytes());
        out.extend_from_slice(&entry.local_header_offset.to_le_bytes());
        out.extend_from_slice(&entry.name);
    }

    let cd_size = out.len() - cd_offset;
    if cd_size > u32::MAX as usize || (out.len() as u64).saturating_add(22) > maximum_bytes {
        return Ok(None);
    }

    // End of central directory record (22 bytes)
    let count = central_dir.len() as u16;
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // disk number
    out.extend_from_slice(&0u16.to_le_bytes()); // start disk
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&(cd_size as u32).to_le_bytes());
    out.extend_from_slice(&(cd_offset as u32).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len

    Ok(Some(out))
}

pub fn seal_html_bundle(
    args: &HtmlBundleArgs,
    cancel: &AtomicBool,
) -> Result<Option<FileSnapshot>, SnapshotError> {
    check_cancel(cancel)?;
    let directory = Path::new(&args.directory);
    let mut loaded: Vec<(String, Vec<u8>)> = Vec::with_capacity(args.files.len());
    for member in &args.files {
        check_cancel(cancel)?;
        let snap_path = Path::new(&member.snapshot.path);
        if snap_path.parent() != Some(directory) {
            return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
        }
        let actual = hash_file(
            snap_path,
            cancel,
            member.snapshot.cache_identity.as_deref(),
            false,
        )?;
        if member.snapshot.sha256.as_deref() != Some(actual.as_str()) {
            return Err(SnapshotError::domain("FILE_SOURCE_CHANGED"));
        }
        let content = fs::read(snap_path)?;
        loaded.push((member.name.clone(), content));
    }

    let refs: Vec<(&str, &[u8])> = loaded
        .iter()
        .map(|(name, data)| (name.as_str(), data.as_slice()))
        .collect();
    let Some(zip_bytes) = build_deterministic_zip(&refs, args.maximum_bytes, cancel)? else {
        return Ok(None);
    };

    let mut digest = Sha256::new();
    digest.update(&zip_bytes);
    let sha256 = hex_lower(&digest.finalize());
    let size = zip_bytes.len() as u64;

    admit(directory, size, cancel)?;
    let target = resolve_output_path(directory, args.target.as_deref())?;
    let write_res = (|| -> Result<(), SnapshotError> {
        let mut fd = open_exclusive_0600(&target)?;
        for chunk in zip_bytes.chunks(64 * 1024) {
            check_cancel(cancel)?;
            fd.write_all(chunk)?;
        }
        fsync_file(&fd)?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&target);
        return Err(err);
    }
    check_cancel(cancel)?;
    let stamp = file_identity_for_path(&target, true)?;
    Ok(Some(FileSnapshot {
        validated_utf8: None,
        path: target.to_string_lossy().into_owned(),
        size_bytes: size.to_string(),
        sha256,
        identity: stamp.clone(),
        cache_identity: stamp,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_yazl_golden_bytes_for_hello_index_html() {
        let cancel = AtomicBool::new(false);
        let zip = build_deterministic_zip(&[("index.html", b"hello")], 1024, &cancel)
            .expect("zip result")
            .expect("fits budget");
        let expected_hex = concat!(
            "504b03041400000800000000212886a6103605000000050000000a000000696e6465782e68746d6c68656c6c6f",
            "504b01023f031400000800000000212886a6103605000000050000000a0000000000000000000000808100000000696e6465782e68746d6c",
            "504b05060000000001000100380000002d0000000000"
        );
        assert_eq!(hex_lower(&zip), expected_hex);
    }

    #[test]
    fn returns_none_when_exceeding_maximum_bytes() {
        let cancel = AtomicBool::new(false);
        let zip = build_deterministic_zip(&[("index.html", b"hello")], 50, &cancel)
            .expect("zip result");
        assert!(zip.is_none());
    }
}
