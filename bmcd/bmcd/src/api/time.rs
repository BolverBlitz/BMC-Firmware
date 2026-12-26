use crate::authentication::authentication_service::require_admin;
use actix_web::{error, get, http::header, put, web, HttpRequest, HttpResponse};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, Write};
use std::net::IpAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;

const SOURCES: &str = "/etc/chrony/sources.d/bmc.sources";
const DEFAULT_SOURCES: &str = "/usr/share/chrony/sources.d/bmc.sources";
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
struct TimeStatus {
    unix_time_ms: i64,
    ntp_server: Option<String>,
}

impl TimeStatus {
    fn response(ntp_server: Option<String>) -> HttpResponse {
        HttpResponse::Ok()
            .insert_header((header::CACHE_CONTROL, "no-store"))
            .json(Self {
                unix_time_ms: chrono::Utc::now().timestamp_millis(),
                ntp_server,
            })
    }
}

#[derive(Deserialize)]
struct TimeChange {
    ntp_server: String,
}

pub(crate) fn routes(cfg: &mut web::ServiceConfig) {
    cfg.service(status).service(configure);
}

fn valid_server(server: &str) -> bool {
    let hostname = server.strip_suffix('.').unwrap_or(server);
    server.parse::<IpAddr>().is_ok()
        || (hostname.len() <= 253
            && hostname.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            }))
}

fn read_sources(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn replace_sources(path: &Path, contents: Option<&str>) -> io::Result<()> {
    if let Some(contents) = contents {
        let directory = path.parent().expect("NTP sources path has a parent");
        fs::create_dir_all(directory)?;
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        file.write_all(contents.as_bytes())?;
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(0o644))?;
        file.as_file().sync_all()?;
        file.persist(path).map_err(|e| e.error)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn reload_sources() -> Result<()> {
    let output = Command::new("/usr/bin/chronyc")
        .args(["-h", "/var/run/chrony/chronyd.sock", "reload", "sources"])
        .output()
        .context("run chronyc")?;
    ensure!(
        output.status.success(),
        "chronyc returned {}: {} {}",
        output.status,
        String::from_utf8_lossy(&output.stdout).trim(),
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}

fn apply_sources(path: &Path, server: Option<&str>, reload: impl Fn() -> Result<()>) -> Result<()> {
    let previous = read_sources(path)?;
    let next = server.map(|server| format!("server {server} iburst\n"));
    if previous != next {
        replace_sources(path, next.as_deref())?;
        if let Err(e) = reload() {
            if let Err(rollback) = replace_sources(path, previous.as_deref())
                .map_err(anyhow::Error::from)
                .and_then(|()| reload())
            {
                tracing::error!("NTP configuration rollback failed: {rollback:#}");
            }
            return Err(e);
        }
    }
    Ok(())
}

#[get("/time")]
async fn status() -> actix_web::Result<HttpResponse> {
    let server = web::block(|| -> Result<_> {
        let _lock = CONFIG_LOCK.lock().expect("NTP configuration lock poisoned");
        read_sources(Path::new(SOURCES))?
            .map(|contents| {
                contents
                    .strip_prefix("server ")
                    .and_then(|line| line.strip_suffix(" iburst\n"))
                    .filter(|server| valid_server(server))
                    .map(str::to_owned)
                    .context("invalid BMC NTP source")
            })
            .transpose()
    })
    .await
    .map_err(error::ErrorInternalServerError)?
    .map_err(error::ErrorInternalServerError)?;
    Ok(TimeStatus::response(server))
}

#[put("/time")]
async fn configure(
    request: HttpRequest,
    change: web::Json<TimeChange>,
) -> actix_web::Result<HttpResponse> {
    require_admin(&request, false)?;
    let change = change.into_inner();
    let server = change.ntp_server.trim();
    let server = if server.is_empty() {
        None
    } else if valid_server(server) {
        Some(server.to_owned())
    } else {
        return Err(error::ErrorBadRequest("Enter a hostname or IP address"));
    };

    web::block(move || -> Result<_> {
        let _lock = CONFIG_LOCK.lock().expect("NTP configuration lock poisoned");
        ensure!(
            Path::new(DEFAULT_SOURCES).is_file(),
            "firmware NTP source is missing"
        );
        apply_sources(Path::new(SOURCES), server.as_deref(), reload_sources)?;
        Ok(server)
    })
    .await
    .map_err(error::ErrorInternalServerError)?
    .map(TimeStatus::response)
    .map_err(|e| {
        tracing::error!("NTP configuration failed: {e:#}");
        error::ErrorInternalServerError("Could not apply NTP settings")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_hosts_and_ips_only() {
        for server in [
            "ntp.example.org",
            "ntp",
            "ntp.example.org.",
            "192.0.2.1",
            "2001:db8::1",
        ] {
            assert!(valid_server(server), "{server}");
        }
        for server in [
            "",
            "-ntp",
            "ntp..org",
            "https://example.org",
            "ntp iburst",
            "ntp\nmakestep 1 -1",
            "host:123",
        ] {
            assert!(!valid_server(server), "{server}");
        }
    }

    #[test]
    fn restores_previous_source_when_reload_fails() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bmc.sources");
        let reloads = std::cell::Cell::new(0);
        let successful_reload = || Ok(());
        apply_sources(&path, Some("old.example.org"), successful_reload).unwrap();
        let result = apply_sources(&path, Some("new.example.org"), || {
            reloads.set(reloads.get() + 1);
            if reloads.get() == 1 {
                anyhow::bail!("reload failed");
            }
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(reloads.get(), 2);
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "server old.example.org iburst\n"
        );
        apply_sources(&path, None, successful_reload).unwrap();
        assert!(!path.exists());
    }
}
