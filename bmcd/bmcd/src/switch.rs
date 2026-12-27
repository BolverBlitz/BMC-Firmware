// SPDX-License-Identifier: Apache-2.0
//! Limited, typed interface to the TP2 DSA switch configuration. Only handle the
//! factory bridge or complete profiles written by this implementation.
use crate::api::users::{rights, Rights};
use actix_web::{web, HttpResponse};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs, io,
    os::unix::{fs::DirBuilderExt, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
};
pub(crate) mod links;
mod metrics;
mod qos;
pub(crate) use metrics::start_sampler;

const PORTS: [&str; 6] = ["node1", "node2", "node3", "node4", "ge0", "ge1"];
const CONF: &str = "/etc/tp2/network.conf";
const DIR: &str = "/run/tp2-web-switch";
const HEADER: &str = "# TP2-Web v1 ";
const WORKER: &str = include_str!("switch.sh");

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Port {
    native: u16,
    tags: Vec<u16>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
enum Bond {
    #[serde(rename = "802.3ad")]
    Lacp,
    #[serde(rename = "balance-xor")]
    StaticLag,
    #[serde(rename = "active-backup")]
    Backup,
}
impl Bond {
    fn mode(self) -> &'static str {
        match self {
            Self::Lacp => "802.3ad",
            Self::StaticLag => "balance-xor",
            Self::Backup => "active-backup",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Profile {
    enabled: bool,
    ports: [Port; 6],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bond: Option<Bond>,
    // Omit all-auto so existing v1 profiles still match their exact INI bytes.
    #[serde(default, skip_serializing_if = "all_auto")]
    speeds: [Option<u16>; 6],
}

fn all_auto(speeds: &[Option<u16>; 6]) -> bool {
    speeds.iter().all(Option::is_none)
}

impl Profile {
    fn flat() -> Self {
        Self {
            enabled: false,
            bond: None,
            speeds: [None; 6],
            ports: std::array::from_fn(|_| Port {
                native: 1,
                tags: vec![],
            }),
        }
    }
    fn valid(&self) -> bool {
        if !self
            .speeds
            .iter()
            .all(|s| matches!(s, None | Some(10 | 100 | 1000)))
            || (matches!(self.bond, Some(Bond::Lacp | Bond::StaticLag))
                && self.speeds[4] != self.speeds[5])
        {
            return false;
        }
        if self.bond.is_some() && self.ports[4] != self.ports[5] {
            return false;
        }
        if !self.enabled {
            return self.ports == Self::flat().ports;
        }
        if self.split_uplinks() && self.ports[4].tags.contains(&self.ports[5].native) {
            return false;
        }
        self.ports.iter().enumerate().all(|(i, p)| {
            (1..=4094).contains(&p.native)
                && (i < 4 || p.native == 1 || (i == 5 && p.tags.is_empty()))
                && p.tags.len() <= 32
                && p.tags.iter().enumerate().all(|(k, vid)| {
                    (1..=4094).contains(vid) && *vid != p.native && !p.tags[..k].contains(vid)
                })
        })
    }
    fn may_change_to(&self, next: &Self, rights: Rights) -> bool {
        rights.network
            || (self.enabled == next.enabled
                && self.bond == next.bond
                && (0..PORTS.len()).all(|i| {
                    rights.can_configure(i)
                        || (self.ports[i] == next.ports[i] && self.speeds[i] == next.speeds[i])
                }))
    }

    fn split_uplinks(&self) -> bool {
        self.enabled && self.bond.is_none() && self.ports[5].native != 1
    }
    fn ini(&self) -> String {
        let mut s = format!(
            "{HEADER}{}\n[bridge]\nip=dhcp\nvlan_filtering={}\n[bond]\nenabled={}\n",
            serde_json::to_string(self).unwrap(),
            u8::from(self.enabled),
            u8::from(self.bond.is_some())
        );
        if let Some(bond) = self.bond {
            s += &format!("mode={}\n", bond.mode());
            if bond == Bond::Backup {
                s += "primary=ge0\nprimary_reselect=failure\n";
            }
        }
        if self.enabled {
            for (name, p) in PORTS.iter().zip(&self.ports) {
                let name = match (self.bond, *name) {
                    (Some(_), "ge0") => "bond0",
                    (Some(_), "ge1") => continue,
                    _ => name,
                };
                s += &format!("[port.{name}]\n");
                if p.tags.is_empty() {
                    s += &format!("mode=access\nvlan={}\n", p.native);
                } else {
                    let tags = p
                        .tags
                        .iter()
                        .map(u16::to_string)
                        .collect::<Vec<_>>()
                        .join(",");
                    s += &format!("mode=trunk\nnative={}\nvlans={tags}\n", p.native);
                }
            }
        }
        s
    }
    fn parse(s: &str) -> Option<Self> {
        let data = s.lines().next()?.strip_prefix(HEADER)?;
        let conf: Self = serde_json::from_str(data).ok()?;
        (conf.valid() && conf.ini() == s).then_some(conf)
    }
}

fn read(path: impl AsRef<Path>) -> String {
    fs::read_to_string(path)
        .unwrap_or_default()
        .trim()
        .to_owned()
}

fn saved() -> Option<Profile> {
    match fs::read_to_string(CONF) {
        Ok(s) => Profile::parse(&s),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(Profile::flat()),
        _ => None,
    }
}

fn unused_bond(bond: &Path) -> bool {
    // The bonding driver creates an unused bond0 on this board at boot.
    !bond.exists()
        || (read(bond.join("operstate")) == "down"
            && !bond.join("master").exists()
            && fs::read_to_string(bond.join("bonding/slaves")).is_ok_and(|s| s.trim().is_empty())
            && u32::from_str_radix(read(bond.join("flags")).trim_start_matches("0x"), 16)
                .is_ok_and(|flags| flags & 1 == 0))
}

fn bonding_supported() -> bool {
    [
        "/sys/class/net/bonding_masters",
        "/etc/network/tp2-bond-up.sh",
        "/etc/network/tp2-bond-wait-lacp.sh",
    ]
    .iter()
    .all(|p| Path::new(p).exists())
}

fn static_lag_supported() -> bool {
    // The standalone Web UI overlay can run on a rootfs with older boot scripts.
    fs::read_to_string("/etc/network/tp2-net-config.sh").is_ok_and(|script| {
        script
            .lines()
            .any(|line| line == "# Web UI bond mode: balance-xor")
    })
}

fn split_uplinks_supported() -> bool {
    fs::read_to_string("/etc/network/tp2-net-config.sh").is_ok_and(|script| {
        script
            .lines()
            .any(|line| line == "# Web UI VLAN mode: split-uplinks")
    })
}

fn master(port: &str, expected: &str) -> bool {
    fs::read_link(format!("/sys/class/net/{port}/master"))
        .is_ok_and(|path| path.ends_with(expected))
}
fn editable(current: &Profile) -> bool {
    let bond = Path::new("/sys/class/net/bond0");
    let matches = match current.bond {
        None => unused_bond(bond),
        Some(mode) => {
            let slaves = read(bond.join("bonding/slaves"));
            bonding_supported()
                && master("bond0", "br0")
                && matches!(slaves.as_str(), "ge0 ge1" | "ge1 ge0")
                && read(bond.join("bonding/mode")).split_whitespace().next() == Some(mode.mode())
        }
    };
    matches
        && !Path::new("/etc/tp2/bridge-vlan.conf").exists()
        && Path::new("/usr/sbin/tp2-net-config").exists()
        && read("/sys/class/net/br0/bridge/vlan_filtering")
            == if current.enabled { "1" } else { "0" }
        && PORTS.iter().enumerate().all(|(i, p)| {
            master(
                p,
                if i >= 4 && current.bond.is_some() {
                    "bond0"
                } else {
                    "br0"
                },
            )
        })
}

fn status() -> Value {
    let conf = saved();
    let dir = Path::new(DIR);
    let links = PORTS.map(|name| {
        let base = Path::new("/sys/class/net").join(name);
        let link = read(base.join("carrier")) == "1";
        let speed = read(base.join("speed"))
            .parse::<u32>()
            .ok()
            .filter(|n| *n > 0 && link);
        json!({"name":name,"link":link,"speed":speed})
    });
    let candidate = fs::read_to_string(dir.join("new"))
        .ok()
        .and_then(|s| Profile::parse(&s));
    let bonding = bonding_supported();
    json!({"bonding":bonding, "staticLag":bonding && static_lag_supported(), "splitUplinks":split_uplinks_supported(), "linkSpeeds":true, "links":links, "editable":conf.as_ref().is_some_and(editable),
        "current":conf, "candidate":candidate, "busy":dir.exists(),
        "id":read(dir.join("id")), "seconds":read(dir.join("seconds")).parse::<u32>().unwrap_or(0),
        "failed":Path::new("/run/tp2-web-switch.failed").exists()})
}

// Trial requests distinguish an omitted field (legacy client) from six
// explicit nulls (reset every PHY). Stored v1 profiles keep their exact format.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrialProfile {
    enabled: bool,
    ports: [Port; 6],
    bond: Option<Bond>,
    #[serde(default, deserialize_with = "supplied_speeds")]
    speeds: Option<[Option<u16>; 6]>,
}

fn supplied_speeds<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<[Option<u16>; 6]>, D::Error> {
    // Only omission inherits. Reject a bare null or an incomplete array.
    <[Option<u16>; 6]>::deserialize(deserializer).map(Some)
}

impl TrialProfile {
    fn resolve(self, fallback: [Option<u16>; 6]) -> Profile {
        Profile {
            enabled: self.enabled,
            ports: self.ports,
            bond: self.bond,
            speeds: self.speeds.unwrap_or(fallback),
        }
    }
}

#[derive(Deserialize)]
struct Change {
    base: TrialProfile,
    next: TrialProfile,
}

impl Change {
    fn resolve(self, current: &Profile) -> io::Result<(Profile, Profile)> {
        // An omitted base only means "unknown" for layout-only requests.
        // A client writing speeds saw an all-auto base if it omitted them.
        let fallback = if self.next.speeds.is_none() {
            current.speeds
        } else {
            [None; 6]
        };
        let base = self.base.resolve(fallback);
        if &base != current {
            return Err(io::Error::other("configuration changed"));
        }
        let next = self.next.resolve(base.speeds);
        if !next.valid() || next == base {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        Ok((base, next))
    }
}

fn start(change: Change, rights: Rights) -> io::Result<()> {
    let _qos_guard = qos::LOCK.lock().map_err(|_| io::Error::other("QoS lock"))?;
    if qos::busy() {
        return Err(io::Error::other("QoS trial active"));
    }
    let dir = Path::new(DIR);
    fs::DirBuilder::new().mode(0o700).create(dir)?;
    let result = (|| {
        let current = saved().ok_or_else(|| io::Error::other("unmanaged configuration"))?;
        let (base, next) = change.resolve(&current)?;
        if !base.may_change_to(&next, rights) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if !editable(&base)
            || (next.bond.is_some() && !bonding_supported())
            || (next.bond == Some(Bond::StaticLag) && !static_lag_supported())
            || (next.split_uplinks() && !split_uplinks_supported())
        {
            return Err(io::Error::other("configuration changed or unmanaged"));
        }
        fs::write(dir.join("id"), hex::encode(rand::random::<[u8; 16]>()))?;
        fs::write(dir.join("new"), next.ini())?;
        fs::write(dir.join("old"), base.ini())?;
        let mut flat = Profile::flat();
        flat.enabled = true;
        fs::write(dir.join("flat"), flat.ini())?;
        flat.bond = Some(Bond::Backup);
        fs::write(dir.join("bondflat"), flat.ini())?;
        // The independent worker must be able to restore the PHYs even if bmcd restarts.
        let links_only =
            base.bond == next.bond && base.enabled == next.enabled && base.ports == next.ports;
        let link_worker = if base.speeds != next.speeds {
            std::env::current_exe()?
        } else {
            Default::default()
        };
        // The global post-up hook flushes every VLAN, including GE0/GE1.
        // A delegated trial and its rollback must only touch changed node ports.
        let node_vlans = (0..4)
            .filter(|&i| !rights.network && base.ports[i] != next.ports[i])
            .map(|i| PORTS[i])
            .collect::<Vec<_>>()
            .join(" ");
        let mut child = Command::new("/bin/sh")
            .args(["-c", WORKER])
            .env("TP2_NODE_VLANS", node_vlans)
            .env("TP2_LINK_WORKER", link_worker)
            .env("TP2_LINKS_ONLY", if links_only { "1" } else { "0" })
            .current_dir(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(dir);
    }
    result
}

async fn inspect() -> HttpResponse {
    HttpResponse::Ok()
        .insert_header(("Cache-Control", "no-store"))
        .json(status())
}

struct NetworkWrite(Rights);

impl actix_web::FromRequest for NetworkWrite {
    type Error = actix_web::Error;
    type Future = std::future::Ready<Result<Self, Self::Error>>;

    fn from_request(
        request: &actix_web::HttpRequest,
        _: &mut actix_web::dev::Payload,
    ) -> Self::Future {
        std::future::ready(rights(request).and_then(|r| {
            if r.network || r.nodes.iter().any(|n| n.network) {
                Ok(Self(r))
            } else {
                Err(actix_web::error::ErrorForbidden("Permission required"))
            }
        }))
    }
}

async fn trial(access: NetworkWrite, body: web::Json<Change>) -> HttpResponse {
    match start(body.into_inner(), access.0) {
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => HttpResponse::Forbidden().finish(),
        Ok(()) => HttpResponse::Accepted().json(status()),
        Err(e) if e.kind() == io::ErrorKind::InvalidInput => HttpResponse::BadRequest().finish(),
        Err(_) => HttpResponse::Conflict().finish(),
    }
}

#[derive(Deserialize)]
struct Decision {
    id: String,
    keep: bool,
}

async fn decide(access: NetworkWrite, body: web::Json<Decision>) -> HttpResponse {
    // Prevent start() from reusing the worker directory between the ID check and decision.
    let Ok(_guard) = qos::LOCK.lock() else {
        return HttpResponse::ServiceUnavailable().finish();
    };
    let dir = Path::new(DIR);
    if body.id.len() != 32
        || body.id != read(dir.join("id"))
        || read(dir.join("seconds")).parse::<u32>().unwrap_or(0) < 2
    {
        return HttpResponse::Conflict().finish();
    }
    if !access.0.network {
        let load = |name| {
            fs::read_to_string(dir.join(name))
                .ok()
                .and_then(|s| Profile::parse(&s))
        };
        let (Some(old), Some(new)) = (load("old"), load("new")) else {
            return HttpResponse::Conflict().finish();
        };
        if !old.may_change_to(&new, access.0) {
            return HttpResponse::Forbidden().finish();
        }
    }
    let action = if body.keep { "keep" } else { "undo" };
    if fs::hard_link(dir.join(action), dir.join("decision")).is_err() {
        return HttpResponse::Conflict().finish();
    }
    HttpResponse::Accepted().finish()
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.service(
        web::scope("/switch")
            .app_data(web::JsonConfig::default().limit(8192))
            .route("", web::get().to(inspect))
            .route("/metrics", web::get().to(metrics::counters))
            .route("/macs", web::get().to(metrics::macs))
            .route("/qos", web::get().to(qos::get))
            .route("/qos", web::post().to(qos::post))
            .route("/trial", web::post().to(trial))
            .route("/decide", web::post().to(decide)),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[actix_web::test]
    async fn switch_writes_check_network_before_processing_body() {
        use crate::{
            api::users::{Rights, UserAccounts},
            authentication::authentication_service::ApiPrincipal,
        };
        use actix_web::{http::StatusCode, test, App, HttpMessage};
        let (accounts, update) = UserAccounts::for_test("ops", Rights::default());
        let app = test::init_service(App::new().app_data(accounts).configure(routes)).await;
        for path in ["/switch/qos", "/switch/trial", "/switch/decide"] {
            for network in [false, true] {
                update(Rights {
                    network,
                    ..Rights::default()
                });
                let req = test::TestRequest::post()
                    .uri(path)
                    .set_json(serde_json::json!({}))
                    .to_request();
                req.extensions_mut()
                    .insert(ApiPrincipal::User("ops".into()));
                let response = test::call_service(&app, req).await;
                assert_eq!(
                    response.status(),
                    if network {
                        StatusCode::BAD_REQUEST
                    } else {
                        StatusCode::FORBIDDEN
                    }
                );
            }
        }
    }

    #[test]
    fn delegated_network_only_covers_the_selected_node() {
        let mut rights = Rights::default();
        rights.nodes[2].network = true;
        let mut base = Profile::flat();
        base.enabled = true;
        for i in 0..6 {
            let mut next = base.clone();
            next.ports[i].tags.push(33);
            assert_eq!(base.may_change_to(&next, rights), i == 2);
            next = base.clone();
            next.speeds[i] = Some(100);
            next.ports[2].native = 10;
            assert_eq!(base.may_change_to(&next, rights), i == 2);
        }
        assert!(!base.may_change_to(&Profile::flat(), rights));
        let mut next = base.clone();
        next.bond = Some(Bond::Backup);
        assert!(!base.may_change_to(&next, rights));
    }

    #[test]
    fn scoped_vlan_worker_applies_and_restores_only_selected_ports() {
        let dir = tempfile::tempdir().unwrap();
        let mut old = Profile::flat();
        old.enabled = true;
        let mut new = old.clone();
        new.ports[2] = Port {
            native: 20,
            tags: vec![30, 40],
        };
        fs::write(dir.path().join("old"), old.ini()).unwrap();
        fs::write(dir.path().join("new"), new.ini()).unwrap();
        let worker = WORKER.split_once("node_vlans() {").unwrap().1;
        let function = worker.split_once("run_profile() {").unwrap().0;
        let script = format!(
            r#"set -eu
            bridge() {{
                if [ "$2" = show ]; then
                    printf 'port vlan-id\nnode3  1 PVID Egress Untagged\n    99\n'
                else
                    echo "$@"
                fi
            }}
            node_vlans() {{{function}
            node_vlans new
            node_vlans old"#
        );
        let output = Command::new("/bin/sh")
            .args(["-c", &script])
            .current_dir(dir.path())
            .env("TP2_NODE_VLANS", "node3")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            String::from_utf8(output.stdout).unwrap().lines().collect::<Vec<_>>(),
            [
                "vlan del dev node3 vid 1",
                "vlan del dev node3 vid 99",
                "vlan add dev node3 vid 20 pvid untagged",
                "vlan add dev node3 vid 30",
                "vlan add dev node3 vid 40",
                "vlan del dev node3 vid 1",
                "vlan del dev node3 vid 99",
                "vlan add dev node3 vid 1 pvid untagged",
            ]
        );
    }

    #[test]
    fn layout_only_trials_inherit_speeds_without_weakening_the_base_check() {
        let flat = Profile::flat();
        let mut current = flat.clone();
        current.speeds[4] = Some(100);
        let mut vlan = flat.clone();
        vlan.enabled = true;
        vlan.ports[0].native = 20;
        let request = |base: &Profile, next: &Profile| {
            serde_json::from_value::<Change>(json!({"base":base, "next":next})).unwrap()
        };
        for base in [&flat, &current] {
            let (old, next) = request(base, &vlan).resolve(&current).unwrap();
            assert_eq!(old, current);
            assert_eq!(next.speeds, current.speeds);
            assert_eq!(next.ports, vlan.ports);
            assert_eq!(Profile::parse(&next.ini()), Some(next));
        }
        let mut stale = current.clone();
        stale.speeds[4] = Some(10);
        assert!(request(&stale, &vlan).resolve(&current).is_err());
        assert!(request(&flat, &stale).resolve(&current).is_err());
        assert!(request(&vlan, &flat).resolve(&current).is_err());
        assert!(request(&flat, &flat).resolve(&current).is_err());
        for bond in [Bond::Lacp, Bond::StaticLag] {
            vlan.bond = Some(bond);
            assert_eq!(
                request(&flat, &vlan).resolve(&current).unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
        }
    }

    #[test]
    fn explicit_speed_arrays_can_set_and_clear_the_last_override() {
        let flat = Profile::flat();
        let mut limited = flat.clone();
        limited.speeds[0] = Some(100);
        let request: Change = serde_json::from_value(json!({"base":flat,"next":limited})).unwrap();
        assert_eq!(request.resolve(&flat).unwrap().1, limited);
        let mut body = json!({"base":limited,"next":flat});
        body["next"]["speeds"] = json!([null, null, null, null, null, null]);
        let reset: Change = serde_json::from_value(body.clone()).unwrap();
        let (old, next) = reset.resolve(&limited).unwrap();
        assert_eq!(old, limited);
        assert_eq!(next.ini(), flat.ini());
        assert!(!next.ini().contains("speeds"));
        for invalid in [
            json!(null),
            json!([]),
            json!([100]),
            json!(vec![None::<u16>; 7]),
        ] {
            body["next"]["speeds"] = invalid;
            assert!(serde_json::from_value::<Change>(body.clone()).is_err());
        }
    }

    #[test]
    fn link_speeds_are_independent_of_vlan_filtering() {
        let mut p = Profile::flat();
        assert!(!p.ini().contains("speeds"));
        p.speeds = [Some(10), Some(100), Some(1000), None, Some(100), None];
        for enabled in [false, true] {
            p.enabled = enabled;
            assert_eq!(Profile::parse(&p.ini()), Some(p.clone()));
            assert_eq!(
                serde_json::to_value(&p).unwrap()["speeds"],
                json!([10, 100, 1000, null, 100, null])
            );
        }
        p.bond = Some(Bond::Backup);
        assert!(p.valid());
        for mode in [Bond::Lacp, Bond::StaticLag] {
            p.bond = Some(mode);
            assert!(!p.valid());
        }
        p.speeds[5] = p.speeds[4];
        assert!(p.valid());
        for invalid in [0, 11, 2500] {
            p.speeds[0] = Some(invalid);
            assert!(!p.valid());
            assert!(Profile::parse(&p.ini()).is_none());
        }
    }

    #[test]
    fn bond_profiles() {
        let mut p = Profile::flat();
        assert!(!serde_json::to_string(&p).unwrap().contains("bond"));
        for mode in [Bond::Backup, Bond::Lacp, Bond::StaticLag] {
            p.bond = Some(mode);
            p.enabled = false;
            p.ports = Profile::flat().ports;
            assert_eq!(Profile::parse(&p.ini()), Some(p.clone()));
            assert!(p
                .ini()
                .contains(&format!("[bond]\nenabled=1\nmode={}\n", mode.mode())));
            p.enabled = true;
            p.ports[4].tags.push(13);
            assert!(!p.valid());
            p.ports[5].tags.push(13);
            assert_eq!(Profile::parse(&p.ini()), Some(p.clone()));
            assert!(p.ini().contains("[port.bond0]"));
            assert!(!p.ini().contains("[port.ge"));
            assert!(serde_json::from_str::<Profile>(
                &serde_json::to_string(&p)
                    .unwrap()
                    .replace(mode.mode(), "balance-rr")
            )
            .is_err());
        }
    }
    #[test]
    fn ignore_only_an_unconfigured_bond() {
        let d = tempfile::tempdir().unwrap();
        let bond = d.path().join("bond0");
        assert!(unused_bond(&bond));
        fs::create_dir_all(bond.join("bonding")).unwrap();
        assert!(!unused_bond(&bond));
        fs::write(bond.join("operstate"), "down\n").unwrap();
        fs::write(bond.join("flags"), "0x1402\n").unwrap();
        fs::write(bond.join("bonding/slaves"), "\n").unwrap();
        assert!(unused_bond(&bond));
        fs::write(bond.join("flags"), "0x1403\n").unwrap();
        assert!(!unused_bond(&bond));
        fs::write(bond.join("flags"), "0x1402\n").unwrap();
        fs::write(bond.join("bonding/slaves"), "ge0 ge1\n").unwrap();
        assert!(!unused_bond(&bond));
    }
    #[test]
    fn config_roundtrip_and_external_changes() {
        let mut c = Profile::flat();
        for enabled in [false, true] {
            c.enabled = enabled;
            if enabled {
                c.ports[0].native = 20;
                c.ports[4].tags = vec![20, 30];
            }
            assert_eq!(Profile::parse(&c.ini()), Some(c.clone()));
            assert!(Profile::parse(&(c.ini() + "[bond]\nenabled=1\n")).is_none());
        }
        assert!(c
            .ini()
            .contains("[port.ge0]\nmode=trunk\nnative=1\nvlans=20,30\n"));
        assert!(c.ini().contains("[port.node1]\nmode=access\nvlan=20\n"));
    }
    #[test]
    fn invalid_ids_duplicate_tags_uplink_and_fixed_ports() {
        let mut c = Profile::flat();
        c.enabled = true;
        for tags in [vec![0], vec![4095], vec![1], vec![9, 9], (2..35).collect()] {
            c.ports[3].tags = tags;
            assert!(!c.valid());
        }
        c.ports[3].tags = vec![4094];
        assert!(c.valid());
        c.ports[4].native = 20;
        assert!(!c.valid());
        assert!(serde_json::from_str::<Profile>(r#"{"enabled":true,"ports":[]}"#).is_err());
    }

    #[test]
    fn split_uplinks_keep_the_secondary_vlan_off_ge0() {
        let mut p = Profile::flat();
        p.enabled = true;
        for i in [2, 3, 5] {
            p.ports[i].native = 30;
        }
        assert!(p.split_uplinks());
        assert!(p.ini().contains("[port.ge1]\nmode=access\nvlan=30\n"));
        assert_eq!(Profile::parse(&p.ini()), Some(p.clone()));
        p.ports[4].tags.push(30);
        assert!(!p.valid());
        p.ports[4].tags.clear();
        p.ports[5].tags.push(40);
        assert!(!p.valid());
        p.ports[5].tags.clear();
        p.bond = Some(Bond::Lacp);
        assert!(!p.valid());
    }
}
