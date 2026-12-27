// Copyright 2023 Turing Machines
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

use std::path::Path;

use serde::Serialize;

/// Aggregate ticks. Guest time is already included in user/nice.
fn cpu_ticks(stat: &str) -> Option<(u64, u64)> {
    let mut fields = stat.lines().next()?.split_ascii_whitespace();
    if fields.next()? != "cpu" {
        return None;
    }
    let mut total = 0u64;
    let mut idle = 0u64;
    for index in 0..8 {
        let value = fields.next()?.parse::<u64>().ok()?;
        total = total.checked_add(value)?;
        if matches!(index, 3 | 4) {
            idle += value;
        }
    }
    Some((total, idle))
}

fn memory_kib(meminfo: &str) -> Option<(u64, u64)> {
    let read = |key| {
        let mut words = meminfo
            .lines()
            .find_map(|line| line.strip_prefix(key))?
            .split_whitespace();
        let value = words.next()?.parse::<u64>().ok()?;
        (words.next()? == "kB").then_some(value)
    };
    let total = read("MemTotal:")?;
    let available = read("MemAvailable:")?;
    (total > 0 && available <= total).then_some((total, total.saturating_sub(available)))
}

pub async fn resources() -> serde_json::Value {
    let (stat, mem) = tokio::join!(
        tokio::fs::read_to_string("/proc/stat"),
        tokio::fs::read_to_string("/proc/meminfo")
    );
    let cpu = stat.ok().and_then(|s| cpu_ticks(&s));
    let ram = mem.ok().and_then(|s| memory_kib(&s));
    serde_json::json!({
        "cpu_total_ticks": cpu.map(|v| v.0),
        "cpu_idle_ticks": cpu.map(|v| v.1),
        "ram_total_kib": ram.map(|v| v.0),
        "ram_used_kib": ram.map(|v| v.1),
    })
}

/// U-Boot passes its own version to Linux, independent of the installed rootfs.
pub fn uboot_release(property: &str) -> Option<&str> {
    let value = property.trim_end_matches('\0').trim();
    let release = value
        .strip_prefix("U-Boot ")
        .unwrap_or(value)
        .split_ascii_whitespace()
        .next()?;
    release
        .starts_with(|c: char| c.is_ascii_digit())
        .then_some(release)
}

/// Read the T113-S3 CPU zone by type. Linux assigns zone numbers at probe time.
pub async fn cpu_temperature_millicelsius(thermal: &Path) -> Option<i32> {
    let mut entries = tokio::fs::read_dir(thermal).await.ok()?;
    while let Some(entry) = entries.next_entry().await.ok()? {
        if !entry
            .file_name()
            .as_encoded_bytes()
            .starts_with(b"thermal_zone")
        {
            continue;
        }
        let zone = entry.path();
        let Ok(kind) = tokio::fs::read_to_string(zone.join("type")).await else {
            continue;
        };
        if kind.trim() == "cpu-thermal" {
            let raw = tokio::fs::read_to_string(zone.join("temp")).await.ok()?;
            // Reject invalid thermal sentinels, but keep genuine zero and subzero readings.
            let value = raw.trim().parse::<i32>().ok()?;
            return (-40_000..=150_000).contains(&value).then_some(value);
        }
    }
    None
}

pub fn get_ipv4_address() -> Option<String> {
    for interface in if_addrs::get_if_addrs().ok()? {
        // NOTE: for compatibility reasons, only IPv4 of br0 is returned. Ideally, both IPv4 and
        // IPv6 addresses of all non-loopback interfaces should be returned.
        if interface.is_loopback() || interface.name != "br0" {
            continue;
        }

        let std::net::IpAddr::V4(ip) = interface.ip() else {
            continue;
        };
        return Some(format!("{}", ip));
    }
    None
}

#[derive(Debug, Serialize)]
pub struct NetInfo {
    device: String,
    ip: String,
    mac: String,
}

pub async fn get_net_interfaces() -> Vec<NetInfo> {
    let mut result = Vec::new();
    let Some(interfaces) = if_addrs::get_if_addrs().ok() else {
        return result;
    };

    for interface in interfaces
        .iter()
        .filter(|i| !i.is_loopback() || i.is_link_local())
    {
        result.push(NetInfo {
            device: interface.name.clone(),
            ip: interface.ip().to_string(),
            mac: get_mac_address(&interface.name).await,
        });
    }

    result
}

pub async fn get_mac_address(interface: &str) -> String {
    tokio::fs::read_to_string(format!("/sys/class/net/{}/address", interface))
        .await
        .unwrap_or("Unknown".to_owned())
        .trim_end_matches(['\0', '\n'])
        .to_string()
}

pub fn get_fs_stat(device: &str) -> anyhow::Result<(u64, u64)> {
    let stat = nix::sys::statvfs::statvfs(device)?;
    let total = stat.blocks() as u64 * stat.fragment_size() as u64;
    let free = stat.blocks_free() as u64 * stat.fragment_size() as u64;

    Ok((total, free))
}

#[derive(Debug, Serialize)]
pub struct StorageInfo {
    name: String,
    total_bytes: u64,
    bytes_free: u64,
}

pub fn get_storage_info() -> Vec<StorageInfo> {
    let mut info = vec![];

    if let Ok((total, free)) = get_fs_stat("/") {
        info.push(StorageInfo {
            name: "BMC".to_string(),
            total_bytes: total,
            bytes_free: free,
        });
    }

    if Path::new("/dev/mmcblk0").exists() {
        if let Ok((total, free)) = get_fs_stat("/mnt/sdcard") {
            info.push(StorageInfo {
                name: "SD card".to_string(),
                total_bytes: total,
                bytes_free: free,
            });
        }
    }
    info
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregate_ticks_exclude_guest_and_count_iowait_as_idle() {
        assert_eq!(
            cpu_ticks("cpu  10 2 5 60 10 2 3 8 4 1\ncpu0 123"),
            Some((100, 70))
        );
        assert_eq!(cpu_ticks("cpu 1 2"), None);
        assert_eq!(cpu_ticks("cpu0 1 2 3 4 5 6 7 8"), None);
    }

    #[test]
    fn memory_counts_reclaimable_cache_as_available() {
        assert_eq!(
            memory_kib("MemTotal: 128 kB\nMemFree: 1 kB\nMemAvailable: 32 kB"),
            Some((128, 96))
        );
        assert_eq!(memory_kib("MemTotal: 1 kB\nMemAvailable: 2 kB"), None);
        assert_eq!(memory_kib("MemTotal: 1 kB"), None);
    }

    #[test]
    fn bootloader_version_strips_build_date_and_device_tree_terminator() {
        assert_eq!(
            uboot_release("U-Boot 2026.10 (Dec 26 2026)\0"),
            Some("2026.10")
        );
        assert_eq!(uboot_release("2026.10\0"), Some("2026.10"));
        assert_eq!(uboot_release("\0"), None);
        assert_eq!(uboot_release("unknown"), None);
    }
}
