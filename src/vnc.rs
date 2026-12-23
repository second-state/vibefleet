//! Binary WebSocket ↔ RFB tunnel. Only the operator selects the TCP destination.
use std::{sync::Arc, time::Duration};

use axum::{
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{
        HeaderMap, StatusCode,
        header::{HOST, ORIGIN},
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

use crate::ws::WsState;

pub async fn handler(
    State(state): State<Arc<WsState>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response, StatusCode> {
    let target = state.vnc.ok_or(StatusCode::NOT_FOUND)?;
    // Browsers send Origin even on cross-site WebSocket requests. Reverse proxies
    // must preserve the public Host. Non-browser RFB clients may omit Origin.
    if let Some(origin) = headers.get(ORIGIN) {
        let origin = origin.to_str().map_err(|_| StatusCode::FORBIDDEN)?;
        let host = headers.get(HOST).and_then(|h| h.to_str().ok());
        let authority = origin
            .strip_prefix("https://")
            .or_else(|| origin.strip_prefix("http://"));
        if authority.is_none() || authority != host {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    Ok(upgrade
        .protocols(["binary"])
        .max_message_size(16 * 1024 * 1024)
        .on_upgrade(move |mut ws| async move {
            match timeout(Duration::from_secs(5), TcpStream::connect(target)).await {
                Ok(Ok(tcp)) => {
                    let _ = tcp.set_nodelay(true);
                    relay(ws, tcp).await;
                }
                _ => {
                    let _ = ws
                        .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                            code: 1011,
                            reason: "VNC server unavailable".into(),
                        })))
                        .await;
                }
            }
        }))
}

async fn relay(ws: WebSocket, mut tcp: TcpStream) {
    let (mut tx, mut rx) = ws.split();
    let (mut reader, mut writer) = tcp.split();
    // Independent backpressure: a blocked framebuffer write must not stall input.
    // Drop both halves when either peer disconnects.
    tokio::select! {
        _ = async {
            let mut buf = vec![0; 64 * 1024];
            while let Ok(n) = reader.read(&mut buf).await {
                if n == 0 || tx.send(Message::binary(buf[..n].to_vec())).await.is_err() {
                    break;
                }
            }
        } => {}
        _ = async {
            while let Some(Ok(msg)) = rx.next().await {
                match msg {
                    Message::Binary(bytes) => {
                        if writer.write_all(&bytes).await.is_err() { break; }
                    }
                    Message::Ping(_) | Message::Pong(_) => continue,
                    Message::Close(_) | Message::Text(_) => break,
                }
            }
        } => {}
    }
    drop(tcp);
    let _ = timeout(Duration::from_secs(1), tx.close()).await;
}
