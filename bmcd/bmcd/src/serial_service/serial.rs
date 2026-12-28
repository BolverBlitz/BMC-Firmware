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
//! Handlers for UART connections to/from nodes
use std::path::PathBuf;

use super::serial_handler::{Handler, SerialError};
use crate::hal::NodeId;
use crate::serial_service::serial_handler::HandlerState;
use tokio::sync::Mutex;
use tokio_serial::{DataBits, Parity, StopBits};
use tracing::{error, warn};

const DEFAULT_BAUD: u32 = 115_200;
const T113_RELIABLE_BAUD: u32 = 230_400;

/// Collection of [`crate::serial_service::serial_handler::Handler`]
#[derive(Debug)]
pub struct SerialConnections {
    handlers: [Mutex<Handler>; 4],
}

impl SerialConnections {
    pub fn new(bauds: [u32; 4]) -> Self {
        Self::with_paths(bauds, get_serial_devices())
    }

    fn with_paths(bauds: [u32; 4], paths: [&'static str; 4]) -> Self {
        let handlers = std::array::from_fn(|i| {
            let baud = bauds[i];
            if baud > T113_RELIABLE_BAUD {
                warn!(
                    "UART baud {} for node {} exceeds {}; T113 may not be reliable",
                    baud,
                    i + 1,
                    T113_RELIABLE_BAUD
                );
            }

            let mut handler = Handler::new(
                i + 1,
                paths[i],
                baud,
                DataBits::Eight,
                Parity::None,
                StopBits::One,
            );

            if let Err(e) = handler.run() {
                error!("Failed to start node {} UART ({}): {}", i + 1, paths[i], e);
            }

            Mutex::new(handler)
        });

        SerialConnections { handlers }
    }

    pub async fn get_state(&self) -> Vec<HandlerState> {
        let mut states = Vec::with_capacity(4);
        for handler in &self.handlers {
            states.push(handler.lock().await.get_state());
        }
        states
    }

    pub async fn handler(&self, node: NodeId) -> tokio::sync::MutexGuard<'_, Handler> {
        self.handlers[node as usize].lock().await
    }

    pub async fn set_baud_rate(&self, node: NodeId, baud: u32) -> Result<(), SerialError> {
        if baud > T113_RELIABLE_BAUD {
            warn!(
                "UART baud {} for {} exceeds {}; T113 may not be reliable",
                baud,
                node.api_name(),
                T113_RELIABLE_BAUD
            );
        }
        self.handlers[node as usize]
            .lock()
            .await
            .set_baud_rate(baud)
    }
}

impl Default for SerialConnections {
    fn default() -> Self {
        Self::new([DEFAULT_BAUD; 4])
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use crate::{
        api::users::{Rights, UserAccounts},
        authentication::authentication_service::ApiPrincipal,
    };
    use actix_web::{dev::Service, web, App, HttpMessage, HttpServer};
    use std::{os::fd::AsRawFd, time::Duration};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[actix_web::test]
    async fn browser_upgrade_and_bidirectional_uart() {
        let mut masters = Vec::new();
        let paths = std::array::from_fn(|_| {
            let (master, mut slave) = tokio_serial::SerialStream::pair().unwrap();
            slave.set_exclusive(false).unwrap();
            let path = std::fs::read_link(format!("/proc/self/fd/{}", slave.as_raw_fd())).unwrap();
            masters.push(master);
            let path: &'static str =
                Box::leak(path.to_string_lossy().into_owned().into_boxed_str());
            path
        });
        let serials = web::Data::new(SerialConnections::with_paths([115200; 4], paths));
        let (accounts, update) = UserAccounts::for_test(
            "ops",
            Rights {
                node_terminal: true,
                ..Rights::default()
            },
        );
        let request = actix_web::test::TestRequest::default()
            .app_data(accounts.clone())
            .to_http_request();
        request
            .extensions_mut()
            .insert(ApiPrincipal::User("ops".into()));
        let uart = serials.clone();
        let server = HttpServer::new(move || {
            App::new()
                .app_data(accounts.clone())
                .wrap_fn(|req, srv| {
                    req.extensions_mut()
                        .insert(ApiPrincipal::User("ops".into()));
                    srv.call(req)
                })
                .app_data(serials.clone())
                .service(web::scope("/api/bmc").configure(crate::serial_service::serial_config))
        })
        .workers(1)
        .bind(("127.0.0.1", 0))
        .unwrap();
        let addr = server.addrs()[0];
        let server = server.run();
        let handle = server.handle();
        actix_web::rt::spawn(server);
        tokio::time::timeout(Duration::from_secs(8),async {
            let mut socket=tokio::net::TcpStream::connect(addr).await.unwrap();
            let headers=format!("GET /api/bmc/serial/ws?node=2 HTTP/1.1\r\nHost: {addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: tp2.serial.v1, bearer.test\r\n\r\n");
            socket.write_all(headers.as_bytes()).await.unwrap();
            let mut head=vec![];
            while !head.ends_with(b"\r\n\r\n"){head.push(socket.read_u8().await.unwrap());assert!(head.len()<4096);}
            let head=String::from_utf8(head).unwrap().to_lowercase();
            assert!(head.starts_with("http/1.1 101"));
            assert!(head.contains("sec-websocket-protocol: tp2.serial.v1\r\n"));
            assert!(!head.contains("bearer.test"));
            // A masked binary frame with Ctrl+C and CR must reach only Node 3.
            socket.write_all(&[0x82,0x82,1,2,3,4,3^1,13^2]).await.unwrap();
            let mut input=[0;2];
            masters[2].read_exact(&mut input).await.unwrap();
            assert_eq!(input,[3,13]);
            masters[2].write_all(b"boot").await.unwrap();
            let mut output=vec![];
            while output.len()<4 {
                let tag=socket.read_u8().await.unwrap();
                let len=socket.read_u8().await.unwrap();
                let mut data=vec![0;len as usize];socket.read_exact(&mut data).await.unwrap();
                if tag==0x82 {output.extend(data);} else {assert_eq!(tag,0x89);}
            }
            assert_eq!(output,b"boot");
            // Removing Node 3 closes its socket even when Node 4 remains assigned.
            let mut scoped = Rights::default();
            scoped.nodes[3].terminal_read = true;
            update(scoped);
            let mut end = [0; 128];
            while socket.read(&mut end).await.unwrap() != 0 {}
            scoped.nodes[2].terminal_read = true;
            update(scoped);
            let write = |query| crate::serial_service::legacy_serial_set_handler(
                &request, uart.clone(), web::Query::from_query(query).unwrap()
            );
            for query in ["node=0&cmd=x", "node=1&cmd=x"] {
                assert!(matches!(write(query).await, Err(crate::api::into_legacy_response::LegacyResponse::Error(
                    actix_web::http::StatusCode::FORBIDDEN, _
                ))));
            }
            write("node=3&cmd=test").await.unwrap();
            let mut command = [0; 6];
            masters[3].read_exact(&mut command).await.unwrap();
            assert_eq!(&command, b"test\r\n");
            let mut blocked = tokio::net::TcpStream::connect(addr).await.unwrap();
            blocked.write_all(headers.replace("node=2", "node=1").as_bytes()).await.unwrap();
            let mut status = [0; 12];
            blocked.read_exact(&mut status).await.unwrap();
            assert_eq!(&status, b"HTTP/1.1 403");
            let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
            socket.write_all(headers.as_bytes()).await.unwrap();
            let mut head = vec![];
            while !head.ends_with(b"\r\n\r\n") { head.push(socket.read_u8().await.unwrap()); }
            assert!(head.starts_with(b"HTTP/1.1 101"));
            // Per-node access includes history and both text and binary input.
            let mut received = vec![];
            while received.len() < 4 {
                let tag = socket.read_u8().await.unwrap();
                let len = socket.read_u8().await.unwrap();
                let mut data = vec![0; len as usize];
                socket.read_exact(&mut data).await.unwrap();
                if tag == 0x82 { received.extend(data); }
            }
            assert_eq!(received, b"boot");
            for tag in [0x81, 0x82] {
                socket.write_all(&[tag, 0x81, 1, 2, 3, 4, b'x' ^ 1]).await.unwrap();
            }
            masters[2].read_exact(&mut input).await.unwrap();
            assert_eq!(&input, b"xx");
            update(Rights::default());
            while socket.read(&mut end).await.unwrap() != 0 {}
        }).await.expect("serial upgrade or byte transfer timed out");
        handle.stop(false).await;
    }
}

/// This is a quick and dirty way to detect which serial devices to load. At some point in time the
/// mapping of ttySx devices to the uart ports changed to align them numerically with the nodes
/// switched the numbering of
fn get_serial_devices() -> [&'static str; 4] {
    let device_type = PathBuf::from("/sys/class/tty/ttyS3/device/of_node/device_type");
    if matches!(std::fs::read_to_string(device_type), Ok(str) if str == "uart3") {
        ["/dev/ttyS2", "/dev/ttyS1", "/dev/ttyS4", "/dev/ttyS5"]
    } else {
        ["/dev/ttyS1", "/dev/ttyS2", "/dev/ttyS3", "/dev/ttyS4"]
    }
}
