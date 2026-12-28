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
#![deny(clippy::mod_module_files)]
mod api;
mod app;
mod authentication;
mod config;
mod hal;
mod persistency;
mod serial_service;
mod streaming_data_service;
mod switch;
mod usb_boot;
mod utils;

use crate::config::Config;
use crate::serial_service::{serial::SerialConnections, serial_config};
use crate::{
    api::legacy, authentication::linux_authenticator::LinuxAuthenticator,
    streaming_data_service::StreamingDataService,
};
use actix_files::{Files, NamedFile};
use actix_web::{
    http::{self, KeepAlive},
    web::{self, Data},
    App, HttpRequest, HttpResponse, HttpServer,
};
use anyhow::Context;
use app::{bmc_application::BmcApplication, event_application::run_event_listener};
use clap::{command, value_parser, Arg};
use config::Log;
use futures::future::join_all;
use openssl::{
    pkey::{PKey, Private},
    ssl::{SslAcceptor, SslAcceptorBuilder, SslMethod},
    x509::X509,
};
use std::{
    fs::OpenOptions,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};
use tracing_appender::{non_blocking::WorkerGuard, rolling::Rotation};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter, Layer};

const HTTP_PORT: u16 = 80;

#[actix_web::main]
async fn main() -> anyhow::Result<()> {
    let args = arguments();
    if let Some(target) = args.get_one::<String>("switch-links") {
        return switch::links::trial(target);
    }
    let config = Config::load(args.get_one::<PathBuf>("config").expect("config required"))
        .context("Error parsing config file")?;
    let _logger_lifetime = init_logger(&config.log);

    let tls = load_tls_config(&config)?;
    let bmc_app = BmcApplication::new(config.store.write_timeout).await?;
    let serial_service = Data::new(SerialConnections::new(bmc_app.uart_bauds().await));
    let bmc = Data::new(bmc_app);
    let streaming_data_service = Data::new(StreamingDataService::new());
    let authentication = Arc::new(
        LinuxAuthenticator::new(
            "/api/bmc/authenticate",
            "Access to Baseboard Management Controller",
            config.authentication.token_expires,
            config.authentication.authentication_attempts,
            config.authentication.allow_loopback_bypass,
        )
        .await?,
    );

    run_event_listener(bmc.clone().into_inner())?;
    bmc.clone().into_inner().start_fan_curve();

    switch::links::restore();
    switch::start_sampler();
    let user_accounts = Data::new(api::users::UserAccounts::new());
    let run_server = HttpServer::new(move || {
        let www_root = config.www.clone();
        App::new()
            .service(
                web::scope("/api/bmc")
                    .wrap(authentication.clone())
                    .app_data(bmc.clone())
                    .app_data(streaming_data_service.clone())
                    .app_data(serial_service.clone())
                    .app_data(Data::from(authentication.clone()))
                    .app_data(user_accounts.clone())
                    .configure(serial_config)
                    .configure(switch::routes)
                    .configure(api::users::routes)
                    .configure(api::fan::routes)
                    .configure(api::time::routes)
                    .service(api::shutdown::halt_bmc)
                    // Legacy API
                    .configure(legacy::config),
            )
            // Serve a static tree of files of the web UI. Must be the last item.
            .service(Files::new("/", &config.www).index_file("index.html"))
            .default_service(web::to(move || {
                let www_index = www_root.join("index.html");
                NamedFile::open_async(www_index)
            }))
    })
    .bind_openssl((config.host.clone(), config.port), tls)?
    .keep_alive(KeepAlive::Os)
    .workers(2)
    .run();

    let mut futures = vec![run_server];
    if config.redirect_http {
        // redirect requests to 'HTTPS'
        futures.push(
            HttpServer::new(move || {
                App::new()
                    .app_data(Data::new(config.port))
                    .configure(http_redirect)
            })
            .bind((config.host, HTTP_PORT))?
            .run(),
        );
    }

    // run server(s)
    join_all(futures).await;
    tracing::info!("exiting {}", env!("CARGO_PKG_NAME"));
    Ok(())
}

fn http_redirect(cfg: &mut web::ServiceConfig) {
    // Keep every path, including the UI's /info page, on the TLS server.
    cfg.default_service(web::route().to(redirect));
}

async fn redirect(request: HttpRequest, port: web::Data<u16>) -> HttpResponse {
    let Some(authority) = request
        .headers()
        .get(http::header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|host| host.parse::<http::uri::Authority>().ok())
    else {
        return HttpResponse::BadRequest().finish();
    };
    let host = authority.host();
    if host.is_empty() || authority.as_str().contains('@') {
        return HttpResponse::BadRequest().finish();
    }
    let path = request.uri().path_and_query().map_or("/", |pq| pq.as_str());
    let redirect_url = match *port.get_ref() {
        443 => format!("https://{host}{path}"),
        port => format!("https://{host}:{port}{path}"),
    };
    HttpResponse::PermanentRedirect()
        .append_header((http::header::LOCATION, redirect_url))
        .finish()
}

fn init_logger(log_config: &Log) -> WorkerGuard {
    let file_appender = tracing_appender::rolling::Builder::new()
        .rotation(Rotation::HOURLY)
        .max_log_files(3)
        .filename_prefix("bmcd")
        .filename_suffix("log")
        .build(std::env::temp_dir())
        .expect("error setting up log rotation");

    let (bmcd_log, guard) = tracing_appender::non_blocking(file_appender);
    let full_layer = tracing_subscriber::fmt::layer()
        .with_writer(bmcd_log)
        .with_ansi(log_config.coloring);

    let filter = EnvFilter::builder().parse_lossy(log_config.directive.clone());
    let stdout_layer = log_config.stdout.then_some(
        tracing_subscriber::fmt::layer()
            .without_time()
            .with_ansi(log_config.coloring)
            .with_writer(std::io::stdout)
            .compact(),
    );

    let layers = full_layer.and_then(stdout_layer).with_filter(filter);
    tracing_subscriber::registry().with(layers).init();

    tracing::info!("Turing Pi 2 BMC Daemon v{}", env!("CARGO_PKG_VERSION"));
    guard
}

fn arguments() -> clap::ArgMatches {
    command!()
        .arg(
            Arg::new("config")
                .long("config")
                .value_parser(value_parser!(PathBuf))
                .required_unless_present("switch-links"),
        )
        .arg(
            Arg::new("switch-links")
                .long("switch-links")
                .hide(true)
                .conflicts_with("config")
                .value_parser(["old", "new"]),
        )
        .get_matches()
}

fn load_keys_from_pem<P: AsRef<Path>>(
    private_key: P,
    certificate: P,
) -> anyhow::Result<(PKey<Private>, X509)> {
    let mut pkey = Vec::new();
    let mut cert = Vec::new();
    OpenOptions::new()
        .read(true)
        .open(private_key)
        .context("could not open private key file")?
        .read_to_end(&mut pkey)?;
    OpenOptions::new()
        .read(true)
        .open(certificate)
        .context("could not open cert file")?
        .read_to_end(&mut cert)?;

    let rsa_key = PKey::private_key_from_pem(&pkey)?;
    let x509 = X509::from_pem(&cert)?;
    Ok((rsa_key, x509))
}

fn load_tls_config(config: &Config) -> anyhow::Result<SslAcceptorBuilder> {
    let (private_key, cert) = load_keys_from_pem(&config.tls.private_key, &config.tls.certificate)?;
    let mut tls = SslAcceptor::mozilla_intermediate(SslMethod::tls())?;
    tls.set_private_key(&private_key)?;
    tls.set_certificate(&cert)?;
    Ok(tls)
}

#[cfg(test)]
mod tests {
    use super::*;
    use actix_web::{http::header, test};

    #[actix_web::test]
    async fn http_redirects_ui_and_api_to_the_tls_listener() {
        for (host, port, path, expected) in [
            ("192.168.0.30", 443u16, "/", "https://192.168.0.30/"),
            (
                "turingpi.local:80",
                443,
                "/info",
                "https://turingpi.local/info",
            ),
            (
                "[::1]:80",
                8443,
                "/api/bmc?opt=get&type=other",
                "https://[::1]:8443/api/bmc?opt=get&type=other",
            ),
        ] {
            let app = test::init_service(
                App::new()
                    .app_data(Data::new(port))
                    .configure(http_redirect),
            )
            .await;
            let request = test::TestRequest::get()
                .uri(path)
                .insert_header((header::HOST, host))
                .insert_header(("X-Forwarded-Host", "other.example"))
                .to_request();
            let response = test::call_service(&app, request).await;
            assert_eq!(response.status(), http::StatusCode::PERMANENT_REDIRECT);
            assert_eq!(response.headers().get(header::LOCATION).unwrap(), expected);
        }
    }

    #[actix_web::test]
    async fn invalid_host_cannot_supply_a_redirect_target() {
        let app = test::init_service(
            App::new()
                .app_data(Data::new(443u16))
                .configure(http_redirect),
        )
        .await;
        let request = test::TestRequest::get()
            .insert_header((header::HOST, "user@example.org"))
            .to_request();
        let response = test::call_service(&app, request).await;
        assert_eq!(response.status(), http::StatusCode::BAD_REQUEST);
        assert!(!response.headers().contains_key(header::LOCATION));
    }
}
