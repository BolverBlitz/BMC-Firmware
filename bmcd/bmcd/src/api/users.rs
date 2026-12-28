use crate::authentication::{
    authentication_service::{require_admin, ApiPrincipal, BUILTIN_USER, REQUIRE_LOCAL_AUTH},
    linux_authenticator::{password_enabled, password_entries, LinuxAuthenticator},
};
use actix_web::{error, web, Error, HttpMessage, HttpRequest, HttpResponse};
use anyhow::{anyhow, Context};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Stdio},
    sync::Mutex,
};

const MANAGED_ACCOUNT: &str = "BMC-managed user";
const MANAGERS: &str = "/etc/bmcd/user-managers.json";
const KEY_DIR: &str = "/etc/ssh/bmc-authorized-keys";
const BUSYBOX: &str = "/bin/busybox";
const MAX_KEYS: usize = 16;
const MAX_KEY_BYTES: usize = 8192;
const MANAGE_SSH_KEYS: bool = !cfg!(feature = "password-only");

const GRANTS: &str = "/etc/bmcd/user-permissions.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NodeRights {
    pub power: bool,
    // Keep the persisted/API key for existing grants. It covers both UART directions.
    pub terminal_read: bool,
    pub network: bool,
}

fn no_node_grants(nodes: &[NodeRights; 4]) -> bool {
    *nodes == [NodeRights::default(); 4]
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Rights {
    pub node_firmware: bool,
    pub node_power: bool,
    pub node_terminal: bool,
    pub network: bool,
    #[serde(default, skip_serializing_if = "no_node_grants")]
    pub nodes: [NodeRights; 4],
}

impl Rights {
    const ALL: Self = Self {
        node_firmware: true,
        node_power: true,
        node_terminal: true,
        network: true,
        nodes: [NodeRights {
            power: false,
            terminal_read: false,
            network: false,
        }; 4],
    };

    pub fn can_power(self, mask: u8) -> bool {
        self.node_power
            || (mask != 0
                && self
                    .nodes
                    .iter()
                    .enumerate()
                    .all(|(i, n)| mask & (1 << i) == 0 || n.power))
    }

    pub fn can_use_terminal(self, node: crate::hal::NodeId) -> bool {
        self.node_terminal || self.nodes[node as usize].terminal_read
    }

    // A switch port grant applies to the switch only.
    pub fn can_view_node(self, node: crate::hal::NodeId) -> bool {
        self.node_firmware || self.can_power(node.to_bitfield()) || self.can_use_terminal(node)
    }

    pub fn can_configure(self, port: usize) -> bool {
        self.network || self.nodes.get(port).is_some_and(|n| n.network)
    }

    fn includes(self, other: Self) -> bool {
        (!other.node_firmware || self.node_firmware)
            && (!other.node_power || self.node_power)
            && (!other.node_terminal || self.node_terminal)
            && (!other.network || self.network)
            && other.nodes.iter().enumerate().all(|(i, n)| {
                (!n.power || self.node_power || self.nodes[i].power)
                    && (!n.terminal_read || self.node_terminal || self.nodes[i].terminal_read)
                    && (!n.network || self.can_configure(i))
            })
    }
}

type Grants = BTreeMap<String, Rights>;
type GrantUpdates = tokio::sync::watch::Sender<Grants>;

fn save_json(path: &str, data: &impl Serialize) -> Result<(), AccountError> {
    let dir = Path::new(path)
        .parent()
        .context("missing grant directory")?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, data).context("encode grants")?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|e| e.error)?;
    File::open(dir)?.sync_all()?;
    Ok(())
}

// Snapshot pre-upgrade accounts once. An absent name subsequently means no rights.
fn load_grants(path: &str, passwd: &str, shadow: &str) -> Result<Grants, AccountError> {
    match fs::read(path) {
        Ok(data) => Ok(serde_json::from_slice(&data).context("read user permissions")?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let grants = passwd
                .lines()
                .filter_map(managed_account)
                .map(|(name, _)| name)
                .chain(
                    password_entries(shadow)
                        .filter(|(_, hash)| password_enabled(hash))
                        .map(|(name, _)| name),
                )
                .filter(|name| !matches!(*name, "root" | BUILTIN_USER))
                .map(|name| (name.to_owned(), Rights::ALL))
                .collect::<Grants>();
            save_json(path, &grants)?;
            Ok(grants)
        }
        Err(e) => Err(e.into()),
    }
}

pub struct UserAccounts {
    lock: Mutex<()>,
    grants: Option<GrantUpdates>,
}

impl UserAccounts {
    #[cfg(test)]
    pub(crate) fn for_test(name: &str, rights: Rights) -> (web::Data<Self>, impl Fn(Rights)) {
        let grants = GrantUpdates::new(Grants::from([(name.to_owned(), rights)]));
        let accounts = web::Data::new(Self {
            lock: Mutex::new(()),
            grants: Some(grants.clone()),
        });
        let name = name.to_owned();
        (accounts, move |new_rights| {
            grants.send_replace(Grants::from([(name.clone(), new_rights)]));
        })
    }

    pub fn new() -> Self {
        let load = || {
            load_grants(
                GRANTS,
                &fs::read_to_string("/etc/passwd")?,
                &fs::read_to_string("/etc/shadow")?,
            )
        };
        let grants = match load() {
            Ok(data) => Some(GrantUpdates::new(data)),
            Err(e) => {
                tracing::error!(%e, "Permissions unavailable, denying delegated access");
                None
            }
        };
        Self {
            lock: Mutex::new(()),
            grants,
        }
    }
}

fn grant_updates(request: &HttpRequest) -> Result<&GrantUpdates, Error> {
    request
        .app_data::<web::Data<UserAccounts>>()
        .and_then(|accounts| accounts.grants.as_ref())
        .ok_or_else(|| error::ErrorServiceUnavailable("User permissions unavailable"))
}

pub(crate) fn rights(request: &HttpRequest) -> Result<Rights, Error> {
    if require_admin(request, true).is_ok() {
        return Ok(Rights::ALL);
    }
    let principal = request.extensions();
    let Some(ApiPrincipal::User(name)) = principal.get::<ApiPrincipal>() else {
        return Err(error::ErrorUnauthorized("Sign in required"));
    };
    Ok(grant_updates(request)?
        .borrow()
        .get(name)
        .copied()
        .unwrap_or_default())
}

pub(crate) fn require(
    request: &HttpRequest,
    allowed: impl FnOnce(Rights) -> bool,
) -> Result<(), Error> {
    if allowed(rights(request)?) {
        Ok(())
    } else {
        Err(error::ErrorForbidden("Permission required"))
    }
}

// Subscribe before the first check, so a revocation during the handshake is observed.
pub(crate) fn terminal_access(
    request: &HttpRequest,
    node: crate::hal::NodeId,
) -> Result<impl std::future::Future<Output = ()> + 'static, Error> {
    let watch = if require_admin(request, true).is_ok() {
        None
    } else {
        let principal = request.extensions();
        let Some(ApiPrincipal::User(name)) = principal.get::<ApiPrincipal>() else {
            return Err(error::ErrorUnauthorized("Sign in required"));
        };
        Some((grant_updates(request)?.subscribe(), name.clone()))
    };
    require(request, |r| r.can_use_terminal(node))?;
    Ok(async move {
        if let Some((mut updates, name)) = watch {
            let _ = updates
                .wait_for(|map| !map.get(&name).is_some_and(|r| r.can_use_terminal(node)))
                .await;
        } else {
            std::future::pending::<()>().await;
        }
    })
}

async fn current_permissions(request: HttpRequest) -> Result<HttpResponse, Error> {
    #[derive(Serialize)]
    struct Current {
        #[serde(flatten)]
        rights: Rights,
        admin: bool,
    }
    Ok(HttpResponse::Ok()
        .insert_header(("Cache-Control", "no-store"))
        .json(Current {
            rights: rights(&request)?,
            admin: require_admin(&request, false).is_ok(),
        }))
}

#[derive(Serialize)]
struct User {
    username: String,
    builtin: bool,
    permissions: Rights,
    manage_users: bool,
    can_edit: bool,
    can_delegate: bool,
    password_enabled: bool,
    // null means the installed sshd does not use keys managed by bmcd.
    ssh_keys: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct NewUser {
    username: String,
    #[serde(default)]
    permissions: Rights,
    password: Option<String>,
    #[serde(default)]
    ssh_keys: Vec<String>,
    #[serde(default)]
    manage_users: bool,
}

#[derive(Deserialize)]
struct Permissions {
    manage_users: bool,
    permissions: Option<Rights>,
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
enum PasswordUpdate {
    Password { password: String },
    SshOnly,
}

#[derive(Deserialize)]
struct KeyUpdate {
    ssh_keys: Vec<String>,
}

pub fn routes(config: &mut web::ServiceConfig) {
    config.route("/permissions", web::get().to(current_permissions));
    config.service(
        web::scope("/users")
            .app_data(web::JsonConfig::default().limit(192 * 1024))
            .route("", web::get().to(list))
            .route("", web::post().to(create))
            .route("/{username}/password", web::put().to(set_password))
            .route("/{username}/permissions", web::put().to(set_permissions))
            .route("/{username}/ssh-keys", web::put().to(set_keys))
            .route("/{username}", web::delete().to(delete)),
    );
}

#[derive(Debug, thiserror::Error)]
enum AccountError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("User, group or home directory already exists")]
    Exists,
    #[error("BMC user not found")]
    NotFound,
    #[error("The built-in account requires password access and cannot be deleted")]
    Protected,
    #[error("User management permission required or target is protected")]
    Forbidden,
    #[error(transparent)]
    System(#[from] anyhow::Error),
}

impl From<io::Error> for AccountError {
    fn from(error: io::Error) -> Self {
        Self::System(error.into())
    }
}

fn api_error(error: AccountError) -> Error {
    match error {
        AccountError::Invalid(_) => error::ErrorBadRequest(error),
        AccountError::Exists => error::ErrorConflict(error),
        AccountError::NotFound => error::ErrorNotFound(error),
        AccountError::Protected | AccountError::Forbidden => error::ErrorForbidden(error),
        AccountError::System(error) => {
            tracing::error!(%error, "BMC user operation failed");
            error::ErrorInternalServerError("BMC account operation failed")
        }
    }
}

// Keep delegation separate from system administration and Linux groups.
// Always re-read grants while holding the same lock as the requested operation.
struct Access {
    admin: bool,
    managers: BTreeSet<String>,
    grants: GrantUpdates,
    actor_rights: Rights,
}

impl Access {
    fn load(grants: GrantUpdates, actor: &str) -> Result<Self, AccountError> {
        let managers = match fs::read(MANAGERS) {
            Ok(data) => serde_json::from_slice(&data).context("read user management grants")?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => BTreeSet::new(),
            Err(e) => return Err(e.into()),
        };
        let actor_rights = grants.borrow().get(actor).copied().unwrap_or_default();
        Ok(Self {
            admin: false,
            managers,
            grants,
            actor_rights,
        })
    }

    fn set_manager(&mut self, name: &str, enabled: bool) -> Result<(), AccountError> {
        let changed = if enabled {
            self.managers.insert(name.to_owned())
        } else {
            self.managers.remove(name)
        };
        if changed {
            save_json(MANAGERS, &self.managers)?;
        }
        Ok(())
    }

    fn permissions(&self, name: &str) -> Rights {
        if name == BUILTIN_USER {
            Rights::ALL
        } else {
            self.grants.borrow().get(name).copied().unwrap_or_default()
        }
    }

    fn set_rights(&self, name: &str, rights: Rights) -> Result<(), AccountError> {
        let mut grants = self.grants.borrow().clone();
        if rights == Rights::default() {
            if grants.remove(name).is_none() {
                return Ok(());
            }
        } else if grants.insert(name.to_owned(), rights) == Some(rights) {
            return Ok(());
        }
        save_json(GRANTS, &grants)?;
        self.grants.send_replace(grants);
        Ok(())
    }

    fn can_edit(&self, name: &str) -> bool {
        self.admin
            || (name != BUILTIN_USER
                && !self.managers.contains(name)
                && self.actor_rights.includes(self.permissions(name)))
    }

    fn editable_user(&self, name: &str) -> Result<User, AccountError> {
        if !self.can_edit(name) {
            return Err(AccountError::Forbidden);
        }
        get_user(self, name)
    }
}

async fn run<T: Send + 'static>(
    request: &HttpRequest,
    accounts: web::Data<UserAccounts>,
    operation: impl FnOnce(&mut Access) -> Result<T, AccountError> + Send + 'static,
) -> Result<T, Error> {
    let actor = match request.extensions().get::<ApiPrincipal>() {
        Some(ApiPrincipal::User(name)) => name.clone(),
        _ => return Err(error::ErrorUnauthorized("Sign in to manage users")),
    };
    let admin = require_admin(request, false).is_ok();
    web::block(move || {
        let _lock = accounts
            .lock
            .lock()
            .map_err(|_| anyhow!("Account lock poisoned"))?;
        let grants = accounts
            .grants
            .clone()
            .context("user permissions unavailable")?;
        let mut access = Access::load(grants, &actor)?;
        access.admin = admin;
        if !admin
            && (!access.managers.contains(&actor)
                || !fs::read_to_string("/etc/passwd")?
                    .lines()
                    .any(|line| managed_account(line) == Some((actor.as_str(), false))))
        {
            return Err(AccountError::Forbidden);
        }
        operation(&mut access)
    })
    .await
    .map_err(error::ErrorInternalServerError)?
    .map_err(api_error)
}

async fn list(
    request: HttpRequest,
    accounts: web::Data<UserAccounts>,
) -> Result<HttpResponse, Error> {
    let users = run(&request, accounts, |access| list_users(access)).await?;
    Ok(HttpResponse::Ok()
        .insert_header(("Cache-Control", "no-store"))
        .json(users))
}

async fn create(
    request: HttpRequest,
    accounts: web::Data<UserAccounts>,
    auth: web::Data<LinuxAuthenticator>,
    payload: web::Json<NewUser>,
) -> Result<HttpResponse, Error> {
    let result = run(&request, accounts, move |access| {
        create_user(access, payload.into_inner())
    })
    .await;
    refresh_after_change(result, &auth).await?;
    Ok(HttpResponse::Created().finish())
}

async fn set_permissions(
    request: HttpRequest,
    accounts: web::Data<UserAccounts>,
    username: web::Path<String>,
    payload: web::Json<Permissions>,
) -> Result<HttpResponse, Error> {
    require_admin(&request, false)?;
    run(&request, accounts, move |access| {
        let user = get_user(access, &username)?;
        if user.builtin {
            return Err(AccountError::Forbidden);
        }
        if let Some(rights) = payload.permissions {
            access.set_rights(&username, rights)?;
        }
        if let Err(error) = access.set_manager(&username, payload.manage_users) {
            access.set_rights(&username, user.permissions)?;
            return Err(error);
        }
        Ok(())
    })
    .await?;
    Ok(HttpResponse::NoContent().finish())
}

async fn set_password(
    request: HttpRequest,
    accounts: web::Data<UserAccounts>,
    auth: web::Data<LinuxAuthenticator>,
    username: web::Path<String>,
    payload: web::Json<PasswordUpdate>,
) -> Result<HttpResponse, Error> {
    let result = run(&request, accounts, move |access| {
        let user = access.editable_user(&username)?;
        let password = match payload.into_inner() {
            PasswordUpdate::Password { password } => Some(password),
            PasswordUpdate::SshOnly if user.builtin => return Err(AccountError::Protected),
            PasswordUpdate::SshOnly => None,
        };
        validate_password(
            password.as_deref(),
            user.ssh_keys.as_deref().unwrap_or_default(),
        )?;
        write_password(&username, password.as_deref())
    })
    .await;
    refresh_after_change(result, &auth).await?;
    Ok(HttpResponse::NoContent().finish())
}

async fn set_keys(
    request: HttpRequest,
    accounts: web::Data<UserAccounts>,
    username: web::Path<String>,
    payload: web::Json<KeyUpdate>,
) -> Result<HttpResponse, Error> {
    run(&request, accounts, move |access| {
        if !MANAGE_SSH_KEYS {
            return Err(AccountError::Invalid("SSH key management is disabled"));
        }
        let user = access.editable_user(&username)?;
        let keys = validate_keys(payload.into_inner().ssh_keys)?;
        if !user.password_enabled && keys.is_empty() {
            return Err(AccountError::Invalid(
                "An SSH-only user needs at least one SSH public key",
            ));
        }
        write_keys(&username, &keys)
    })
    .await?;
    Ok(HttpResponse::NoContent().finish())
}

async fn delete(
    request: HttpRequest,
    accounts: web::Data<UserAccounts>,
    auth: web::Data<LinuxAuthenticator>,
    username: web::Path<String>,
) -> Result<HttpResponse, Error> {
    let result = run(&request, accounts, move |access| {
        let user = access.editable_user(&username)?;
        if user.builtin {
            return Err(AccountError::Protected);
        }
        access.set_rights(&username, Rights::default())?;
        access.set_manager(&username, false)?;
        remove_user(&username)
    })
    .await;
    refresh_after_change(result, &auth).await?;
    Ok(HttpResponse::NoContent().finish())
}

async fn refresh_after_change(
    result: Result<(), Error>,
    auth: &LinuxAuthenticator,
) -> Result<(), Error> {
    result?;
    auth.refresh_passwords()
        .await
        .map_err(error::ErrorInternalServerError)
}

fn valid_username(name: &str) -> bool {
    name.len() <= 32
        && name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && name.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-')
        })
}

fn managed_account(line: &str) -> Option<(&str, bool)> {
    let fields: Vec<_> = line.split(':').collect();
    let [name, _, uid, _, comment, home, shell] = fields.as_slice() else {
        return None;
    };
    if !valid_username(name) || uid.parse::<u32>().ok()? == 0 {
        return None;
    }
    let builtin = *name == BUILTIN_USER;
    (builtin
        || (*comment == MANAGED_ACCOUNT && *home == format!("/home/{name}") && *shell == "/bin/sh"))
        .then_some((*name, builtin))
}

fn list_users(access: &Access) -> Result<Vec<User>, AccountError> {
    let passwd = fs::read_to_string("/etc/passwd")?;
    let shadow = fs::read_to_string("/etc/shadow")?;
    let passwords: std::collections::HashMap<_, _> = password_entries(&shadow).collect();
    let mut users = passwd
        .lines()
        .filter_map(managed_account)
        .map(|(name, builtin)| {
            Ok(User {
                username: name.to_owned(),
                builtin,
                permissions: access.permissions(name),
                manage_users: builtin || access.managers.contains(name),
                can_edit: access.can_edit(name),
                can_delegate: access.admin,
                password_enabled: passwords
                    .get(name)
                    .is_some_and(|hash| password_enabled(hash)),
                ssh_keys: MANAGE_SSH_KEYS.then(|| read_keys(name)).transpose()?,
            })
        })
        .collect::<Result<Vec<_>, AccountError>>()?;
    users.sort_by(|a, b| {
        b.builtin
            .cmp(&a.builtin)
            .then_with(|| a.username.cmp(&b.username))
    });
    Ok(users)
}

fn get_user(access: &Access, username: &str) -> Result<User, AccountError> {
    list_users(access)?
        .into_iter()
        .find(|user| user.username == username)
        .ok_or(AccountError::NotFound)
}

fn create_user(access: &mut Access, user: NewUser) -> Result<(), AccountError> {
    if (user.manage_users || user.permissions != Rights::default()) && !access.admin {
        return Err(AccountError::Forbidden);
    }
    let name = &user.username;
    if !valid_username(name) {
        return Err(AccountError::Invalid(
            "Use 1–32 lowercase letters, digits, underscores or hyphens, starting with a letter",
        ));
    }
    let keys = validate_keys(user.ssh_keys)?;
    validate_password(user.password.as_deref(), &keys)?;

    let home = format!("/home/{name}");
    let account_exists = |file| -> io::Result<bool> {
        Ok(fs::read_to_string(file)?
            .lines()
            .any(|line| line.split_once(':').is_some_and(|(entry, _)| entry == name)))
    };
    let exists = account_exists("/etc/passwd")? || account_exists("/etc/group")?;
    if exists || matches!(name.as_str(), "root" | BUILTIN_USER) {
        return Err(AccountError::Exists);
    }
    match fs::symlink_metadata(&home) {
        Ok(_) => return Err(AccountError::Exists),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }

    // Never inherit a stale role when a deleted name is reused.
    access.set_manager(name, false)?;
    access.set_rights(name, Rights::default())?;
    let mut setup = || -> Result<(), AccountError> {
        run_busybox(
            "adduser",
            &[
                "-D",
                "-g",
                MANAGED_ACCOUNT,
                "-s",
                "/bin/sh",
                "-h",
                &home,
                name,
            ],
            None,
        )?;
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(REQUIRE_LOCAL_AUTH)?
            .sync_all()?;
        File::open("/etc/bmcd")?.sync_all()?;
        if MANAGE_SSH_KEYS {
            write_keys(name, &keys)?;
        }
        write_password(name, user.password.as_deref())?;
        access.set_rights(name, user.permissions)?;
        access.set_manager(name, user.manage_users)
    };
    let result = setup();
    if result.is_err() && get_user(access, name).is_ok() {
        access.set_rights(name, Rights::default())?;
        access.set_manager(name, false)?;
        if let Err(error) = remove_user(name) {
            tracing::error!(%error, user = name, "Could not roll back account creation");
        }
    }
    result
}

fn remove_user(name: &str) -> Result<(), AccountError> {
    if MANAGE_SSH_KEYS {
        write_keys(name, &[])?;
    }
    run_busybox("deluser", &["--remove-home", name], None)
}

fn validate_password(password: Option<&str>, keys: &[String]) -> Result<(), AccountError> {
    match password {
        Some(value) if value.chars().count() < 12 || value.len() > 128 || value.chars().any(char::is_control) => {
            Err(AccountError::Invalid("Passwords need at least 12 characters and at most 128 bytes, without control characters"))
        }
        None if !MANAGE_SSH_KEYS => Err(AccountError::Invalid("A password is required")),
        None if keys.is_empty() => Err(AccountError::Invalid("An SSH-only user needs at least one SSH public key")),
        _ => Ok(()),
    }
}

fn write_password(name: &str, password: Option<&str>) -> Result<(), AccountError> {
    // On Linux, OpenSSH treats a leading '!' as an account lock. A '*'
    // disables password verification while allowing public-key authentication.
    let (args, value): (&[&str], _) = match password {
        Some(value) => (&["-c", "sha512"], value),
        None => (&["-e"], "*"),
    };
    run_busybox("chpasswd", args, Some(&format!("{name}:{value}\n")))
}

fn run_busybox(applet: &str, args: &[&str], input: Option<&str>) -> Result<(), AccountError> {
    let mut command = Command::new(BUSYBOX);
    command
        .arg(applet)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let status = if let Some(input) = input {
        let mut child = command
            .stdin(Stdio::piped())
            .spawn()
            .with_context(|| format!("start {applet}"))?;
        let written = child
            .stdin
            .take()
            .expect("piped stdin")
            .write_all(input.as_bytes());
        let status = child.wait()?;
        written?;
        status
    } else {
        command
            .stdin(Stdio::null())
            .status()
            .with_context(|| format!("start {applet}"))?
    };
    if !status.success() {
        return Err(anyhow!("{applet} failed with {status}").into());
    }
    Ok(())
}

fn validate_keys(keys: Vec<String>) -> Result<Vec<String>, AccountError> {
    if !MANAGE_SSH_KEYS && !keys.is_empty() {
        return Err(AccountError::Invalid("SSH key management is disabled"));
    }
    if keys.len() > MAX_KEYS {
        return Err(AccountError::Invalid(
            "A user can have at most 16 SSH public keys",
        ));
    }
    let invalid =
        || AccountError::Invalid("Enter one OpenSSH public key per line, without key options");
    let mut seen = std::collections::HashSet::new();
    let mut validated = Vec::new();
    for key in keys {
        let key = key.trim();
        if key.len() > MAX_KEY_BYTES || key.chars().any(|ch| ch.is_control() && ch != '\t') {
            return Err(invalid());
        }
        let mut parts = key.split_ascii_whitespace();
        let kind = parts.next().ok_or_else(invalid)?;
        let blob = parts.next().ok_or_else(invalid)?;
        if !matches!(
            kind,
            "ssh-ed25519"
                | "ssh-rsa"
                | "ecdsa-sha2-nistp256"
                | "ecdsa-sha2-nistp384"
                | "ecdsa-sha2-nistp521"
                | "sk-ssh-ed25519@openssh.com"
                | "sk-ecdsa-sha2-nistp256@openssh.com"
        ) {
            return Err(invalid());
        }
        if !seen.insert(blob.to_owned()) {
            return Err(AccountError::Invalid("Duplicate SSH public key"));
        }
        let mut file = tempfile::NamedTempFile::new()?;
        writeln!(file, "{kind} {blob}")?;
        let status = Command::new("/usr/bin/ssh-keygen")
            .args(["-l", "-f"])
            .arg(file.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .context("start ssh-keygen")?;
        if !status.success() {
            return Err(invalid());
        }
        validated.push(key.to_owned());
    }
    Ok(validated)
}

fn read_keys(username: &str) -> io::Result<Vec<String>> {
    match fs::read_to_string(Path::new(KEY_DIR).join(username)) {
        Ok(text) => Ok(text.lines().map(str::to_owned).collect()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

fn write_keys(username: &str, keys: &[String]) -> Result<(), AccountError> {
    let dir = Path::new(KEY_DIR);
    let path = dir.join(username);
    if keys.is_empty() {
        return match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        };
    }
    fs::create_dir_all(dir)?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o755))?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    for key in keys {
        writeln!(file, "{key}")?;
    }
    file.as_file()
        .set_permissions(fs::Permissions::from_mode(0o644))?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    File::open(dir)?.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authentication::authentication_service::ApiPrincipal;
    use actix_web::{http::StatusCode, test::TestRequest, HttpMessage};

    #[test]
    fn migrate_existing_accounts_once_and_deny_new_users_by_default() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("permissions.json");
        let path = path.to_str().unwrap();
        let passwd = "ops:x:1001:1001:BMC-managed user:/home/ops:/bin/sh";
        let grants = load_grants(path, passwd, "old:enabled:0\nlocked:!:0").unwrap();
        assert_eq!(
            grants,
            Grants::from([("ops".into(), Rights::ALL), ("old".into(), Rights::ALL)])
        );
        let user: NewUser = serde_json::from_str(r#"{"username":"new"}"#).unwrap();
        assert_eq!(user.permissions, Rights::default());
        save_json(path, &Grants::new()).unwrap();
        assert!(load_grants(path, passwd, "new:enabled:0")
            .unwrap()
            .is_empty());
        fs::write(path, "invalid").unwrap();
        assert!(load_grants(path, passwd, "").is_err());
    }

    #[actix_web::test]
    async fn terminal_revocation_and_builtins() {
        let (accounts, update) = UserAccounts::for_test("ops", Rights::ALL);
        let request = TestRequest::default().app_data(accounts).to_http_request();
        request
            .extensions_mut()
            .insert(ApiPrincipal::User("ops".into()));
        use crate::hal::NodeId;
        let revoked = terminal_access(&request, NodeId::Node2).unwrap();
        let mut scoped = Rights::default();
        scoped.nodes[0].power = true;
        scoped.nodes[1].network = true;
        scoped.nodes[2].terminal_read = true;
        scoped.nodes[3].terminal_read = true;
        update(scoped);
        tokio::time::timeout(std::time::Duration::from_secs(1), revoked)
            .await
            .unwrap();
        assert!(terminal_access(&request, NodeId::Node1).is_err());
        assert!(terminal_access(&request, NodeId::Node2).is_err());
        let revoked = terminal_access(&request, NodeId::Node3).unwrap();
        let retained = terminal_access(&request, NodeId::Node4).unwrap();
        scoped.nodes[2].terminal_read = false;
        update(scoped);
        tokio::time::timeout(std::time::Duration::from_secs(1), revoked)
            .await
            .unwrap();
        assert!(terminal_access(&request, NodeId::Node3).is_err());
        tokio::pin!(retained);
        assert!(futures::poll!(&mut retained).is_pending());
        update(Rights::default());
        tokio::time::timeout(std::time::Duration::from_secs(1), retained)
            .await
            .unwrap();
        for admin in ["root", BUILTIN_USER] {
            request
                .extensions_mut()
                .insert(ApiPrincipal::User(admin.into()));
            assert_eq!(rights(&request).unwrap(), Rights::ALL);
        }
    }

    #[test]
    fn scoped_grants_preserve_legacy_json_and_manager_boundaries() {
        let old =
            r#"{"node_firmware":false,"node_power":false,"node_terminal":false,"network":false}"#;
        let mut rights: Rights = serde_json::from_str(old).unwrap();
        assert_eq!(serde_json::to_string(&rights).unwrap(), old);
        rights.nodes[2] = NodeRights {
            power: true,
            terminal_read: true,
            network: true,
        };
        let encoded = serde_json::to_value(rights).unwrap();
        assert_eq!(
            serde_json::from_value::<Rights>(encoded.clone()).unwrap(),
            rights
        );
        let mut invalid = encoded;
        invalid["nodes"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({}));
        assert!(serde_json::from_value::<Rights>(invalid).is_err());
        assert!(Rights::ALL.includes(rights));
        assert!(rights.includes(rights));
        assert!(!rights.includes(Rights::ALL));
        let mut other = rights;
        other.nodes.swap(1, 2);
        assert!(!rights.includes(other));
        assert!(!rights.can_configure(4));
        assert!(!rights.can_configure(5));
    }

    #[test]
    fn manages_only_the_builtin_user_and_provisioned_accounts() {
        assert_eq!(
            managed_account("turing:x:1000:1000:Operator:/home/turing:/bin/sh"),
            Some(("turing", true)),
        );
        assert_eq!(
            managed_account("ops:x:1001:1001:BMC-managed user:/home/ops:/bin/sh"),
            Some(("ops", false)),
        );
        for line in [
            "root:x:0:0:BMC-managed user:/home/root:/bin/sh",
            "daemon:x:1:1:Daemon:/usr/sbin:/bin/false",
            "ops:x:1001:1001:BMC-managed user:/root:/bin/sh",
        ] {
            assert_eq!(managed_account(line), None);
        }
        for name in ["", "-root", "../root", "test:root", "dot.name"] {
            assert!(!valid_username(name));
        }
    }

    #[test]
    fn only_named_administrators_can_delegate() {
        let request = TestRequest::default().to_http_request();
        assert_eq!(
            require_admin(&request, false)
                .unwrap_err()
                .as_response_error()
                .status_code(),
            StatusCode::UNAUTHORIZED
        );
        request
            .extensions_mut()
            .insert(ApiPrincipal::User("ops".into()));
        assert_eq!(
            require_admin(&request, false)
                .unwrap_err()
                .as_response_error()
                .status_code(),
            StatusCode::FORBIDDEN
        );
        request
            .extensions_mut()
            .insert(ApiPrincipal::User(BUILTIN_USER.into()));
        assert!(require_admin(&request, false).is_ok());
        request
            .extensions_mut()
            .insert(ApiPrincipal::LegacyLoopback);
        assert!(require_admin(&request, false).is_err());
        assert!(require_admin(&request, true).is_ok());
    }

    #[test]
    fn managers_can_only_manage_ordinary_accounts() {
        let mut access = Access {
            admin: false,
            grants: GrantUpdates::new(Grants::from([(
                "power".into(),
                Rights {
                    node_power: true,
                    ..Rights::default()
                },
            )])),
            actor_rights: Rights::default(),
            managers: BTreeSet::from(["ops".into(), "other".into()]),
        };
        assert!(access.can_edit("ordinary"));
        for name in ["turing", "ops", "other", "power"] {
            assert!(matches!(
                access.editable_user(name),
                Err(AccountError::Forbidden)
            ));
        }
        let payload = serde_json::from_str(r#"{"username":"ops2","manage_users":true}"#).unwrap();
        assert!(matches!(
            create_user(&mut access, payload),
            Err(AccountError::Forbidden)
        ));
        let mut payload: NewUser = serde_json::from_str(r#"{"username":"ops2"}"#).unwrap();
        payload.permissions.node_power = true;
        assert!(matches!(
            create_user(&mut access, payload),
            Err(AccountError::Forbidden)
        ));
        access.actor_rights.node_power = true;
        assert!(access.can_edit("power"));
        access.admin = true;
        assert!(access.can_edit("other"));
    }

    #[test]
    fn ssh_only_requires_a_key_and_password_updates_accept_one_account() {
        assert!(validate_password(None, &[]).is_err());
        assert_eq!(
            validate_password(None, &["key".into()]).is_ok(),
            MANAGE_SSH_KEYS
        );
        assert!(validate_password(Some("a password\nother:password"), &[]).is_err());
        assert!(validate_password(Some("long: password"), &[]).is_ok());
        assert!(!password_enabled("*"));
        assert!(!password_enabled("!hash"));
    }

    #[cfg(feature = "password-only")]
    #[test]
    fn stock_sshd_requires_passwords_and_rejects_managed_keys() {
        assert!(validate_password(Some("temporary password"), &[]).is_ok());
        assert!(validate_keys(Vec::new()).is_ok());
        assert!(matches!(
            validate_keys(vec!["ssh-ed25519 test".into()]),
            Err(AccountError::Invalid("SSH key management is disabled"))
        ));
        let payload: NewUser = serde_json::from_str(r#"{"username":"ops"}"#).unwrap();
        assert!(matches!(
            create_user(
                &mut Access {
                    admin: true,
                    grants: GrantUpdates::new(Grants::new()),
                    actor_rights: Rights::ALL,
                    managers: BTreeSet::new()
                },
                payload
            ),
            Err(AccountError::Invalid("A password is required"))
        ));
    }
}
