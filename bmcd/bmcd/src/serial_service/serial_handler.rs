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
use bytes::Bytes;
use circular_buffer::CircularBuffer;
use futures::StreamExt;
use futures::{Sink, SinkExt, Stream};
#[cfg(target_os = "linux")]
use nix::sys::termios::{tcgetattr, tcsetattr, InputFlags, SetArg, Termios};
use serde::Serialize;
use std::io::{self, ErrorKind, Write};
use std::sync::Arc;
use thiserror::Error;
use tokio::sync::{
    broadcast,
    mpsc::{self, error::SendError, WeakSender},
    Mutex,
};
use tokio_serial::{DataBits, Parity, SerialPortBuilderExt, StopBits};
use tokio_stream::wrappers::BroadcastStream;
use tokio_util::codec::{BytesCodec, Decoder};
use tokio_util::sync::PollSender;
use tracing::trace;

use crate::utils::{string_from_utf16, string_from_utf32};

type RingBuffer = CircularBuffer<OUTPUT_BUF_SIZE, u8>;

const OUTPUT_BUF_SIZE: usize = 16 * 1024;

#[cfg(target_os = "linux")]
fn serial_fd(port: &tokio_serial::SerialStream) -> std::os::fd::BorrowedFd<'_> {
    use std::os::fd::{AsRawFd, BorrowedFd};

    // SAFETY: the returned borrow cannot outlive the stream that owns the fd.
    unsafe { BorrowedFd::borrow_raw(port.as_raw_fd()) }
}

#[cfg(target_os = "linux")]
fn reapply_line_settings(port: &tokio_serial::SerialStream) -> io::Result<()> {
    let fd = serial_fd(port);
    let original = tcgetattr(fd)?;
    cycle_inpck(&original, |settings| {
        tcsetattr(fd, SetArg::TCSANOW, settings)
    })?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn cycle_inpck(
    original: &Termios,
    mut apply: impl FnMut(&Termios) -> nix::Result<()>,
) -> nix::Result<()> {
    // On the T113 the UART can remain in divisor-latch mode even though
    // termios reports 8N1. Linux skips identical settings. Toggling INPCK
    // forces the driver to reprogram the line without changing the wire
    // format, flushing the tty queue or sending anything to the node.
    let mut temporary = original.clone();
    temporary.input_flags.toggle(InputFlags::INPCK);
    for settings in [&temporary, original] {
        // A signal during the restore must not leave the temporary flag set.
        loop {
            match apply(settings) {
                Ok(()) => break,
                Err(nix::errno::Errno::EINTR) => continue,
                Err(err) => return Err(err),
            }
        }
    }
    Ok(())
}

/// A [`Handler`] is an object that controls a single UART connection from the
/// BMC to a predefined node. It has 2 functions to directly read and write the
/// serial, see [`Self::write`] and [`Self::read_whole_buffer`]. However its
/// recommended to open a channel using the [`Self::open_channel`] method. A
/// [`Handler`] can handle an arbitrary amount of channels which read/write to
/// the UART port.
#[derive(Debug)]
pub struct Handler {
    node: usize,
    baud_rate: u32,
    data_bits: DataBits,
    parity: Parity,
    stop_bits: StopBits,
    path: &'static str,
    ring_buffer: Arc<Mutex<Box<RingBuffer>>>,
    worker_context: Option<(broadcast::Sender<Bytes>, mpsc::Sender<Bytes>)>,
    writer: Option<WeakSender<Bytes>>,
}

impl Handler {
    pub fn new(
        node: usize,
        path: &'static str,
        baud_rate: u32,
        data_bits: DataBits,
        parity: Parity,
        stop_bits: StopBits,
    ) -> Self {
        Handler {
            node,
            path,
            baud_rate,
            data_bits,
            parity,
            stop_bits,
            ring_buffer: Arc::new(Mutex::new(RingBuffer::boxed())),
            worker_context: None,
            writer: None,
        }
    }

    /// Returns the current state of the Handler.
    pub fn get_state(&self) -> HandlerState {
        match &self.worker_context {
            Some((_, sender)) if sender.is_closed() => HandlerState::Stopped,
            Some(_) => HandlerState::Running,
            None => HandlerState::Initialized,
        }
    }

    /// Opens a bi-directional asynchronous data-stream which can be used to
    /// read and write bytes from and to the serial port.
    ///
    /// # Returns
    ///
    /// * `SerialError::NotStarted` when [`Self::run`] was not called
    ///   successfully
    pub fn open_channel(
        &self,
    ) -> Result<
        (
            impl Stream<Item = io::Result<Bytes>>,
            impl Sink<bytes::Bytes, Error = io::Error>,
        ),
        SerialError,
    > {
        let Some((read_sender, write_sender)) = &self.worker_context else {
            return Err(SerialError::NotStarted);
        };

        let poll_sender = PollSender::new(write_sender.clone())
            .sink_map_err(|_| io::Error::from(ErrorKind::BrokenPipe));
        let stream = BroadcastStream::new(read_sender.subscribe())
            .map(|res| res.map_err(|e| io::Error::new(ErrorKind::BrokenPipe, e)));
        Ok((stream, poll_sender))
    }

    /// Reads the whole circular buffer encoded as a String object
    pub async fn read_as_string(&self, encoding: Encoding) -> Result<String, SerialError> {
        let bytes = self.read_whole_buffer().await?;
        let res = match encoding {
            Encoding::Utf8 => String::from_utf8_lossy(&bytes).to_string(),
            Encoding::Utf16 { little_endian } => string_from_utf16(&bytes, little_endian),
            Encoding::Utf32 { little_endian } => string_from_utf32(&bytes, little_endian),
        };
        Ok(res)
    }

    /// This function returns all the cached data.
    /// Time complexity: O(N)
    pub async fn read_whole_buffer(&self) -> Result<Bytes, SerialError> {
        if self.worker_context.is_none() {
            return Err(SerialError::NotStarted);
        };

        let mut rb = self.ring_buffer.lock().await;
        trace!("reading {} from node {}", rb.len(), self.node);
        Ok(Bytes::copy_from_slice(rb.make_contiguous()))
    }

    /// Serial write interface.
    ///
    /// # Returns
    ///
    /// * `SerialError::NotStarted` when [`Self::run`] was not called
    ///   successfully.
    /// * `SerialError::Stopped` when the handler is not running anymore.
    ///
    pub async fn write(&self, bytes: Bytes) -> Result<(), SerialError> {
        let writer = self
            .writer
            .as_ref()
            .ok_or(SerialError::NotStarted)?
            .upgrade()
            .ok_or(SerialError::Stopped)?;

        writer.send(bytes).await?;
        Ok(())
    }

    pub fn run(&mut self) -> Result<(), SerialError> {
        if self.worker_context.take().is_some() {
            return Err(SerialError::AlreadyRunning);
        };

        let mut port = tokio_serial::new(self.path, self.baud_rate)
            .data_bits(self.data_bits)
            .parity(self.parity)
            .stop_bits(self.stop_bits)
            .open_native_async()?;

        #[cfg(target_os = "linux")]
        reapply_line_settings(&port)?;

        // Disable exclusivity of the port to allow other applications to open it.
        // Not a reason to abort if we can't.
        if let Err(e) = port.set_exclusive(false) {
            tracing::warn!("Unable to set exclusivity of port {}: {}", self.path, e);
        }

        let (read_sender, _) = broadcast::channel::<Bytes>(8);
        let (write_sender, mut write_receiver) = mpsc::channel::<Bytes>(8);
        self.worker_context = Some((read_sender.clone(), write_sender.clone()));

        let node = self.node;
        let buffer = self.ring_buffer.clone();
        tokio::spawn(async move {
            tracing::info!("[node {}] serial started", &node);
            let (mut sink, mut stream) = BytesCodec::new().framed(port).split();
            loop {
                tokio::select! {
                    res = write_receiver.recv() => {
                        let Some(data) = res else {
                            tracing::error!("error sending data to uart");
                            break;
                        };

                        if let Err(e) = sink.send(data).await {
                            tracing::error!("{}", e);
                        }
                    },
                    res = stream.next() => {
                        let Some(res) = res else {
                            tracing::error!("Error reading serial stream of node {}", node);
                            break;
                        };

                        let Ok(bytes) = res else {
                            tracing::error!("Serial stream of node {} has closed", node);
                            break;
                        };

                        trace!("writing {} bytes node {}", bytes.len(), node);
                        // Implementation is actually infallible in the currently used v0.1.3
                        if buffer.lock().await.write(&bytes).is_err() {
                            tracing::error!("Failed to write to buffer of node {}", node);
                            break;
                        };

                        if read_sender.receiver_count() > 0 {
                            if let Err(e) = read_sender.send(bytes.into()) {
                                tracing::error!("broadcast error: {:#}", e);
                                break;
                            }
                        }
                    },
                }
            }
            tracing::warn!("exiting serial worker for node {} ", &node);
        });

        self.writer = Some(write_sender.downgrade());
        Ok(())
    }

    /// Restart the UART worker at a new baud. Dropping the previous write
    /// sender makes the old worker exit and release the port.
    pub fn set_baud_rate(&mut self, baud_rate: u32) -> Result<(), SerialError> {
        if self.baud_rate == baud_rate && self.worker_context.is_some() {
            return Ok(());
        }

        self.worker_context = None;
        self.writer = None;
        self.baud_rate = baud_rate;
        self.run()
    }
}

#[derive(Error, Debug)]
pub enum SerialError {
    #[error("serial worker not started")]
    NotStarted,
    #[error("already running")]
    AlreadyRunning,
    #[error("Stopped")]
    Stopped,
    #[error(transparent)]
    SendError(#[from] SendError<bytes::Bytes>),
    #[error(transparent)]
    TokioSerial(#[from] tokio_serial::Error),
    #[error(transparent)]
    IoError(#[from] std::io::Error),
}

#[derive(Serialize)]
pub enum HandlerState {
    Initialized,
    Running,
    Stopped,
}

/// Encodings used when reading from a serial port
pub enum Encoding {
    Utf8,
    Utf16 { little_endian: bool },
    Utf32 { little_endian: bool },
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{cycle_inpck, reapply_line_settings, serial_fd, tcgetattr, InputFlags};
    use nix::errno::Errno;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_serial::{SerialPort, SerialStream};

    #[tokio::test]
    async fn reprograms_even_when_inpck_is_set_and_retries_interrupted_restore() {
        let (_master, port) = SerialStream::pair().unwrap();
        let mut original = tcgetattr(serial_fd(&port)).unwrap();
        for enabled in [false, true] {
            original.input_flags.set(InputFlags::INPCK, enabled);
            let mut writes = Vec::new();
            cycle_inpck(&original, |settings| {
                writes.push(settings.clone());
                if writes.len() == 2 {
                    return Err(Errno::EINTR);
                }
                Ok(())
            })
            .unwrap();
            let mut expected = original.clone();
            expected.input_flags.set(InputFlags::INPCK, !enabled);
            assert_eq!(writes, [expected, original.clone(), original.clone()]);
        }
    }

    #[tokio::test]
    async fn reapply_preserves_settings_and_queued_input_without_transmitting() {
        let (mut master, mut port) = SerialStream::pair().unwrap();
        for baud in [115_200, 230_400, 123_456] {
            port.set_baud_rate(baud).unwrap();
            let fd = serial_fd(&port);
            let original = tcgetattr(fd).unwrap();
            master.write_all(b"boot").await.unwrap();
            tokio::time::timeout(std::time::Duration::from_secs(2), port.readable())
                .await
                .unwrap()
                .unwrap();
            reapply_line_settings(&port).unwrap();
            assert_eq!(tcgetattr(fd).unwrap(), original);
            assert_eq!(port.baud_rate().unwrap(), baud);
            let mut input = [0; 4];
            tokio::time::timeout(
                std::time::Duration::from_secs(2),
                port.read_exact(&mut input),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(&input, b"boot");
            assert_eq!(master.bytes_to_read().unwrap(), 0);
        }
    }
}
