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
//! Routes for legacy API present in versions <= 2.0.0 of the firmware.
use crate::api::into_legacy_response::LegacyResponse;
use crate::api::into_legacy_response::{LegacyResult, Null};
use crate::app::bmc_application::{BmcApplication, UsbConfig};
use crate::app::bmc_application::{NodeInfo, NodeInfos};
use crate::app::bmc_info::{
    cpu_temperature_millicelsius, get_fs_stat, get_ipv4_address, get_mac_address,
    get_net_interfaces, get_storage_info, resources, uboot_release,
};
use crate::app::transfer_action::InitializeTransfer;
use crate::app::transfer_action::UpgradeCommand;
use crate::authentication::authentication_service::require_admin;
use crate::hal::{NodeId, UsbMode, UsbRoute};
use crate::serial_service::serial::SerialConnections;
use crate::serial_service::{legacy_serial_get_handler, legacy_serial_set_handler};
use crate::streaming_data_service::data_transfer::{DataTransfer, UploadFrame, UploadSender};
use crate::streaming_data_service::StreamingDataService;
use crate::utils::transfer_source::{validate_download_url, validate_local_transfer_path};
use actix_files::file_extension_to_mime;
use actix_multipart::Multipart;
use actix_web::guard::{fn_guard, GuardContext};
use actix_web::http::{header, StatusCode};
use actix_web::{get, post, web, HttpRequest, HttpResponse, Responder};
use anyhow::Context;
use async_compression::tokio::bufread::GzipEncoder;
use async_compression::Level;
use board_info::{self, BoardInfoAttribute};
use bytes::Bytes;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::ffi::c_ulong;
use std::io::{self, Write};
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::str::FromStr;
use std::time::Duration;
use tokio::io::AsyncBufReadExt;
use tokio_stream::wrappers::ReceiverStream;
use tokio_stream::StreamExt;
use tokio_util::io::{ReaderStream, StreamReader};

use super::{get_node_param, users};
use crate::authentication::authentication_service::ApiPrincipal;
use actix_web::HttpMessage;

fn denied(error: actix_web::Error) -> LegacyResponse {
    (error.as_response_error().status_code(), error.to_string()).into()
}

fn permit_legacy(request: &HttpRequest, ty: &str, is_set: bool) -> LegacyResult<()> {
    match (ty, is_set) {
        // Check individual targets in the handlers, after parsing the UART or power mask.
        ("reset" | "reboot", true) => users::require(request, |r| r.node_power),
        ("usb" | "usb_node1" | "flash", _)
        | ("usb_boot" | "clear_usb_boot" | "node_to_msd", true) => {
            users::require(request, |r| r.node_firmware)
        }
        ("network", true) => users::require(request, |r| r.network),
        ("firmware", _) | ("reload" | "cooling" | "sdcard", true) => require_admin(request, true),
        _ => Ok(()),
    }
    .map_err(denied)
}

// Only administrators may operate on another user's transfer or a BMC update.
fn transfer_actor(request: &HttpRequest) -> LegacyResult<Option<String>> {
    if require_admin(request, true).is_ok() {
        return Ok(None);
    }
    users::require(request, |r| r.node_firmware).map_err(denied)?;
    match request.extensions().get::<ApiPrincipal>() {
        Some(ApiPrincipal::User(name)) => Ok(Some(name.clone())),
        _ => Err((StatusCode::FORBIDDEN, "Sign in required").into()),
    }
}

type Query = web::Query<std::collections::HashMap<String, String>>;

// Limit the 16-slot worker queue to 4 MiB of payload. Actix may combine
// many network reads into a single multipart item of arbitrary length.
const UPLOAD_BLOCK: usize = 256 * 1024;

#[derive(Debug, Deserialize)]
struct TransferQuery {
    #[serde(rename = "type")]
    ty: Option<String>,
    file: Option<String>,
    local: Option<String>,
    sha256: Option<String>,
    length: Option<String>,
    skip_crc: Option<String>,
    node: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UsbSetQuery {
    node: String,
    mode: String,
}

#[derive(Debug, Deserialize)]
struct PowerSetQuery {
    node1: Option<String>,
    node2: Option<String>,
    node3: Option<String>,
    node4: Option<String>,
}

/// version 1:
///
/// * get requests with type&opt queries
///
/// version 1.1:
///
/// * enabled HTTPS
/// * chunked upload of flash images
const API_VERSION: &str = "1.1";

pub fn config(cfg: &mut web::ServiceConfig) {
    cfg.service(
        web::resource("")
            .route(
                web::get()
                    .guard(fn_guard(flash_status_guard))
                    .to(handle_flash_status),
            )
            .route(
                web::get()
                    .guard(fn_guard(flash_guard))
                    .to(handle_transfer_request),
            )
            .route(
                web::post()
                    .guard(fn_guard(set_node_info_guard))
                    .to(set_node_aux_info),
            )
            .route(web::get().to(api_entry)),
    )
    .service(super::firmware::confirm_trial)
    .service(handle_file_upload)
    .service(cancel_file_upload)
    .service(backup_handler);
}

fn flash_status_guard(context: &GuardContext<'_>) -> bool {
    let Some(query) = context.head().uri.query() else {
        return false;
    };
    query.contains("opt=get") && (query.contains("type=flash") || query.contains("type=firmware"))
}

fn flash_guard(context: &GuardContext<'_>) -> bool {
    let Some(query) = context.head().uri.query() else {
        return false;
    };
    query.contains("opt=set") && (query.contains("type=flash") || query.contains("type=firmware"))
}

fn parse_query_map<T: serde::de::DeserializeOwned>(query: &Query) -> LegacyResult<T> {
    serde_json::from_value(serde_json::to_value(&**query)?)
        .map_err(|e| LegacyResponse::bad_request(e.to_string()))
}

fn set_node_info_guard(context: &GuardContext<'_>) -> bool {
    let Some(query) = context.head().uri.query() else {
        return false;
    };
    query.contains("opt=set") && query.contains("type=node_info")
}

#[get("/backup")]
async fn backup_handler(request: HttpRequest) -> actix_web::Result<HttpResponse> {
    require_admin(&request, true)?;
    let (tx, rx) = tokio::sync::mpsc::channel::<io::Result<Bytes>>(8);

    tokio::task::spawn_blocking(move || {
        struct ChannelWriter {
            tx: tokio::sync::mpsc::Sender<io::Result<Bytes>>,
        }

        impl Write for ChannelWriter {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.tx
                    .blocking_send(Ok(Bytes::copy_from_slice(buf)))
                    .map_err(|e| io::Error::new(io::ErrorKind::BrokenPipe, e))?;
                Ok(buf.len())
            }

            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        let writer = ChannelWriter { tx: tx.clone() };
        let mut builder = tar::Builder::new(writer);
        builder.mode(tar::HeaderMode::Deterministic);
        builder.follow_symlinks(false);
        if let Err(e) = builder
            .append_dir_all(".", "/mnt/overlay/upper/")
            .and_then(|_| builder.finish())
        {
            let _ = tx.blocking_send(Err(e));
        }
    });

    let now = chrono::Local::now();
    let content_disposition = format!(
        r#"attachment; filename="tp2-backup-{}.tar.gz""#,
        now.format("%d-%m-%Y")
    );
    let reader = StreamReader::new(ReceiverStream::new(rx));
    let encoder = GzipEncoder::with_quality(reader, Level::Best);
    Ok(HttpResponse::Ok()
        .insert_header(header::ContentType(file_extension_to_mime("gz")))
        .insert_header((header::CONTENT_DISPOSITION, content_disposition))
        .streaming(ReaderStream::new(encoder)))
}

async fn api_entry(
    request: HttpRequest,
    bmc: web::Data<BmcApplication>,
    serial: web::Data<SerialConnections>,
    query: Query,
) -> impl Responder {
    let is_set = match query.get("opt").map(String::as_str) {
        Some("set") => true,
        Some("get") => false,
        _ => return LegacyResponse::bad_request("Missing `opt` parameter"),
    };

    let Some(ty) = query.get("type") else {
        return LegacyResponse::bad_request("Missing `type` parameter");
    };

    if let Err(error) = permit_legacy(&request, ty, is_set) {
        return error;
    }
    let bmc = bmc.as_ref();
    match (ty.as_ref(), is_set) {
        ("usb_boot", true) => usb_boot(bmc, query).await.into(),
        ("clear_usb_boot", true) => clear_usb_boot(bmc).into(),
        ("network", true) => reset_network(bmc).await.into(),
        ("nodeinfo", true) => set_node_info().into(),
        ("nodeinfo" | "node_info", false) => {
            get_node_info(&request, bmc, ty == "nodeinfo").await.into()
        }
        ("node_to_msd", true) => set_node_to_msd(bmc, query).await.into(),
        ("other", false) => get_system_information().await.into(),
        ("power", true) => set_node_power(&request, bmc, query).await,
        ("power", false) => get_node_power(&request, bmc).await.into(),
        ("reboot", true) => reboot(bmc, query).await.into(),
        ("reload", true) => reload_self().into(),
        ("reset", true) => reset_node(bmc, query).await.into(),
        ("sdcard", true) => format_sdcard().into(),
        ("sdcard", false) => get_sdcard_info(),
        ("uart", false) => legacy_serial_get_handler(&request, serial, query)
            .await
            .into(),
        ("uart", true) => legacy_serial_set_handler(&request, serial, query)
            .await
            .into(),
        ("usb", true) => set_usb_mode(bmc, query).await.into(),
        ("usb", false) => get_usb_mode(bmc).await.into(),
        ("usb_node1", true) => set_node1_usb_mode(bmc, query).await.into(),
        ("usb_node1", false) => get_node1_usb_mode(bmc).await.into(),
        ("info", false) => get_info().await.into(),
        ("resources", false) => resources().await.into(),
        ("temperature", false) => get_temperature(Path::new("/sys/class/thermal"))
            .await
            .into(),
        ("cooling", false) => get_cooling_info().await.into(),
        ("cooling", true) => set_cooling_info(bmc, query).await.into(),
        ("about", false) => get_about().await.into(),
        _ => (
            StatusCode::BAD_REQUEST,
            format!("Invalid `type` parameter {}", ty),
        )
            .into(),
    }
}

#[allow(clippy::unused_unit)]
fn reload_self() -> impl Into<LegacyResponse> {
    tokio::task::spawn_blocking(move || {
        match Command::new("/etc/init.d/S94bmcd").arg("restart").status() {
            Ok(status) if status.success() => {}
            Ok(status) => tracing::error!("bmcd restart returned {status}"),
            Err(e) => tracing::error!("bmcd restart failed: {e}"),
        }
    });

    ()
}

struct OsReleaseFields {
    version: Option<String>,
    buildroot: Option<String>,
}

/// `version` is os-release `VERSION` (firmware). `buildroot` is `PRETTY_NAME`
/// with surrounding quotes removed. Missing keys stay unset.
fn os_release_fields(os_release: &HashMap<String, String>) -> OsReleaseFields {
    OsReleaseFields {
        version: os_release.get("VERSION").cloned(),
        buildroot: os_release
            .get("PRETTY_NAME")
            .map(|value| value.trim_matches('"').to_string()),
    }
}

fn boot_mode(cmdline: &str, volume: Option<&str>) -> &'static str {
    let has = |arg| cmdline.split_ascii_whitespace().any(|word| word == arg);
    if has("safemode") {
        return "safe";
    }
    // A trial can be promoted without rebooting. The live volume name then
    // supersedes the initial kernel arguments, which still say tp2trial.
    match volume {
        Some("rootfs_new") => "trial",
        Some("rootfs") => "production",
        Some(_) => "unknown",
        None if has("tp2trial") || has("ubi.block=0,rootfs_new") => "trial",
        None if has("normalboot") && has("ubi.block=0,rootfs") => "production",
        None => "unknown",
    }
}

fn about_body(
    fields: &OsReleaseFields,
    hostname: &str,
    board_model: &str,
    board_revision: &str,
    bmcd_version: &str,
    build_time: &str,
    boot_mode: &str,
) -> serde_json::Value {
    json!(
        {
            "board_model": board_model,
            "board_revision": board_revision,
            "hostname": hostname,
            "api": API_VERSION,
            "boot_mode": boot_mode,
            "version": fields.version.clone().unwrap_or_else(|| "unknown".to_string()),
            "bmcd_version": bmcd_version,
            "buildtime": build_time,
            "buildroot": fields.buildroot.clone().unwrap_or_else(|| "unknown".to_string()),
        }
    )
}

async fn get_about() -> impl Into<LegacyResponse> {
    let fields = match read_os_release().await {
        Ok(os_release) => os_release_fields(&os_release),
        Err(_) => OsReleaseFields {
            version: None,
            buildroot: None,
        },
    };
    let hostname = read_hostname().await.unwrap_or_default();
    let (board_model, board_revision) = read_board_model().await.unwrap_or_default();

    let boot = web::block(|| super::firmware::Boot::inspect(Path::new("/")))
        .await
        .ok();
    let mode = boot
        .as_ref()
        .map_or("unknown", |b| boot_mode(&b.cmdline, b.volume.as_deref()));
    let mut body = about_body(
        &fields,
        &hostname,
        &board_model,
        &board_revision,
        env!("CARGO_PKG_VERSION"),
        build_time::build_time_utc!("%Y-%m-%d %H:%M:%S-00:00"),
        mode,
    );
    let (kernel, uboot) = tokio::join!(
        tokio::fs::read_to_string("/proc/sys/kernel/osrelease"),
        tokio::fs::read_to_string("/proc/device-tree/chosen/u-boot,version")
    );
    body["kernel"] = json!(kernel
        .ok()
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty()));
    body["uboot"] = json!(uboot.ok().as_deref().and_then(uboot_release));
    body["trial_id"] = json!(boot.and_then(|b| b.trial_id));
    body
}

async fn get_temperature(thermal: &Path) -> serde_json::Value {
    json!({ "cpu_millicelsius": cpu_temperature_millicelsius(thermal).await })
}

async fn get_info() -> impl Into<LegacyResponse> {
    let storage = get_storage_info();
    let ips = get_net_interfaces().await;
    json!(
        {
            "ip": ips,
            "storage": storage,
        }
    )
}

async fn reboot(bmc: &BmcApplication, query: Query) -> LegacyResult<()> {
    bmc.reboot(query.contains_key("fel"))
        .await
        .map_err(Into::into)
}

async fn reset_node(bmc: &BmcApplication, query: Query) -> LegacyResult<()> {
    let node = get_node_param(&query)?;
    Ok(bmc.reset_node(node).await?)
}

async fn usb_boot(bmc: &BmcApplication, query: Query) -> LegacyResult<()> {
    let node = get_node_param(&query)?;
    bmc.usb_boot(node, true).await.map_err(Into::into)
}

fn clear_usb_boot(bmc: &BmcApplication) -> impl Into<LegacyResponse> {
    bmc.clear_usb_boot().context("clear USB boot mode")
}

async fn reset_network(bmc: &BmcApplication) -> impl Into<LegacyResponse> {
    bmc.rtl_reset().await.context("reset network switch")
}

fn set_node_info() -> impl Into<LegacyResponse> {
    // In previous versions of the firmware this was dead code
    LegacyResponse::not_implemented("Method type `set` on parameter `nodeinfo` is deprecated")
}

const NODES: [NodeId; 4] = [NodeId::Node1, NodeId::Node2, NodeId::Node3, NodeId::Node4];

fn node_info_body(infos: &NodeInfos, rights: users::Rights, keyed: bool) -> serde_json::Value {
    if keyed {
        let mut visible = json!({});
        for node in NODES.into_iter().filter(|&node| rights.can_view_node(node)) {
            visible[node.api_name()] = json!(infos[node as usize]);
        }
        json!([visible])
    } else {
        // The array index is the hardware slot. Never compact a partial grant.
        json!(NODES.map(|node| rights.can_view_node(node).then_some(&infos[node as usize])))
    }
}

async fn get_node_info(
    request: &HttpRequest,
    bmc: &BmcApplication,
    keyed: bool,
) -> LegacyResult<serde_json::Value> {
    let rights = users::rights(request).map_err(denied)?;
    Ok(node_info_body(&bmc.get_node_infos().await?, rights, keyed))
}

fn permit_node_updates(
    request: &HttpRequest,
    updates: &HashMap<NodeId, NodeInfo>,
) -> LegacyResult<()> {
    // Check the whole batch before touching the UART or the persistent store.
    if require_admin(request, true).is_ok() {
        return Ok(());
    }
    users::require(request, |rights| {
        !updates.is_empty()
            && updates.iter().all(|(&node, info)| {
                rights.can_view_node(node)
                    && info.module_name.is_none()
                    && info.power_on_time.is_none()
                    && (info.name.is_some() || info.uart_baud.is_some())
                    && (info.uart_baud.is_none() || rights.node_terminal)
            })
    })
    .map_err(denied)
}

async fn set_node_aux_info(
    request: HttpRequest,
    bmc: web::Data<BmcApplication>,
    serial: web::Data<SerialConnections>,
    payload: web::Json<HashMap<NodeId, NodeInfo>>,
) -> impl Responder {
    let updates = payload.into_inner();
    permit_node_updates(&request, &updates)?;
    for (node, info) in &updates {
        if let Some(baud) = info.uart_baud {
            serial.set_baud_rate(*node, baud).await?;
        }
    }
    bmc.set_node_info(updates).await?;
    Ok::<Null, LegacyResponse>(Null)
}

async fn set_node_to_msd(bmc: &BmcApplication, query: Query) -> LegacyResult<()> {
    let node = get_node_param(&query)?;
    bmc.node_in_msd(node).await?;
    Ok(())
}

async fn read_os_release() -> std::io::Result<HashMap<String, String>> {
    let buffer = tokio::fs::read("/etc/os-release").await?;
    let mut lines = buffer.lines();
    let mut results = HashMap::new();

    while let Some(line) = lines.next_line().await? {
        if let Some((key, value)) = line.split_once('=') {
            results.insert(key.to_string(), value.to_string());
        }
    }
    Ok(results)
}

async fn read_hostname() -> io::Result<String> {
    let hostname = tokio::fs::read_to_string("/proc/sys/kernel/hostname")
        .await?
        .trim_end_matches(['\0', '\n'])
        .to_string();

    Ok(hostname)
}

async fn read_board_model() -> io::Result<(String, String)> {
    let info = ::board_info::BoardInfo::load()?;
    let board_model = info.value_of(&BoardInfoAttribute::ProductName);
    let board_revision = info.value_of(&BoardInfoAttribute::HwVersion);
    Ok((board_model, board_revision))
}

/// function is here for backwards compliance. Data is mostly a duplication of [`get_about`]
async fn get_system_information() -> impl Into<LegacyResponse> {
    let build_time = build_time::build_time_utc!("%Y-%m-%d %H:%M:%S-00:00");
    let ipv4 = get_ipv4_address().unwrap_or("Unknown".to_owned());
    let mac = get_mac_address("br0").await;

    let mut info = json!(
        {
            "api": API_VERSION,
            "buildtime": build_time,
            "ip": ipv4,
            "mac": mac,
        }
    );

    if let Ok(os_release) = read_os_release().await {
        let obj = info.as_object_mut().unwrap();
        if let Some(buildroot_edition) = os_release.get("PRETTY_NAME") {
            obj.insert(
                "buildroot".to_string(),
                serde_json::value::to_value(buildroot_edition).unwrap(),
            );
        }
        if let Some(build_version) = os_release.get("VERSION") {
            obj.insert(
                "version".to_string(),
                serde_json::value::to_value(build_version).unwrap(),
            );
        }
    }

    json!([info])
}

fn power_change(request: &HttpRequest, query: &Query) -> LegacyResult<(u8, u8)> {
    let parsed: PowerSetQuery = parse_query_map(query)?;

    let nodes = [
        ("node1", parsed.node1),
        ("node2", parsed.node2),
        ("node3", parsed.node3),
        ("node4", parsed.node4),
    ];

    let mut mask = 0;
    let mut states = 0;

    for (idx, (param, value)) in nodes.into_iter().enumerate() {
        let req_status = match value.as_deref() {
            Some("0") => false,
            Some("1") => true,
            Some(x) => {
                let msg = format!("Invalid value `{}` for parameter `{}`", x, param);
                return Err((StatusCode::BAD_REQUEST, msg).into());
            }
            None => continue,
        };
        let bit = 1 << idx;

        mask |= bit;

        if req_status {
            states |= bit;
        }
    }

    users::require(request, |r| r.can_power(mask)).map_err(denied)?;
    Ok((states, mask))
}

async fn set_node_power(
    request: &HttpRequest,
    bmc: &BmcApplication,
    query: Query,
) -> LegacyResponse {
    let (states, mask) = match power_change(request, &query) {
        Ok(change) => change,
        Err(e) => return e,
    };
    bmc.activate_slot(states, mask)
        .await
        .context("set power state")
        .into()
}

async fn get_node_power(
    request: &HttpRequest,
    bmc: &BmcApplication,
) -> LegacyResult<serde_json::Value> {
    let rights = users::rights(request).map_err(denied)?;
    Ok(node_power_body(rights, |node| bmc.get_node_power(node)).await)
}

async fn node_power_body<F: std::future::Future<Output = anyhow::Result<bool>>>(
    rights: users::Rights,
    read: impl Fn(NodeId) -> F,
) -> serde_json::Value {
    let mut states = json!({});
    for node in NODES.into_iter().filter(|&node| rights.can_view_node(node)) {
        states[node.api_name()] = json!(power_status(read(node).await));
    }
    json!([states])
}

fn power_status(reading: anyhow::Result<bool>) -> &'static str {
    match reading {
        Ok(true) => "1",
        Ok(false) => "0",
        Err(_) => "Unknown",
    }
}

fn format_sdcard() -> impl Into<LegacyResponse> {
    LegacyResponse::not_implemented("microSD card formatting is not implemented")
}

/// function is here for backwards compliance. Data is mostly a duplication of [`get_info`]
fn get_sdcard_info() -> LegacyResponse {
    match get_fs_stat("/mnt/sdcard") {
        Ok((total, free)) => {
            let used = total - free;
            json!(
                 [{
                    "total": total,
                    "use": used,
                    "free": free,
                }]
            )
            .into()
        }
        Err(e) => (
            StatusCode::BAD_REQUEST,
            format!("Failed to get microSD card info: {e}"),
        )
            .into(),
    }
}

async fn set_node1_usb_mode(bmc: &BmcApplication, query: Query) -> LegacyResult<()> {
    bmc.set_node1_usb_route(query.contains_key("alternative_port"))
        .await
        .map_err(Into::into)
}

async fn get_node1_usb_mode(bmc: &BmcApplication) -> LegacyResult<serde_json::Value> {
    Ok(bmc.get_node1_usb_route().await?.into())
}

/// switches the USB configuration.
/// API values are mapped to the `UsbConfig` as followed:
///
/// | i32 | Mode         | Route |
/// |-----|--------------|-------|
/// | 0   | Host         | USB-A |
/// | 1   | Device       | USB-A |
/// | 2   | Flash host   | USB-A |
/// | 3   | Flash device | USB-A |
/// | 4   | Host         | BMC   |
/// | 5   | Device       | BMC   |
/// | 6   | Flash host   | BMC   |
/// | 7   | Flash device | BMC   |
///
async fn set_usb_mode(bmc: &BmcApplication, query: Query) -> LegacyResult<()> {
    let parsed: UsbSetQuery = parse_query_map(&query)?;
    let node_num = i32::from_str(&parsed.node)
        .map_err(|_| LegacyResponse::bad_request("Parameter `node` is not a number"))?;
    let node = NodeId::try_from(node_num).map_err(LegacyResponse::bad_request)?;
    let mode_num = i32::from_str(&parsed.mode)
        .map_err(|_| LegacyResponse::bad_request("Parameter `mode` is not a number"))?;

    let mode = UsbMode::from_api_mode(mode_num);

    let route = if (mode_num >> 2) & 0x1 == 1 {
        UsbRoute::Bmc
    } else {
        UsbRoute::AlternativePort
    };

    let cfg = match (mode, route) {
        (UsbMode::Device, UsbRoute::AlternativePort) => UsbConfig::UsbA(node),
        (UsbMode::Device, UsbRoute::Bmc) => UsbConfig::Bmc(node),
        (UsbMode::Host, route) => UsbConfig::Node(node, route),
        (UsbMode::Flash, route) => UsbConfig::Flashing(node, route),
    };

    bmc.configure_usb(cfg)
        .await
        .context("set USB mode")
        .map_err(Into::into)
}

/// USB mode as the legacy API sends it: one object in an array.
/// `node` is `NodeId::api_name` (`node1` … `node4`), not the Display form `Node N`.
fn usb_mode_body(config: UsbConfig, bus_type: &str) -> serde_json::Value {
    let (node, mode, route) = match config {
        UsbConfig::UsbA(node) => (node, UsbMode::Device, UsbRoute::AlternativePort),
        UsbConfig::Bmc(node) => (node, UsbMode::Device, UsbRoute::Bmc),
        UsbConfig::Node(node, route) => (node, UsbMode::Host, route),
        UsbConfig::Flashing(node, route) => (node, UsbMode::Flash, route),
    };

    json!(
        [{
            "mode": mode,
            "node": node.api_name(),
            "route": route,
            "bus_type": bus_type,
        }]
    )
}

/// gets the USB configuration from the POV of the configured node.
async fn get_usb_mode(bmc: &BmcApplication) -> LegacyResult<serde_json::Value> {
    let (config, bus_type) = bmc.get_usb_mode().await?;
    Ok(usb_mode_body(config, &bus_type))
}

async fn set_cooling_info(bmc: &BmcApplication, query: Query) -> LegacyResult<()> {
    let device = query
        .get("device")
        .ok_or(LegacyResponse::bad_request("Missing `device` parameter"))?;
    let speed_str = query
        .get("speed")
        .ok_or(LegacyResponse::bad_request("Missing `speed` parameter"))?;

    // check if the speed is a valid number within the range of the device
    let speed = c_ulong::from_str(speed_str)
        .map_err(|_| LegacyResponse::bad_request("`speed` parameter is not a number"))?;

    // set the speed
    bmc.set_cooling_speed(device, speed)
        .await
        .context("set Cooling state")
        .map_err(Into::into)
}

async fn get_cooling_info() -> LegacyResult<serde_json::Value> {
    let info = BmcApplication::get_cooling_devices().await?;
    Ok(json!(info))
}

async fn handle_flash_status(
    request: HttpRequest,
    query: web::Query<TransferQuery>,
    flash: web::Data<StreamingDataService>,
) -> LegacyResult<HttpResponse> {
    let ty = match query.ty.as_deref() {
        Some(ty @ ("flash" | "firmware")) => ty,
        _ => return Err(LegacyResponse::bad_request("Invalid transfer type")),
    };
    permit_legacy(&request, ty, false)?;
    let actor = transfer_actor(&request)?;
    let status = flash.status(actor.as_deref()).await?;
    let code = StreamingDataService::flash_status_code(&status);
    Ok(match serde_json::to_string(status.deref()) {
        Ok(body) => HttpResponse::build(code)
            .insert_header((header::CACHE_CONTROL, "no-store"))
            .content_type("application/json")
            .body(body),
        Err(e) => HttpResponse::InternalServerError().body(e.to_string()),
    })
}

async fn handle_transfer_request(
    request: HttpRequest,
    ss: web::Data<StreamingDataService>,
    bmc: web::Data<BmcApplication>,
    query: web::Query<TransferQuery>,
) -> LegacyResult<String> {
    permit_legacy(&request, query.ty.as_deref().unwrap_or_default(), true)?;
    let owner = transfer_actor(&request)?;
    let (process_name, upgrade_command) = match query.ty.as_deref() {
        Some("firmware") => (
            "firmware upgrade service".to_string(),
            UpgradeCommand::OsUpgrade,
        ),
        Some("flash") => {
            let node = parse_node_id(query.node.as_deref())?;
            (
                format!("{node} os install service"),
                UpgradeCommand::Module {
                    node,
                    bmc: bmc.clone().into_inner(),
                },
            )
        }
        _ => {
            return Err(LegacyResponse::bad_request(
                "`type` should equal 'firmware' or 'flash'",
            ))
        }
    };

    let data_transfer = create_data_transfer(&query).await?;
    let do_crc = query.skip_crc.is_none();
    let transfer_request =
        InitializeTransfer::new(process_name, upgrade_command, data_transfer, do_crc);

    let handle = ss
        .request_transfer(transfer_request.try_into()?, owner)
        .await?;
    let json = json!({"handle": handle});
    Ok(json.to_string())
}

fn parse_node_id(node: Option<&str>) -> LegacyResult<NodeId> {
    let node_str = node.ok_or(LegacyResponse::bad_request("Missing `node` parameter"))?;
    let node_num = i32::from_str(node_str)
        .map_err(|_| LegacyResponse::bad_request("Parameter `node` is not a number"))?;
    NodeId::try_from(node_num).map_err(LegacyResponse::bad_request)
}

async fn create_data_transfer(query: &TransferQuery) -> LegacyResult<DataTransfer> {
    let file = query.file.as_deref().ok_or(LegacyResponse::bad_request(
        "Invalid `file` query parameter",
    ))?;

    if query.local.is_some() {
        let path = validate_local_transfer_path(Path::new(file))
            .map_err(|e| LegacyResponse::bad_request(e.to_string()))?;
        return Ok(DataTransfer::local(path));
    }

    let sha256 = try_map_sha256(query.sha256.as_ref())?;

    if file.starts_with("http://") || file.starts_with("https://") {
        let url = reqwest::Url::parse(file).map_err(|e| {
            LegacyResponse::bad_request(format!(
                "{file} could not be parsed to a url object: {:#}",
                e
            ))
        })?;
        validate_download_url(&url).map_err(|e| LegacyResponse::bad_request(e.to_string()))?;
        return Ok(DataTransfer::url(url, sha256).await?);
    }

    let size = query.length.as_ref().ok_or((
        StatusCode::LENGTH_REQUIRED,
        "Invalid `length` query parameter",
    ))?;

    let size = u64::from_str(size)
        .map_err(|_| LegacyResponse::bad_request("`length` parameter is not a number"))?;

    Ok(DataTransfer::remote(PathBuf::from(file), size, 16, sha256))
}

pub fn try_map_sha256(value: Option<&String>) -> LegacyResult<Option<bytes::Bytes>> {
    let sha = if let Some(sha256) = value {
        let bytes = hex::decode(sha256)
            .map_err(|e| {
                LegacyResponse::bad_request(format!(
                    "`sha256` parameter contains invalid hex values: {}",
                    e
                ))
            })?
            .into();
        Some(bytes)
    } else {
        None
    };

    Ok(sha)
}

#[get("/upload/{handle}/cancel")]
async fn cancel_file_upload(
    request: HttpRequest,
    handle: web::Path<u32>,
    ss: web::Data<StreamingDataService>,
) -> LegacyResult<Null> {
    let actor = transfer_actor(&request)?;
    ss.cancel_transfer(*handle, actor.as_deref()).await?;
    Ok(Null)
}

#[post("/upload/{handle}")]
async fn handle_file_upload(
    request: HttpRequest,
    handle: web::Path<u32>,
    ss: web::Data<StreamingDataService>,
    mut payload: Multipart,
) -> impl Responder {
    let actor = transfer_actor(&request)?;
    let (sender, size) = ss.take_sender(*handle, actor.as_deref()).await?;
    match forward_upload(&mut payload, &sender, size).await {
        Ok(()) => Ok(Null),
        Err(UploadError::Invalid(reason)) => {
            let _ = ss.cancel_transfer(*handle, actor.as_deref()).await;
            Err(LegacyResponse::bad_request(reason))
        }
        Err(UploadError::WorkerStopped) => {
            Err(return_transfer_error(ss, actor.as_deref()).await.into())
        }
    }
}

#[derive(Debug)]
enum UploadError {
    Invalid(&'static str),
    WorkerStopped,
}

async fn forward_upload(
    payload: &mut Multipart,
    sender: &UploadSender,
    mut remaining: u64,
) -> Result<(), UploadError> {
    use UploadError::{Invalid, WorkerStopped};
    let Some(Ok(mut field)) = payload.next().await else {
        return Err(Invalid("Multipart form invalid"));
    };
    if remaining == 0 {
        return Err(Invalid("Empty upload"));
    }

    while let Some(item) = field.next().await {
        let chunk = item.map_err(|_| Invalid("Incomplete multipart upload"))?;
        remaining = remaining
            .checked_sub(chunk.len() as u64)
            .ok_or(Invalid("Upload exceeds declared file size"))?;
        // Own each block separately so that a queued slice cannot keep a
        // much larger multipart buffer alive while the worker is busy.
        for block in chunk.chunks(UPLOAD_BLOCK) {
            sender
                .send(UploadFrame::Data(Bytes::copy_from_slice(block)))
                .await
                .map_err(|_| WorkerStopped)?;
        }
    }
    drop(field);
    if remaining != 0 {
        return Err(Invalid("Upload shorter than declared file size"));
    }
    if payload.next().await.is_some() {
        return Err(Invalid("Expected exactly one complete file"));
    }
    sender
        .send(UploadFrame::Complete)
        .await
        .map_err(|_| WorkerStopped)
}

/// When the channel gets dropped, give the worker some time to shutdown so that the
/// actual error message can be bubbled up.
async fn return_transfer_error(
    ss: web::Data<StreamingDataService>,
    actor: Option<&str>,
) -> impl Into<LegacyResponse> {
    let msg = ss.try_get_error(Duration::from_secs(5), actor).await;
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        msg.unwrap_or("transfer canceled".to_string()),
    )
}

#[cfg(test)]
mod test {

    use super::*;

    #[actix_web::test]
    async fn temperature_uses_only_the_cpu_zone_and_drops_invalid_readings() {
        use std::fs;
        let root = tempfile::tempdir().unwrap();
        let thermal = root.path();
        let other = thermal.join("thermal_zone0");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("type"), "gpu-thermal\n").unwrap();
        fs::write(other.join("temp"), "65000\n").unwrap();
        let missing = json!({ "cpu_millicelsius": null });
        assert_eq!(get_temperature(thermal).await, missing);
        let cpu = thermal.join("thermal_zone7");
        fs::create_dir(&cpu).unwrap();
        fs::write(cpu.join("type"), "cpu-thermal\n").unwrap();
        assert_eq!(get_temperature(thermal).await, missing);
        for value in [48500, 0, -2500, 100000] {
            fs::write(cpu.join("temp"), format!("{value}\n")).unwrap();
            assert_eq!(
                get_temperature(thermal).await,
                json!({ "cpu_millicelsius": value })
            );
        }
        for invalid in ["", "bad", "-274000", "999999"] {
            fs::write(cpu.join("temp"), invalid).unwrap();
            assert_eq!(get_temperature(thermal).await, missing);
        }
    }

    fn multipart(data: &[u8], end: &[u8]) -> Multipart {
        use actix_web::http::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
        let mut headers = HeaderMap::new();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("multipart/form-data; boundary=example"),
        );
        let mut body = b"--example\r\nContent-Disposition: form-data; name=\"file\"; filename=\"test.tpu\"\r\n\r\n".to_vec();
        body.extend_from_slice(data);
        body.extend_from_slice(end);
        Multipart::new(&headers, tokio_stream::once(Ok(Bytes::from(body))))
    }

    #[actix_web::test]
    async fn large_multipart_item_is_split_in_order_with_backpressure() {
        let data: Vec<u8> = (0..5 * 1024 * 1024 + 57).map(|i| (i % 251) as u8).collect();
        let mut payload = multipart(&data, b"\r\n--example--\r\n");
        let (sender, mut rx) = tokio::sync::mpsc::channel(1);
        let receive = async {
            let mut output = Vec::new();
            while let UploadFrame::Data(bytes) = rx.recv().await.unwrap() {
                assert!(!bytes.is_empty() && bytes.len() <= UPLOAD_BLOCK);
                output.extend_from_slice(&bytes);
            }
            output
        };
        let (result, output) = tokio::join!(
            async {
                let result = forward_upload(&mut payload, &sender, data.len() as u64).await;
                drop(sender);
                result
            },
            receive
        );
        result.unwrap();
        assert_eq!(output, data);
    }

    #[actix_web::test]
    async fn interrupted_or_mismatched_upload_never_reaches_clean_eof() {
        use tokio::io::AsyncReadExt;
        for (len, end) in [(2, "\r\n--example--\r\n"), (4, "\r\n--example--\r\n"),
            (3, ""), (3, "\r\n--example\r\nContent-Disposition: form-data; name=\"extra\"\r\n\r\nx\r\n--example--\r\n")] {
            let mut transfer = DataTransfer::remote("test.tpu".into(), len, 16, None);
            let sender = transfer.sender_half().unwrap();
            let mut payload = multipart(b"abc", end.as_bytes());
            assert!(matches!(forward_upload(&mut payload, &sender, len).await, Err(UploadError::Invalid(_))));
            drop(sender);
            let mut reader = transfer.reader().await.unwrap();
            let err = reader.read_to_end(&mut Vec::new()).await.unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::UnexpectedEof);
        }
    }

    #[actix_web::test]
    async fn multipart_reader_finishes_only_after_size_and_checksum_match() {
        use sha2::{Digest, Sha256};
        use tokio::io::AsyncReadExt;
        for expected in [b"abc", b"xyz"] {
            let mut transfer = DataTransfer::remote(
                "test.tpu".into(),
                3,
                16,
                Some(Bytes::copy_from_slice(&Sha256::digest(expected))),
            );
            let sender = transfer.sender_half().unwrap();
            let mut payload = multipart(b"abc", b"\r\n--example--\r\n");
            forward_upload(&mut payload, &sender, 3).await.unwrap();
            let mut reader = transfer.reader().await.unwrap();
            let mut out = Vec::new();
            assert_eq!(
                reader.read_to_end(&mut out).await.is_ok(),
                expected == b"abc"
            );
            assert_eq!(out, b"abc");
        }
    }

    #[actix_web::test]
    async fn legacy_result_preserves_permission_denial_on_the_wire() {
        use actix_web::{test, App};
        async fn denied_transfer() -> LegacyResult<String> {
            Err(denied(actix_web::error::ErrorForbidden(
                "Permission required",
            )))
        }
        let app = test::init_service(App::new().route("/", web::get().to(denied_transfer))).await;
        let response = test::call_service(&app, test::TestRequest::get().to_request()).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let body: serde_json::Value = test::read_body_json(response).await;
        assert_eq!(body["response"][0]["result"], "Permission required");
    }

    #[test]
    fn legacy_rights_are_independent_and_do_not_grant_bmc_updates() {
        use users::{Rights, UserAccounts};
        let (accounts, update) = UserAccounts::for_test("ops", Rights::default());
        let request = actix_web::test::TestRequest::default()
            .app_data(accounts)
            .to_http_request();
        request
            .extensions_mut()
            .insert(ApiPrincipal::User("ops".into()));
        for bits in 0..16 {
            let r = Rights {
                node_power: bits & 1 != 0,
                node_terminal: bits & 2 != 0,
                node_firmware: bits & 4 != 0,
                network: bits & 8 != 0,
                ..Rights::default()
            };
            update(r);
            assert_eq!(
                power_change(&request, &Query::from_query("node1=1").unwrap()).is_ok(),
                r.node_power
            );
            for ty in ["reset", "reboot"] {
                assert_eq!(permit_legacy(&request, ty, true).is_ok(), r.node_power);
            }
            for ty in [
                "usb",
                "usb_node1",
                "usb_boot",
                "clear_usb_boot",
                "node_to_msd",
                "flash",
            ] {
                assert_eq!(permit_legacy(&request, ty, true).is_ok(), r.node_firmware);
            }
            assert_eq!(r.can_use_terminal(NodeId::Node1), r.node_terminal);
            assert!(permit_legacy(&request, "power", false).is_ok());
            assert!(permit_legacy(&request, "network", false).is_ok());
            assert_eq!(permit_legacy(&request, "network", true).is_ok(), r.network);
            assert_eq!(transfer_actor(&request).is_ok(), r.node_firmware);
            assert!(permit_legacy(&request, "firmware", true).is_err());
        }
    }

    #[test]
    fn scoped_power_checks_all_targets_before_applying_any() {
        let mut rights = users::Rights::default();
        rights.nodes[1].power = true;
        rights.nodes[3].power = true;
        rights.nodes[0].terminal_read = true;
        let (accounts, _) = users::UserAccounts::for_test("ops", rights);
        let request = actix_web::test::TestRequest::default()
            .app_data(accounts)
            .to_http_request();
        request
            .extensions_mut()
            .insert(ApiPrincipal::User("ops".into()));
        let change = |query| power_change(&request, &Query::from_query(query).unwrap());
        assert_eq!(change("node2=1&node4=0").unwrap(), (2, 10));
        for query in ["node1=1", "node3=0&node2=1", "node2=2", ""] {
            assert!(change(query).is_err());
        }
        for ty in ["reboot", "reset", "network", "flash"] {
            assert!(permit_legacy(&request, ty, true).is_err());
        }
    }

    #[test]
    fn trial_promotion_safe_mode_and_unknown_boot_sources() {
        let trial = "ubi.block=0,rootfs_new root=254:0 tp2trial";
        assert_eq!(boot_mode(trial, None), "trial");
        assert_eq!(boot_mode(trial, Some("rootfs")), "production");
        assert_eq!(boot_mode("postupdate", Some("rootfs_new")), "trial");
        assert_eq!(
            boot_mode("ubi.block=0,rootfs normalboot", None),
            "production"
        );
        assert_eq!(boot_mode("safemode", Some("rootfs")), "safe");
        assert_eq!(boot_mode("root=PARTUUID=abc normalboot", None), "unknown");
        assert_eq!(boot_mode("notp2trial", None), "unknown");
        assert_eq!(boot_mode("", Some("rootfs_prev")), "unknown");
    }

    #[test]
    fn about_keeps_firmware_version_apart_from_daemon_version() {
        let os_release = HashMap::from([
            ("VERSION".to_string(), "2.3.4".to_string()),
            (
                "PRETTY_NAME".to_string(),
                "\"Buildroot 2026.08\"".to_string(),
            ),
        ]);
        let body = about_body(
            &os_release_fields(&os_release),
            "turingpi",
            "Turing Pi 2.5",
            "1.0",
            "2.4.0",
            "2026-11-06 10:00:00-00:00",
            "trial",
        );

        assert_eq!(body["boot_mode"], "trial");
        assert_eq!(body["version"], "2.3.4");
        assert_eq!(body["bmcd_version"], "2.4.0");
        assert_eq!(body["buildroot"], "Buildroot 2026.08");
        assert_eq!(body["api"], API_VERSION);
        assert!(body.get("build_version").is_none());
    }

    #[test]
    fn about_uses_unknown_when_os_release_has_no_version() {
        let body = about_body(
            &OsReleaseFields {
                version: None,
                buildroot: None,
            },
            "",
            "",
            "",
            env!("CARGO_PKG_VERSION"),
            "2026-11-06 10:00:00-00:00",
            "unknown",
        );

        assert_eq!(body["version"], "unknown");
        assert_eq!(body["buildroot"], "unknown");
        assert_eq!(body["bmcd_version"], env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn usb_mode_uses_api_node_name() {
        let body = usb_mode_body(UsbConfig::Node(NodeId::Node3, UsbRoute::Bmc), "Single bus");

        assert_eq!(body[0]["node"], "node3");
        assert_eq!(body[0]["mode"], "Host");
        assert_eq!(body[0]["route"], "Bmc");
        assert_eq!(body[0]["bus_type"], "Single bus");
    }

    #[actix_web::test]
    async fn node_power_uses_node1_to_node4_keys() {
        let rights = users::Rights {
            node_power: true,
            ..Default::default()
        };
        let body = node_power_body(rights, |node| async move {
            match node {
                NodeId::Node1 => Ok(true),
                NodeId::Node3 => anyhow::bail!("GPIO unavailable"),
                _ => Ok(false),
            }
        })
        .await;

        assert_eq!(
            body,
            json!([{
                "node1": "1",
                "node2": "0",
                "node3": "Unknown",
                "node4": "0",
            }])
        );
    }

    #[actix_web::test]
    async fn node_reads_keep_only_granted_slots_and_preserve_numbering() {
        let infos = NODES.map(|node| NodeInfo {
            name: Some(node.to_string()),
            module_name: Some(format!("module-{node}")),
            power_on_time: Some(123),
            uart_baud: Some(115200),
        });
        let mut rights = users::Rights::default();
        rights.nodes[0].network = true;
        assert_eq!(
            node_info_body(&infos, rights, false),
            json!([null, null, null, null])
        );
        assert_eq!(node_info_body(&infos, rights, true), json!([{}]));
        rights.nodes[2].power = true;
        rights.nodes[3].terminal_read = true;
        assert_eq!(
            node_info_body(&infos, rights, false),
            json!([null, null, infos[2], infos[3]])
        );
        assert_eq!(
            node_info_body(&infos, rights, true),
            json!([{"node3": infos[2], "node4": infos[3]}])
        );
        let states = node_power_body(rights, |node| async move {
            assert!(matches!(node, NodeId::Node3 | NodeId::Node4));
            Ok(node == NodeId::Node3)
        })
        .await;
        assert_eq!(states, json!([{"node3":"1","node4":"0"}]));
        rights.node_firmware = true;
        assert_eq!(node_info_body(&infos, rights, false), json!(infos));
    }

    #[test]
    fn scoped_accounts_can_rename_only_their_nodes_and_cannot_change_modules() {
        let mut rights = users::Rights::default();
        rights.nodes[2].power = true;
        rights.nodes[3].power = true;
        let (accounts, update) = users::UserAccounts::for_test("ops", rights);
        let req = actix_web::test::TestRequest::default()
            .app_data(accounts)
            .to_http_request();
        req.extensions_mut()
            .insert(ApiPrincipal::User("ops".into()));
        for ty in ["usb", "usb_node1", "flash", "firmware"] {
            assert!(permit_legacy(&req, ty, false).is_err());
        }
        for ty in ["reload", "cooling", "reset", "reboot", "flash"] {
            assert!(permit_legacy(&req, ty, true).is_err());
        }
        let baud = serde_json::from_value(json!({"Node3":{"uart_baud":9600}})).unwrap();
        let names =
            serde_json::from_value(json!({"Node3":{"name":"third"},"Node4":{"name":"fourth"}}))
                .unwrap();
        let foreign =
            serde_json::from_value(json!({"Node1":{"name":"changed"},"Node3":{"name":"third"}}))
                .unwrap();
        let module =
            serde_json::from_value(json!({"Node4":{"name":"fourth","module_name":"changed"}}))
                .unwrap();
        let mixed = serde_json::from_value(
            json!({"Node3":{"uart_baud":9600},"Node4":{"module_name":"changed"}}),
        )
        .unwrap();
        assert!(permit_node_updates(&req, &names).is_ok());
        for batch in [&baud, &foreign, &module, &mixed] {
            assert!(matches!(
                permit_node_updates(&req, batch),
                Err(LegacyResponse::Error(StatusCode::FORBIDDEN, _))
            ));
        }
        rights.nodes[2].power = false;
        rights.nodes[2].network = true;
        update(rights);
        assert!(permit_node_updates(&req, &names).is_err());
        rights.nodes[2].terminal_read = true;
        update(rights);
        assert!(permit_node_updates(&req, &names).is_ok());
        assert!(permit_node_updates(&req, &baud).is_err());
        rights.node_terminal = true;
        update(rights);
        assert!(permit_node_updates(&req, &baud).is_ok());
        assert!(permit_node_updates(&req, &mixed).is_err());
        assert!(permit_node_updates(&req, &module).is_err());
        req.extensions_mut()
            .insert(ApiPrincipal::User("turing".into()));
        assert!(permit_node_updates(&req, &mixed).is_ok());
        assert!(permit_node_updates(&req, &module).is_ok());
    }

    #[actix_web::test]
    async fn test_node_info() {
        let json = serde_json::json! {
            {
                "Node1": {
                    "module_name": "Raspberry Pi CM4"
                },
                "Node3": {
                    "name": "New jeston"
                }
            }
        };
        let _: HashMap<NodeId, NodeInfo> = serde_json::from_value(json).unwrap();
    }
}
