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
    authentication_context::AuthenticationContext,
    authentication_errors::{AuthenticationError, SchemedAuthError},
    passwd_validator::UnixValidator,
};
use actix_web::{
    body::{EitherBody, MessageBody},
    dev::{Service, ServiceRequest, ServiceResponse},
    http::header::{self},
    Error, HttpMessage, HttpRequest, HttpResponse,
};
use futures::future::LocalBoxFuture;
use futures::StreamExt;
use serde::Serialize;
use std::{rc::Rc, sync::Arc};
use tokio::sync::Mutex;

pub enum ApiPrincipal {
    User(String),
    LegacyLoopback,
}

pub const BUILTIN_USER: &str = "turing";

pub fn require_admin(request: &HttpRequest, allow_legacy_loopback: bool) -> actix_web::Result<()> {
    use actix_web::error::{ErrorForbidden, ErrorUnauthorized};

    match request.extensions().get::<ApiPrincipal>() {
        Some(ApiPrincipal::User(username))
            if matches!(username.as_str(), "root" | BUILTIN_USER) =>
        {
            Ok(())
        }
        Some(ApiPrincipal::LegacyLoopback) if allow_legacy_loopback => Ok(()),
        Some(ApiPrincipal::User(_)) => Err(ErrorForbidden(
            "Administrator access requires root or turing",
        )),
        _ => Err(ErrorUnauthorized("Sign in as root or turing")),
    }
}

// Keep the legacy local CLI usable until a system account is provisioned.
// The marker survives account deletion, since SSH processes can outlive it.
pub const REQUIRE_LOCAL_AUTH: &str = "/etc/bmcd/require-local-auth";

/// This authentication service is designed to prepare for implementing "Redfish
/// Session Login Authentication" as good as possible. Redfish is not yet
/// implemented in this product, until then this session based, token
/// authentication service is used to provide authentication.
#[derive(Clone)]
pub struct AuthenticationService<S> {
    service: Rc<S>,
    context: Arc<Mutex<AuthenticationContext<UnixValidator>>>,
    authentication_path: &'static str,
    realm: &'static str,
    allow_loopback_bypass: bool,
}

impl<S> AuthenticationService<S> {
    pub fn new(
        service: Rc<S>,
        context: Arc<Mutex<AuthenticationContext<UnixValidator>>>,
        authentication_path: &'static str,
        realm: &'static str,
        allow_loopback_bypass: bool,
    ) -> Self {
        AuthenticationService {
            service,
            context,
            authentication_path,
            realm,
            allow_loopback_bypass,
        }
    }
}

impl<S, B> Service<ServiceRequest> for AuthenticationService<S>
where
    S: Service<ServiceRequest, Response = ServiceResponse<B>, Error = Error> + 'static,
    S::Future: 'static,
    B: MessageBody + 'static,
{
    type Response = ServiceResponse<EitherBody<B>>;
    type Error = Error;
    type Future = LocalBoxFuture<'static, Result<Self::Response, Self::Error>>;

    actix_web::dev::forward_ready!(service);

    fn call(&self, mut request: ServiceRequest) -> Self::Future {
        let service = self.service.clone();

        // The browser WebSocket API cannot set Authorization. Only accept this
        // alternative carrier on the console endpoint from our own HTTPS UI.
        if request.path() == "/api/bmc/serial/ws" && request.headers().contains_key(header::ORIGIN)
        {
            if !same_origin(&request) {
                return Box::pin(async move {
                    forbidden_response(request.request(), "Invalid console origin")
                });
            }
            if !request.headers().contains_key(header::AUTHORIZATION) {
                if let Some(auth) = browser_auth(&request) {
                    request.headers_mut().insert(header::AUTHORIZATION, auth);
                }
            }
        }

        let context = self.context.clone();
        let auth_path = self.authentication_path;
        let realm = self.realm;
        let allow_loopback_bypass = self.allow_loopback_bypass;

        Box::pin(async move {
            let peer = peer_key(&request);

            // handle authentication requests and return
            if request.request().uri().path() == auth_path {
                let mut context = context.lock().await;
                return authentication_request(&mut request, &peer, &mut context).await;
            }

            if allow_loopback_bypass
                && request
                    .head()
                    .peer_addr
                    .is_some_and(|addr| addr.ip().to_canonical().is_loopback())
                && !request.headers().contains_key(header::AUTHORIZATION)
                && matches!(
                    tokio::fs::symlink_metadata(REQUIRE_LOCAL_AUTH).await,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound
                )
            {
                request
                    .extensions_mut()
                    .insert(ApiPrincipal::LegacyLoopback);
                return service
                    .call(request)
                    .await
                    .map(ServiceResponse::map_into_left_body);
            }

            let auth = match parse_authorization_header(&request) {
                Ok(p) => p,
                Err(e) => {
                    return unauthorized_response(request.request(), e.into_basic_error(), realm)
                }
            };

            let authorized = {
                let mut context = context.lock().await;
                context.authorize_request(&peer, auth).await
            };

            match authorized {
                Err(e) => unauthorized_response(request.request(), e, realm),
                Ok(username) => {
                    request
                        .extensions_mut()
                        .insert(ApiPrincipal::User(username));
                    service
                        .call(request)
                        .await
                        .map(ServiceResponse::map_into_left_body)
                }
            }
        })
    }
}

fn same_origin(req: &ServiceRequest) -> bool {
    let value = |k| req.headers().get(k).and_then(|v| v.to_str().ok());
    match (value(header::ORIGIN), value(header::HOST)) {
        (Some(origin), Some(host)) => origin.eq_ignore_ascii_case(&format!("https://{host}")),
        _ => false,
    }
}

fn browser_auth(req: &ServiceRequest) -> Option<header::HeaderValue> {
    let v = req
        .headers()
        .get(header::SEC_WEBSOCKET_PROTOCOL)?
        .to_str()
        .ok()?;
    let mut parts = v.split(',').map(str::trim);
    if parts.next()? != "tp2.serial.v1" {
        return None;
    }
    let token = parts.next()?.strip_prefix("bearer.")?;
    if parts.next().is_some()
        || token.len() != 64
        || !token.bytes().all(|c| c.is_ascii_alphanumeric())
    {
        return None;
    }
    header::HeaderValue::from_str(&format!("Bearer {token}")).ok()
}

#[cfg(test)]
mod console_tests {
    use super::*;
    use actix_web::test::TestRequest;
    #[test]
    fn protocol_and_origin() {
        let token = "A".repeat(64);
        let request = TestRequest::get()
            .insert_header(("Host", "192.168.0.30"))
            .insert_header(("Origin", "https://192.168.0.30"))
            .insert_header((
                "Sec-WebSocket-Protocol",
                format!("tp2.serial.v1, bearer.{token}"),
            ))
            .to_srv_request();
        assert!(same_origin(&request));
        assert_eq!(
            browser_auth(&request).unwrap().to_str().unwrap(),
            format!("Bearer {token}")
        );
        let other = TestRequest::get()
            .insert_header(("Host", "192.168.0.30"))
            .insert_header(("Origin", "https://example.com"))
            .insert_header(("Sec-WebSocket-Protocol", "tp2.serial.v1, bearer.bad"))
            .to_srv_request();
        assert!(!same_origin(&other));
        assert!(browser_auth(&other).is_none());
    }
}

fn peer_key(request: &ServiceRequest) -> String {
    request
        .head()
        .peer_addr
        .map(|addr| addr.ip().to_canonical().to_string())
        .or_else(|| {
            request
                .connection_info()
                .realip_remote_addr()
                .map(ToOwned::to_owned)
        })
        .unwrap_or_else(|| "unknown-peer".to_string())
}

async fn authentication_request<B>(
    request: &mut ServiceRequest,
    peer: &str,
    context: &mut AuthenticationContext<UnixValidator>,
) -> Result<ServiceResponse<EitherBody<B>>, Error> {
    tracing::debug!("authentication request");
    let mut buffer = Vec::new();
    while let Some(Ok(bytes)) = request.parts_mut().1.next().await {
        buffer.extend_from_slice(&bytes);
    }

    let response = match context.authenticate_request(peer, &buffer).await {
        Ok(session) => authenticated_response(request.request(), session.id.clone(), session),
        Err(error) => forbidden_response(request.request(), error),
    };

    response
}

fn parse_authorization_header(request: &ServiceRequest) -> Result<&str, AuthenticationError> {
    tracing::debug!("authorize request");
    request
        .headers()
        .get(header::AUTHORIZATION)
        .ok_or(AuthenticationError::Empty)
        .and_then(|auth| {
            auth.to_str()
                .map_err(|e| AuthenticationError::HttpParseError(e.to_string()))
        })
}

fn forbidden_response<B, E: ToString>(
    request: &HttpRequest,
    response_text: E,
) -> Result<ServiceResponse<EitherBody<B>>, Error> {
    Ok(ServiceResponse::new(
        request.clone(),
        HttpResponse::Forbidden()
            .body(response_text.to_string())
            .map_into_right_body(),
    ))
}

fn authenticated_response<B>(
    request: &HttpRequest,
    token: String,
    body: impl Serialize,
) -> Result<ServiceResponse<EitherBody<B>>, Error> {
    let text = serde_json::to_string(&body)?;
    Ok(ServiceResponse::new(
        request.clone(),
        HttpResponse::Ok()
            .insert_header(("X-Auth-Token", token))
            .body(text)
            .map_into_right_body(),
    ))
}

fn unauthorized_response<B>(
    request: &HttpRequest,
    error: SchemedAuthError,
    realm: &str,
) -> Result<ServiceResponse<EitherBody<B>>, Error> {
    let response = HttpResponse::Unauthorized()
        .insert_header((header::WWW_AUTHENTICATE, error.challenge(realm)))
        .body(error.to_string());
    Ok(ServiceResponse::map_into_right_body(ServiceResponse::new(
        request.clone(),
        response,
    )))
}
