//! Records voice on a phone and hands the take to Petalo.
//!
//! The phone opens a page from this small HTTPS server (no app to install),
//! records into its own memory, and uploads the finished WAV. Nothing is
//! streamed live, so a weak Wi-Fi signal can delay a take but not damage it.
//!
//! Petalo owns the state: `set_recording` says which take is being recorded
//! (or none), the page follows it, and the page's own buttons only ask
//! (`Event::RecordPressed` / `StopPressed` / `RedoPressed`). A page that loses the connection
//! keeps recording and catches up with the state when it is back.
//!
//! HTTPS because browsers give the microphone only to secure pages. The
//! certificate is self-signed, so the phone shows a warning the first time.
//! Every address carries a random token; without it the server answers 404.

use std::fs;
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, State};
use axum::http::{header, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::Router;
use axum_server::tls_rustls::RustlsConfig;
use axum_server::Handle;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;

const PAGE: &str = include_str!("page.html");
/// The address stays the same between launches, so the phone can keep the page
/// open and the warning has to be accepted only once.
pub const DEFAULT_PORT: u16 = 47632;
const PORT_ATTEMPTS: u16 = 10;
/// About three hours of 48 kHz mono WAV.
const MAX_TAKE_BYTES: u64 = 1024 * 1024 * 1024;
/// A phone that left without saying so (screen off, out of range) is noticed
/// after this long without any message; the page sends levels ~10x a second.
const SILENT_PHONE: Duration = Duration::from_secs(6);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Connected,
    Disconnected,
    /// 0..1, for the level meter.
    Level { level: f32 },
    /// The phone is now recording this take.
    Started { take: String },
    RecordPressed,
    StopPressed,
    RedoPressed,
    /// A finished take was saved to `path`. The same take can come twice, when
    /// the phone did not hear that the first upload arrived.
    Take { take: String, path: PathBuf },
    PhoneError { message: String },
}

pub type EventSink = Arc<dyn Fn(Event) + Send + Sync>;

pub struct Config {
    /// Keeps the certificate and token between launches.
    pub state_dir: PathBuf,
    /// Finished takes are saved here; the app removes them once imported.
    pub takes_dir: PathBuf,
    /// Only answer this computer (tests).
    pub loopback_only: bool,
    pub port: u16,
}

/// One way for the phone to reach this computer.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub address: String,
    pub network: String,
    pub url: String,
    pub qr_svg: String,
}

/// What the page shows; sent to it as is.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct PageState {
    recording: Option<String>,
    can_redo: bool,
}

struct Shared {
    token: String,
    takes_dir: PathBuf,
    on_event: EventSink,
    state: watch::Sender<PageState>,
    /// Counts connections; only the newest one is the microphone.
    newest: watch::Sender<u64>,
    next_connection: AtomicU64,
}

pub struct PhoneMic {
    shared: Arc<Shared>,
    handle: Handle<SocketAddr>,
    port: u16,
    loopback_only: bool,
}

impl PhoneMic {
    /// Start serving. Must be called inside a tokio runtime.
    pub async fn start(config: Config, on_event: EventSink) -> io::Result<Self> {
        fs::create_dir_all(&config.takes_dir)?;
        let identity = Identity::load_or_create(&config.state_dir)?;
        let listener = bind(config.loopback_only, config.port)?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;

        let shared = Arc::new(Shared {
            token: identity.token.clone(),
            takes_dir: config.takes_dir,
            on_event,
            state: watch::Sender::new(PageState::default()),
            newest: watch::Sender::new(0),
            next_connection: AtomicU64::new(1),
        });
        let handle = Handle::new();
        let server = axum_server::from_tcp_rustls(listener, identity.tls()?)?
            .handle(handle.clone())
            .serve(router(shared.clone()).into_make_service());
        tokio::spawn(server);
        Ok(Self { shared, handle, port, loopback_only: config.loopback_only })
    }

    /// Which take the phone should be recording; `None` stops it.
    pub fn set_recording(&self, take: Option<String>) {
        self.shared.state.send_modify(|state| state.recording = take);
    }

    /// Whether there is a last take the phone can ask to record again.
    pub fn set_can_redo(&self, can_redo: bool) {
        self.shared.state.send_modify(|state| state.can_redo = can_redo);
    }

    /// The addresses to show as QR codes, most likely one first. Read again
    /// each time: joining another Wi-Fi changes them.
    pub fn links(&self) -> io::Result<Vec<Link>> {
        let addresses = if self.loopback_only {
            vec![(Ipv4Addr::LOCALHOST, "This computer".to_string())]
        } else {
            lan_addresses()?
        };
        addresses
            .into_iter()
            .map(|(ip, network)| {
                let url = format!("https://{ip}:{}/{}/", self.port, self.shared.token);
                let qr_svg = qr_svg(&url)?;
                Ok(Link { address: ip.to_string(), network, url, qr_svg })
            })
            .collect()
    }
}

impl Drop for PhoneMic {
    fn drop(&mut self) {
        self.handle.shutdown();
    }
}

fn bind(loopback_only: bool, port: u16) -> io::Result<TcpListener> {
    let ip = if loopback_only { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
    let mut last_error = None;
    for candidate in port..port.saturating_add(PORT_ATTEMPTS) {
        match TcpListener::bind((ip, candidate)) {
            Ok(listener) => return Ok(listener),
            Err(err) => last_error = Some(err),
        }
    }
    Err(last_error.unwrap_or_else(|| io::Error::other("no port to try")))
}

/// Private IPv4 addresses, the one used for the internet (Wi-Fi or a phone's
/// hotspot) first and virtual adapters last.
fn lan_addresses() -> io::Result<Vec<(Ipv4Addr, String)>> {
    let main = default_route_address();
    let mut found: Vec<(Ipv4Addr, String)> = if_addrs::get_if_addrs()?
        .into_iter()
        .filter_map(|interface| match interface.ip() {
            IpAddr::V4(ip) if ip.is_private() => Some((ip, interface.name)),
            _ => None,
        })
        .collect();
    found.sort_by_key(|(ip, name)| (Some(*ip) != main, is_virtual_adapter(name), name.clone()));
    Ok(found)
}

fn is_virtual_adapter(name: &str) -> bool {
    let name = name.to_lowercase();
    ["vethernet", "wsl", "virtualbox", "vmware", "hyper-v", "docker"].iter().any(|v| name.contains(v))
}

/// Connecting a UDP socket sends nothing; it only makes the system pick a route.
fn default_route_address() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(8, 8, 8, 8), 80)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) => Some(ip),
        IpAddr::V6(_) => None,
    }
}

fn qr_svg(text: &str) -> io::Result<String> {
    let code = qrcode::QrCode::new(text).map_err(io::Error::other)?;
    Ok(code.render::<qrcode::render::svg::Color>().min_dimensions(200, 200).build())
}

// ─── Certificate and token ───────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
struct Identity {
    token: String,
    certificate: String,
    key: String,
}

impl Identity {
    fn load_or_create(dir: &Path) -> io::Result<Self> {
        let file = dir.join("phone-mic.json");
        if let Some(identity) = fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok()) {
            if identity.token.len() == 32 && identity.tls().is_ok() {
                return Ok(identity);
            }
        }
        let identity = Self::create()?;
        fs::create_dir_all(dir)?;
        fs::write(&file, serde_json::to_vec(&identity)?)?;
        Ok(identity)
    }

    fn create() -> io::Result<Self> {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|err| io::Error::other(err.to_string()))?;
        let token = bytes.iter().map(|b| format!("{b:02x}")).collect();

        let key = rcgen::KeyPair::generate().map_err(io::Error::other)?;
        let mut params =
            rcgen::CertificateParams::new(vec!["petalo.local".to_string()]).map_err(io::Error::other)?;
        params.distinguished_name.push(rcgen::DnType::CommonName, "Petalo phone microphone");
        params.not_before = rcgen::date_time_ymd(2025, 1, 1);
        params.not_after = rcgen::date_time_ymd(2045, 1, 1);
        let certificate = params.self_signed(&key).map_err(io::Error::other)?;
        Ok(Self { token, certificate: certificate.pem(), key: key.serialize_pem() })
    }

    fn tls(&self) -> io::Result<RustlsConfig> {
        use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
        let certificate = CertificateDer::from_pem_slice(self.certificate.as_bytes()).map_err(io::Error::other)?;
        let key = PrivateKeyDer::from_pem_slice(self.key.as_bytes()).map_err(io::Error::other)?;
        // The provider is named here because the app links more than one.
        let mut config =
            rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
                .with_safe_default_protocol_versions()
                .map_err(io::Error::other)?
                .with_no_client_auth()
                .with_single_cert(vec![certificate], key)
                .map_err(io::Error::other)?;
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(RustlsConfig::from_config(Arc::new(config)))
    }
}

// ─── Routes ──────────────────────────────────────────────────────────────────

fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/{token}/", get(page))
        .route("/{token}/ws", any(connect))
        .route("/{token}/take/{take}", post(receive_take))
        .with_state(shared)
}

async fn page(State(shared): State<Arc<Shared>>, UrlPath(token): UrlPath<String>) -> Response {
    if token != shared.token {
        return StatusCode::NOT_FOUND.into_response();
    }
    let headers = [
        (header::CACHE_CONTROL, "no-store"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::X_FRAME_OPTIONS, "DENY"),
    ];
    (headers, Html(PAGE)).into_response()
}

async fn connect(
    State(shared): State<Arc<Shared>>,
    UrlPath(token): UrlPath<String>,
    upgrade: WebSocketUpgrade,
) -> Response {
    if token != shared.token {
        return StatusCode::NOT_FOUND.into_response();
    }
    upgrade.max_message_size(16 * 1024).on_upgrade(move |socket| talk_to_phone(shared, socket))
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum FromPhone {
    Level { level: f32 },
    Started { take: String },
    Record,
    Stop,
    Redo,
    Error { message: String },
}

async fn talk_to_phone(shared: Arc<Shared>, socket: WebSocket) {
    let me = shared.next_connection.fetch_add(1, Ordering::Relaxed);
    let mut newest = shared.newest.subscribe();
    let mut state = shared.state.subscribe();
    shared.newest.send_replace(me);
    (shared.on_event)(Event::Connected);

    let (mut to_phone, mut from_phone) = socket.split();
    // The current state goes out first; after that, every change.
    state.mark_changed();
    loop {
        tokio::select! {
            _ = async { newest.wait_for(|id| *id != me).await.is_ok() } => {
                // Another page took over: tell this one not to come back.
                let _ = to_phone.send(Message::text(r#"{"replaced":true}"#)).await;
                let _ = to_phone.close().await;
                return;
            }
            _ = state.changed() => {
                let Ok(message) = serde_json::to_string(&*state.borrow_and_update()) else { break };
                if to_phone.send(Message::text(message)).await.is_err() {
                    break;
                }
            }
            message = tokio::time::timeout(SILENT_PHONE, from_phone.next()) => {
                let Ok(Some(Ok(message))) = message else { break };
                let Message::Text(text) = message else { continue };
                let Ok(message) = serde_json::from_str::<FromPhone>(&text) else { continue };
                (shared.on_event)(match message {
                    FromPhone::Level { level } => Event::Level { level: level.clamp(0.0, 1.0) },
                    FromPhone::Started { take } => Event::Started { take },
                    FromPhone::Record => Event::RecordPressed,
                    FromPhone::Stop => Event::StopPressed,
                    FromPhone::Redo => Event::RedoPressed,
                    FromPhone::Error { message } => {
                        Event::PhoneError { message: message.chars().take(300).collect() }
                    }
                });
            }
        }
    }
    if *shared.newest.borrow() == me {
        (shared.on_event)(Event::Disconnected);
    }
}

fn is_take_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

async fn receive_take(
    State(shared): State<Arc<Shared>>,
    UrlPath((token, take)): UrlPath<(String, String)>,
    body: Body,
) -> Response {
    if token != shared.token {
        return StatusCode::NOT_FOUND.into_response();
    }
    if !is_take_id(&take) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let part = shared.takes_dir.join(format!("{take}.part"));
    match save_wav(&part, body).await {
        Ok(()) => {}
        Err(err) => {
            let _ = tokio::fs::remove_file(&part).await;
            return (StatusCode::BAD_REQUEST, err.to_string()).into_response();
        }
    }
    let path = shared.takes_dir.join(format!("{take}.wav"));
    if let Err(err) = tokio::fs::rename(&part, &path).await {
        return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response();
    }
    (shared.on_event)(Event::Take { take, path });
    StatusCode::NO_CONTENT.into_response()
}

/// Write the upload to disk. A half-received file is an error, not a short take:
/// the sizes in the WAV header have to match what arrived.
async fn save_wav(path: &Path, body: Body) -> io::Result<()> {
    let mut file = tokio::fs::File::create(path).await?;
    let mut stream = body.into_data_stream();
    let mut head = Vec::with_capacity(12);
    let mut size = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(io::Error::other)?;
        size += chunk.len() as u64;
        if size > MAX_TAKE_BYTES {
            return Err(io::Error::other("the take is too long"));
        }
        if head.len() < 12 {
            head.extend_from_slice(&chunk[..chunk.len().min(12 - head.len())]);
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    let is_wav = head.len() == 12 && &head[..4] == b"RIFF" && &head[8..] == b"WAVE";
    if !is_wav {
        return Err(io::Error::other("not a WAV file"));
    }
    let declared = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as u64 + 8;
    if declared != size {
        return Err(io::Error::other(format!("expected {declared} bytes, got {size}")));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
