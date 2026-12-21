// SPDX-License-Identifier: Apache-2.0
//! Optional RTL8370MB QoS control surface.
//! The kernel endpoint is deliberately capability-detected. Older images return
//! `supported: false` and never accept a synthetic configuration.
use actix_web::{web, HttpResponse};
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path, sync::Mutex};

const DEV: &str = "/sys/bus/platform/devices/switch@smi/tp2_qos";
const PERSIST: &str = "/etc/tp2/qos.conf";
const PORTS: [&str; 6] = ["node1", "node2", "node3", "node4", "ge0", "ge1"];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct QosPort {
    pub name: String,
    pub ingress: u32,
    pub egress: u32,
    pub priority: u8,
}
#[derive(Clone, Debug, Serialize)]
struct QosState {
    supported: bool,
    ports: Vec<QosPort>,
    pending: bool,
    seconds: u32,
    id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct QosRequest {
    action: String,
    #[serde(default)]
    ports: Vec<QosPort>,
    #[serde(default)]
    id: String,
}

fn defaults() -> Vec<QosPort> {
    PORTS
        .iter()
        .map(|name| QosPort {
            name: (*name).into(),
            ingress: 0,
            egress: 0,
            priority: 0,
        })
        .collect()
}
fn valid(ports: &[QosPort]) -> bool {
    ports.len() == 6
        && ports.iter().enumerate().all(|(i, p)| {
            p.name == PORTS[i]
                && p.ingress <= 1_000_000
                && p.egress <= 1_000_000
                && p.ingress % 8 == 0
                && p.egress % 8 == 0
                && p.priority <= 7
        })
}
fn parse(text: &str) -> Option<(bool, u32, u32, Vec<QosPort>)> {
    let mut lines = text.lines();
    let head = lines.next()?.split_whitespace().collect::<Vec<_>>();
    let (pending, seconds, id) = match head.as_slice() {
        ["idle"] => (false, 0, 0),
        ["pending", s, id] => (
            true,
            s.parse().ok()?,
            id.parse().ok().filter(|id| *id != 0)?,
        ),
        _ => return None,
    };
    let mut ports = Vec::new();
    for line in lines {
        let x = line.split_whitespace().collect::<Vec<_>>();
        if x.len() != 4 {
            return None;
        }
        ports.push(QosPort {
            name: x[0].into(),
            ingress: x[1].parse().ok()?,
            egress: x[2].parse().ok()?,
            priority: x[3].parse().ok()?,
        });
    }
    (ports.len() == 6 && valid(&ports)).then_some((pending, seconds, id, ports))
}
fn state() -> Option<QosState> {
    let dev = Path::new(DEV);
    if !dev.exists() {
        return None;
    }
    let (pending, seconds, id, ports) = parse(&fs::read_to_string(dev).ok()?)?;
    Some(QosState {
        supported: true,
        ports,
        pending,
        seconds,
        id: if pending {
            id.to_string()
        } else {
            String::new()
        },
    })
}
fn write_device(s: &str) -> io::Result<()> {
    fs::write(DEV, s)
}
fn encode(ports: &[QosPort]) -> String {
    ports
        .iter()
        .map(|p| format!("{} {} {} {}\n", p.name, p.ingress, p.egress, p.priority))
        .collect()
}

pub(super) static LOCK: Mutex<()> = Mutex::new(());
pub(super) fn busy() -> bool {
    Path::new(DEV).exists() && state().is_none_or(|s| s.pending)
}
pub(super) async fn get() -> HttpResponse {
    let mut res = HttpResponse::Ok();
    res.insert_header(("Cache-Control", "no-store"));
    if !Path::new(DEV).exists() {
        return res.json(QosState {
            supported: false,
            ports: defaults(),
            pending: false,
            seconds: 0,
            id: String::new(),
        });
    }
    match state() {
        Some(s) => res.json(s),
        None => HttpResponse::ServiceUnavailable().finish(),
    }
}
fn apply(request: QosRequest) -> Result<QosState, u16> {
    let _guard = LOCK.lock().map_err(|_| 503u16)?;
    if !Path::new(DEV).exists() {
        return Err(501);
    }
    let current = state().ok_or(503u16)?;
    match request.action.as_str() {
        "test" if valid(&request.ports) => {
            if current.pending || Path::new(super::DIR).exists() {
                return Err(409);
            }
            write_device(&encode(&request.ports)).map_err(|_| 409u16)?;
        }
        "confirm" | "revert" if current.pending && current.id == request.id => {
            let confirm = request.action == "confirm";
            let tmp = format!("{PERSIST}.new-{}", current.id);
            if confirm {
                fs::create_dir_all("/etc/tp2").map_err(|_| 500u16)?;
                fs::write(&tmp, encode(&current.ports)).map_err(|_| 500u16)?;
            }
            if write_device(&format!("{} {}\n", request.action, current.id)).is_err() {
                if confirm {
                    let _ = fs::remove_file(tmp);
                }
                return Err(409);
            }
            if confirm && fs::rename(&tmp, PERSIST).is_err() {
                let _ = fs::remove_file(tmp);
                return Err(500);
            }
        }
        _ => return Err(400),
    }
    state().ok_or(503)
}
pub(super) async fn post(body: web::Json<QosRequest>) -> HttpResponse {
    let request = body.into_inner();
    match web::block(move || apply(request)).await {
        Ok(Ok(s)) => HttpResponse::Ok().json(s),
        Ok(Err(code)) => {
            HttpResponse::build(actix_web::http::StatusCode::from_u16(code).unwrap()).finish()
        }
        Err(_) => HttpResponse::InternalServerError().finish(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_exact_pending_header_and_six_ports() {
        let s = "pending 119 42\nnode1 8 16 1\nnode2 0 0 2\nnode3 0 0 3\nnode4 0 0 4\nge0 1000000 8 5\nge1 0 0 7\n";
        let (p, sec, id, ports) = parse(s).unwrap();
        assert!(p && sec == 119 && id == 42 && ports.len() == 6);
        assert!(parse("pending 119 0\n").is_none());
        assert!(parse("idle\nnode1 0 0 0\n").is_none());
    }
    #[test]
    fn rejects_bad_limits_and_order() {
        assert!(!valid(&[QosPort {
            name: "node1".into(),
            ingress: 7,
            egress: 0,
            priority: 0
        }]));
        assert!(parse(
            "idle\nnode2 0 0 0\nnode1 0 0 0\nnode3 0 0 0\nnode4 0 0 0\nge0 0 0 0\nge1 0 0 0\n"
        )
        .is_none());
    }
}
