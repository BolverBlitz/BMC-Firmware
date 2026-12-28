//! Confirm a one-shot U-Boot trial without rebooting or uploading another image.
use crate::app::upgrade_worker::UBI_UPDATE;
use crate::authentication::authentication_service::require_admin;
use crate::streaming_data_service::StreamingDataService;
use actix_web::{error, post, web, HttpRequest, HttpResponse};
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub(super) struct Boot {
    pub cmdline: String,
    pub volume: Option<String>,
    pub trial_id: Option<String>,
    device: Option<PathBuf>,
}

// Follow the EROFS mount that preinit moved to /mnt/rom. A staged rootfs_new
// or the first ubiblock in sysfs need not be the volume we are running from.
fn mounted_volume(root: &Path) -> Option<PathBuf> {
    let mounts = fs::read_to_string(root.join("proc/self/mountinfo")).ok()?;
    let mut devices = mounts.lines().filter_map(|line| {
        let mut fields = line.split_ascii_whitespace();
        let dev = fields.nth(2)?;
        (fields.nth(1)? == "/mnt/rom" && line.contains(" - erofs ")).then_some(dev)
    });
    let dev = devices.next()?;
    if devices.next().is_some() {
        return None;
    }
    let link = fs::read_link(root.join("sys/dev/block").join(dev)).ok()?;
    let id = link.file_name()?.to_str()?.strip_prefix("ubiblock0_")?;
    let index = id.parse::<u32>().ok()?;
    Some(root.join(format!("sys/class/ubi/ubi0_{index}")))
}

fn read(path: PathBuf) -> Option<String> {
    Some(fs::read_to_string(path).ok()?.trim().to_owned())
}

impl Boot {
    pub(super) fn inspect(root: &Path) -> Self {
        let cmdline = read(root.join("proc/cmdline")).unwrap_or_default();
        let device = mounted_volume(root);
        let volume = device.as_ref().and_then(|dev| read(dev.join("name")));
        let has = |arg| cmdline.split_ascii_whitespace().any(|word| word == arg);
        let trial_id = device.as_ref().and_then(|dev| {
            if volume.as_deref() != Some("rootfs_new")
                || !has("tp2trial")
                || !has("ubi.block=0,rootfs_new")
                || has("safemode")
                || has("postupdate")
                || has("normalboot")
                || read(dev.join("type")).as_deref() != Some("static")
                || read(dev.join("corrupted")).as_deref() != Some("0")
                || read(dev.join("upd_marker")).as_deref() != Some("0")
            {
                return None;
            }
            read(root.join("proc/sys/kernel/random/boot_id")).filter(|id| !id.is_empty())
        });
        Self {
            cmdline,
            volume,
            trial_id,
            device,
        }
    }
}

#[derive(Deserialize)]
struct Confirmation {
    trial_id: String,
}

#[derive(Debug, PartialEq)]
enum Failure {
    Conflict,
    Update,
}

fn confirm(root: &Path, id: &str, rename: impl FnOnce() -> bool) -> Result<(), Failure> {
    let before = Boot::inspect(root);
    if before.trial_id.as_deref() != Some(id) {
        return Err(Failure::Conflict);
    }
    // Keep the previous primary and never silently replace an existing backup.
    let mut primary = None;
    for entry in fs::read_dir(root.join("sys/class/ubi")).map_err(|_| Failure::Conflict)? {
        let path = entry.map_err(|_| Failure::Conflict)?.path();
        if !path
            .file_name()
            .unwrap_or_default()
            .as_encoded_bytes()
            .starts_with(b"ubi0_")
        {
            continue;
        }
        match read(path.join("name")).as_deref() {
            Some("rootfs") => primary = Some(path),
            Some("rootfs_prev") | None => return Err(Failure::Conflict),
            _ => {}
        }
    }
    let primary = primary.ok_or(Failure::Conflict)?;
    if !rename() {
        return Err(Failure::Update);
    }
    let after = Boot::inspect(root);
    if after.device != before.device
        || after.volume.as_deref() != Some("rootfs")
        || read(primary.join("name")).as_deref() != Some("rootfs_prev")
    {
        return Err(Failure::Update);
    }
    Ok(())
}

#[post("/firmware/confirm")]
pub(super) async fn confirm_trial(
    request: HttpRequest,
    flash: web::Data<StreamingDataService>,
    body: web::Json<Confirmation>,
) -> actix_web::Result<HttpResponse> {
    require_admin(&request, false)?;
    let status = flash
        .status(None)
        .await
        .map_err(error::ErrorInternalServerError)?;
    if status.is_busy() {
        return Err(error::ErrorConflict("Transfer or shutdown in progress"));
    }
    // Reserve UBI before queueing work, even if the request is later dropped.
    let guard = UBI_UPDATE
        .try_lock()
        .map_err(|_| error::ErrorConflict("Firmware update in progress"))?;
    let result = web::block(move || {
        let _guard = guard;
        confirm(Path::new("/"), &body.trial_id, || {
            // Same atomic rename as S99postupdate, with both source names fixed.
            Command::new("/usr/sbin/ubirename")
                .args(["/dev/ubi0", "rootfs", "rootfs_prev", "rootfs_new", "rootfs"])
                .status()
                .is_ok_and(|status| status.success())
        })
    })
    .await?;
    match result {
        Ok(()) => Ok(HttpResponse::Ok().json(serde_json::json!({"boot_mode":"production"}))),
        Err(Failure::Conflict) => Err(error::ErrorConflict(
            "No matching active trial or unsafe volume state",
        )),
        Err(Failure::Update) => Err(error::ErrorInternalServerError(
            "Could not verify firmware confirmation",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authentication::authentication_service::ApiPrincipal;
    use actix_web::{http::StatusCode, test, App, HttpMessage};

    fn trial() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (path, data) in [
            (
                "proc/cmdline",
                "ubi.block=0,rootfs_new root=254:0 tp2trial\n",
            ),
            ("proc/sys/kernel/random/boot_id", "this-boot\n"),
            (
                "proc/self/mountinfo",
                "25 30 254:0 / /mnt/rom ro - erofs /dev/root ro\n",
            ),
            ("sys/class/ubi/ubi0_3/name", "rootfs\n"),
            ("sys/class/ubi/ubi0_1/name", "rootfs_new\n"),
            ("sys/class/ubi/ubi0_1/type", "static\n"),
            ("sys/class/ubi/ubi0_1/corrupted", "0\n"),
            ("sys/class/ubi/ubi0_1/upd_marker", "0\n"),
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, data).unwrap();
        }
        fs::create_dir_all(root.join("sys/dev/block")).unwrap();
        std::os::unix::fs::symlink(
            "../../devices/virtual/block/ubiblock0_1",
            root.join("sys/dev/block/254:0"),
        )
        .unwrap();
        dir
    }

    #[test]
    async fn confirms_only_once_and_verifies_both_volume_names() {
        let dir = trial();
        let root = dir.path();
        let no_write = || panic!("Unexpected UBI change");
        assert_eq!(
            confirm(root, "other-boot", no_write),
            Err(Failure::Conflict)
        );
        assert_eq!(confirm(root, "this-boot", || false), Err(Failure::Update));
        assert_eq!(confirm(root, "this-boot", || true), Err(Failure::Update));
        confirm(root, "this-boot", || {
            fs::write(root.join("sys/class/ubi/ubi0_3/name"), "rootfs_prev").unwrap();
            fs::write(root.join("sys/class/ubi/ubi0_1/name"), "rootfs").unwrap();
            true
        })
        .unwrap();
        assert_eq!(confirm(root, "this-boot", no_write), Err(Failure::Conflict));
        assert_eq!(Boot::inspect(root).volume.as_deref(), Some("rootfs"));
    }

    #[test]
    async fn ambiguous_or_unsafe_boot_never_runs_the_rename() {
        for (file, value) in [
            ("proc/cmdline", "tp2trial ubi.block=0,rootfs_new safemode"),
            ("proc/cmdline", "ubi.block=0,rootfs_new postupdate"),
            ("proc/cmdline", "tp2trial ubi.block=0,rootfs"),
            ("proc/self/mountinfo", ""),
            ("sys/class/ubi/ubi0_1/name", "rootfs"),
            ("sys/class/ubi/ubi0_1/corrupted", "1"),
            ("sys/class/ubi/ubi0_1/upd_marker", "1"),
            ("sys/class/ubi/ubi0_3/name", "rootfs_prev"),
        ] {
            let dir = trial();
            fs::write(dir.path().join(file), value).unwrap();
            assert_eq!(
                confirm(dir.path(), "this-boot", || panic!("{file}")),
                Err(Failure::Conflict)
            );
        }
    }

    #[test]
    async fn confirmation_requires_a_signed_in_administrator() {
        let app = test::init_service(
            App::new()
                .app_data(web::Data::new(StreamingDataService::new()))
                .service(confirm_trial),
        )
        .await;
        for (principal, status) in [
            (ApiPrincipal::LegacyLoopback, StatusCode::UNAUTHORIZED),
            (ApiPrincipal::User("ops".into()), StatusCode::FORBIDDEN),
            (ApiPrincipal::User("turing".into()), StatusCode::CONFLICT),
        ] {
            let req = test::TestRequest::post()
                .uri("/firmware/confirm")
                .set_json(serde_json::json!({"trial_id":""}))
                .to_request();
            req.extensions_mut().insert(principal);
            assert_eq!(test::call_service(&app, req).await.status(), status);
        }
    }
}
