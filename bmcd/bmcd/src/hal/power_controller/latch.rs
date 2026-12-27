// SPDX-License-Identifier: Apache-2.0
//! Turing Pi 2 v2.5+ latch readback, adapted from excavador-turing/bmcd
//! PRs #58 and #61. See also the firmware's tp2/power patches 0002 and 0003.

use anyhow::{ensure, Context};
use nix::libc;
use std::{fs, os::fd::AsRawFd, path::Path};

const LATCH: &str = "/sys/bus/platform/devices/gpio-latch";
const COOKIE: u32 = 0x3269_5054; // "TPi2"

/// ATX off (bit 0 clear) is the SPL cold-start state. When ATX is on,
/// node 1..4 have active-low enables at bits 8..5, even on boards where
/// the slot regulator wiring changed. Keep a warm all-off state distinct.
fn decode(shadow: u32) -> Option<u8> {
    if shadow & 1 == 0 {
        return None;
    }
    Some((0..4).fold(0, |mask, i| {
        mask | (u8::from(shadow & (1 << (8 - i)) == 0) << i)
    }))
}

pub(super) fn read() -> anyhow::Result<Option<u8>> {
    read_from(Path::new(LATCH), read_sram).context("reading node power latch")
}

fn read_from(
    dir: &Path,
    fallback: impl FnOnce() -> anyhow::Result<(bool, u32)>,
) -> anyhow::Result<Option<u8>> {
    let words = match fs::read_to_string(dir.join("shadow_valid")) {
        // Kernels built before tp2/power/0003 expose no latch attributes.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => fallback()?,
        result => {
            let valid = result.context("reading shadow_valid")?;
            ensure!(valid.trim() == "1", "invalid SPL latch cookie");
            let text = fs::read_to_string(dir.join("shadow")).context("reading shadow")?;
            let hex = text.trim();
            let hex = hex
                .strip_prefix("0x")
                .or_else(|| hex.strip_prefix("0X"))
                .unwrap_or(hex);
            (
                true,
                u32::from_str_radix(hex, 16).context("invalid latch shadow")?,
            )
        }
    };
    // Never use an untrusted snapshot to request all outputs low.
    ensure!(words.0, "invalid SPL latch cookie");
    Ok(decode(words.1))
}

/// Older trial kernels keep these same two words in T113 SRAM A2.
fn read_sram() -> anyhow::Result<(bool, u32)> {
    const BASE: libc::off_t = 0x0709_0000;
    const LEN: usize = 4096;
    let file = fs::File::open("/dev/mem").context("opening /dev/mem read-only")?;
    // SAFETY: map one aligned page read-only. Both volatile u32 loads are
    // aligned and inside it. No reference survives the matching munmap.
    unsafe {
        let map = libc::mmap(
            std::ptr::null_mut(),
            LEN,
            libc::PROT_READ,
            libc::MAP_SHARED,
            file.as_raw_fd(),
            BASE,
        );
        if map == libc::MAP_FAILED {
            return Err(std::io::Error::last_os_error()).context("mapping latch SRAM");
        }
        let word = |offset| std::ptr::read_volatile(map.cast::<u8>().add(offset).cast::<u32>());
        let words = (word(0x108) == COOKIE, word(0x10c));
        libc::munmap(map, LEN);
        Ok(words)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atx_and_active_low_enables() {
        assert_eq!(decode(0), None);
        assert_eq!(decode(0x1fe), None);
        assert_eq!(decode(0x1f), Some(15));
        assert_eq!(decode(0x11f), Some(14));
        assert_eq!(decode(0x09f), Some(13));
        assert_eq!(decode(0x05f), Some(11));
        assert_eq!(decode(0x03f), Some(7));
        assert_eq!(decode(0xffff_ffff), Some(0));
    }

    #[test]
    fn old_kernel_requires_readable_sram_and_valid_cookie() {
        let dir = tempfile::tempdir().unwrap();
        let read = |valid| read_from(dir.path(), || Ok((valid, 0x9f)));
        assert_eq!(read(true).unwrap(), Some(13));
        assert!(read(false).is_err());
        assert!(read_from(dir.path(), || anyhow::bail!("no SRAM")).is_err());
    }

    #[test]
    fn driver_snapshot_takes_precedence_and_must_be_complete() {
        let dir = tempfile::tempdir().unwrap();
        let valid = dir.path().join("shadow_valid");
        let shadow = dir.path().join("shadow");
        let read = || read_from(dir.path(), || panic!("unexpected /dev/mem access"));
        fs::write(&valid, "1\n").unwrap();
        assert!(read().is_err());
        fs::write(&shadow, "invalid").unwrap();
        assert!(read().is_err());
        fs::write(&shadow, "0x0000001f\n").unwrap();
        assert_eq!(read().unwrap(), Some(15));
        for value in ["0", "unknown"] {
            fs::write(&valid, value).unwrap();
            assert!(read().is_err());
        }
    }
}
