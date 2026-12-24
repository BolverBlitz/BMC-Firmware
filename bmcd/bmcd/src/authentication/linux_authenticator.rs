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
use super::{
    authentication_context::AuthenticationContext, authentication_service::AuthenticationService,
    passwd_validator::UnixValidator,
};
use actix_web::{
    body::{EitherBody, MessageBody},
    dev::{Service, ServiceRequest, ServiceResponse, Transform},
    Error,
};
#[cfg(target_os = "linux")]
use futures::StreamExt;
#[cfg(target_os = "linux")]
use inotify::{Inotify, WatchMask};
use std::{
    future::{ready, Ready},
    io,
    time::Duration,
};
use std::{rc::Rc, sync::Arc};
use tokio::sync::Mutex;

const SHADOW_FILE: &str = "/etc/shadow";

type LinuxContext = AuthenticationContext<UnixValidator>;

pub struct LinuxAuthenticator {
    context: Arc<Mutex<LinuxContext>>,
    authentication_path: &'static str,
    realm: &'static str,
    allow_loopback_bypass: bool,
}

impl LinuxAuthenticator {
    pub async fn new(
        authentication_path: &'static str,
        realm: &'static str,
        authentication_token_duration: Duration,
        authentication_attemps: usize,
        allow_loopback_bypass: bool,
    ) -> io::Result<Self> {
        let password_entries = Self::parse_shadow_file().await?;

        let instance = Self {
            context: Arc::new(Mutex::new(LinuxContext::with_unix_validator(
                password_entries,
                authentication_token_duration,
                authentication_attemps,
            ))),
            authentication_path,
            realm,
            allow_loopback_bypass,
        };

        if let Err(e) = instance.auto_reload().await {
            tracing::warn!("auto reloading of password-cache disabled: {}", e);
        }

        Ok(instance)
    }
}

impl LinuxAuthenticator {
    /// Watches for any changes in the shadow file and reloads the password
    /// cache when a change is detected.
    #[cfg(not(target_os = "linux"))]
    async fn auto_reload(&self) -> std::io::Result<()> {
        Ok(())
    }

    /// Watches for any changes in the shadow file and reloads the password
    /// cache when a change is detected.
    #[cfg(target_os = "linux")]
    async fn auto_reload(&self) -> std::io::Result<()> {
        let inotify = Inotify::init()?;
        // Account tools replace the shadow file atomically.
        let mask = WatchMask::CLOSE_WRITE | WatchMask::MOVED_TO | WatchMask::DELETE;

        inotify.watches().add("/etc", mask)?;
        let buffer = [0; 4096];
        let mut event_stream = inotify.into_event_stream(buffer)?;

        let context = self.context.clone();
        tokio::spawn(async move {
            while let Some(Ok(event)) = event_stream.next().await {
                if event.name.is_some_and(|name| name != "shadow") {
                    continue;
                }

                let mut lock = context.lock().await;
                Self::parse_shadow_file().await.map_or_else(
                    |e| tracing::error!("error parsing {}:{}", SHADOW_FILE, e),
                    |entries| {
                        lock.reload_password_cache(entries);
                        tracing::info!("reloaded user cache");
                    },
                );
            }
            tracing::warn!("exited /etc/shadow watcher");
        });

        Ok(())
    }

    pub async fn refresh_passwords(&self) -> io::Result<()> {
        let mut context = self.context.lock().await;
        context.reload_password_cache(Self::parse_shadow_file().await?);
        Ok(())
    }

    async fn parse_shadow_file() -> io::Result<impl Iterator<Item = (String, String)>> {
        let shadow = tokio::fs::read_to_string(SHADOW_FILE).await?;
        let hashes: Vec<_> = password_entries(&shadow)
            .filter(|(_, hash)| password_enabled(hash))
            .map(|(username, hash)| (username.to_owned(), hash.to_owned()))
            .collect();
        Ok(hashes.into_iter())
    }
}

pub(crate) fn password_entries(shadow: &str) -> impl Iterator<Item = (&str, &str)> {
    shadow.lines().filter_map(|line| {
        let mut fields = line.split(':');
        Some((fields.next()?, fields.next()?))
    })
}

pub(crate) fn password_enabled(hash: &str) -> bool {
    !hash.is_empty() && !hash.starts_with(['*', '!'])
}

impl<S, B> Transform<S, ServiceRequest> for LinuxAuthenticator
where
    S: Service<ServiceRequest, Response = ServiceResponse<B>, Error = Error> + 'static,
    S::Future: 'static,
    B: MessageBody + 'static,
{
    type Response = ServiceResponse<EitherBody<B>>;
    type Error = Error;
    type InitError = ();
    type Transform = AuthenticationService<S>;
    type Future = Ready<Result<Self::Transform, Self::InitError>>;

    fn new_transform(&self, service: S) -> Self::Future {
        ready(Ok(AuthenticationService::new(
            Rc::new(service),
            self.context.clone(),
            self.authentication_path,
            self.realm,
            self.allow_loopback_bypass,
        )))
    }
}
