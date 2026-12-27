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
use self::serial::SerialConnections;
use self::serial_handler::Encoding;
use crate::api::{
    get_node_param,
    into_legacy_response::{LegacyResponse, LegacyResult},
    users,
};
use crate::serial_service::serial_websocket::run_websocket;
use actix_web::{
    post, route,
    web::{self},
    HttpRequest, HttpResponse, Responder,
};
use bytes::BytesMut;
use futures::SinkExt;
type Query = web::Query<std::collections::HashMap<String, String>>;

pub mod serial;
pub mod serial_handler;
mod serial_websocket;

pub fn serial_config(cfg: &mut web::ServiceConfig) {
    cfg.service(serial_status).service(handle_ws);
}

#[post("/serial/status")]
async fn serial_status(
    req: HttpRequest,
    serials: web::Data<SerialConnections>,
) -> actix_web::Result<impl Responder> {
    users::require(&req, |r| r.node_terminal)?;
    Ok(web::Json(serials.get_state().await))
}

pub async fn legacy_serial_set_handler(
    serials: web::Data<SerialConnections>,
    query: Query,
) -> LegacyResult<()> {
    let node = get_node_param(&query)?;

    let Some(cmd) = query.get("cmd") else {
        return Err(LegacyResponse::bad_request("Missing `cmd` parameter"));
    };

    let mut data: BytesMut = cmd.as_str().into();
    data.extend_from_slice(b"\r\n");

    serials
        .handler(node)
        .await
        .write(data.into())
        .await
        .map_err(Into::into)
}

pub async fn legacy_serial_get_handler(
    request: &HttpRequest,
    serials: web::Data<SerialConnections>,
    query: Query,
) -> LegacyResult<LegacyResponse> {
    let node = get_node_param(&query)?;
    users::require(request, |r| r.can_read(node))
        .map_err(|e| LegacyResponse::from((e.as_response_error().status_code(), e.to_string())))?;
    let encoding = get_encoding_param(&query)?;
    let data = serials.handler(node).await.read_as_string(encoding).await?;

    Ok(LegacyResponse::UartData(data))
}

fn get_encoding_param(query: &Query) -> LegacyResult<Encoding> {
    let Some(enc_str) = query.get("encoding") else {
        return Ok(Encoding::Utf8);
    };

    match enc_str.as_str() {
        "utf8" => Ok(Encoding::Utf8),
        "utf16" | "utf16le" => Ok(Encoding::Utf16 {
            little_endian: true,
        }),
        "utf16be" => Ok(Encoding::Utf16 {
            little_endian: false,
        }),
        "utf32" | "utf32le" => Ok(Encoding::Utf32 {
            little_endian: true,
        }),
        "utf32be" => Ok(Encoding::Utf32 {
            little_endian: false,
        }),
        _ => {
            let msg = "Invalid `encoding` parameter. Expected: utf8, utf16, utf16le, utf16be, \
                       utf32, utf32le, utf32be.";
            Err(LegacyResponse::bad_request(msg))
        }
    }
}

#[route("/serial/ws", method = "GET", method = "POST")]
async fn handle_ws(
    req: HttpRequest,
    query: Query,
    stream: web::Payload,
    serials: web::Data<SerialConnections>,
) -> Result<HttpResponse, actix_web::Error> {
    let node = get_node_param(&query)?;
    let (writable, revoked) = users::terminal_access(&req, node)?;
    let (mut res, mut session, msg_stream) = actix_ws::handle(&req, stream)?;
    let browser = req.headers().contains_key("sec-websocket-protocol")
        && req
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.split(',').any(|p| p.trim() == "tp2.serial.v1"));
    if browser {
        res.headers_mut().insert(
            actix_web::http::header::SEC_WEBSOCKET_PROTOCOL,
            actix_web::http::header::HeaderValue::from_static("tp2.serial.v1"),
        );
    }
    let handler = serials.handler(node).await;
    let history = if browser {
        handler.read_whole_buffer().await.ok()
    } else {
        None
    };
    match handler.open_channel() {
        Ok((stream, sink)) => {
            // Return the HTTP 101 upgrade before awaiting any WebSocket frames.
            actix_web::rt::spawn(async move {
                let serve = async move {
                    if let Some(data) = history.filter(|data| !data.is_empty()) {
                        if session.binary(data).await.is_err() {
                            return;
                        }
                    }
                    if writable {
                        run_websocket(session, msg_stream, stream, sink).await;
                    } else {
                        // The read-only socket never gets a writer connected to the UART.
                        let discard = futures::sink::drain().sink_map_err(|never| match never {});
                        run_websocket(session, msg_stream, stream, discard).await;
                    }
                };
                tokio::select! {
                    biased;
                    _ = revoked => (),
                    _ = serve => (),
                }
            });
            Ok(res)
        }
        Err(e) => Ok(HttpResponse::InternalServerError().body(e.to_string())),
    }
}
