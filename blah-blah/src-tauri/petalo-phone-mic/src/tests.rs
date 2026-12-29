use super::*;
use std::sync::Mutex;
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message as WsMessage;

/// The routes over plain HTTP (TLS is covered by perf/e2e/phoneMic.e2e.mjs).
struct Server {
    shared: Arc<Shared>,
    address: SocketAddr,
    events: Arc<Mutex<Vec<Event>>>,
    dir: PathBuf,
}

impl Server {
    async fn start(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("petalo-phone-mic-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let shared = Arc::new(Shared {
            token: "secret".into(),
            takes_dir: dir.clone(),
            on_event: Arc::new(move |event| sink.lock().unwrap().push(event)),
            state: watch::Sender::new(PageState::default()),
            newest: watch::Sender::new(0),
            next_connection: AtomicU64::new(1),
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_ttl(64).unwrap();
        let std_listener = listener.into_std().unwrap();
        tokio::spawn(axum_server::from_tcp(std_listener).unwrap().serve(router(shared.clone()).into_make_service()));
        Self { shared, address, events, dir }
    }

    async fn request(&self, head: &str, body: &[u8]) -> String {
        let mut stream = TcpStream::connect(self.address).await.unwrap();
        let head = format!("{head} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", body.len());
        stream.write_all(head.as_bytes()).await.unwrap();
        stream.write_all(body).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    async fn phone(&self) -> tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>> {
        tokio_tungstenite::connect_async(format!("ws://{}/secret/ws", self.address)).await.unwrap().0
    }

    async fn wait_for(&self, event: Event) {
        for _ in 0..200 {
            if self.events.lock().unwrap().contains(&event) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("no {event:?} in {:?}", self.events.lock().unwrap());
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn wav(samples: usize) -> Vec<u8> {
    let data = samples * 2;
    let mut bytes = b"RIFF".to_vec();
    bytes.extend((36 + data as u32).to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    bytes.resize(44 + data, 0);
    bytes
}

async fn next_text<S>(socket: &mut S) -> String
where
    S: futures_util::Stream<Item = Result<WsMessage, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    socket.next().await.unwrap().unwrap().into_text().unwrap().to_string()
}

#[tokio::test]
async fn nothing_answers_without_the_token() {
    let server = Server::start("token").await;
    assert!(server.request("GET /secret/", b"").await.starts_with("HTTP/1.1 200"));
    assert!(server.request("GET /wrong/", b"").await.starts_with("HTTP/1.1 404"));
    assert!(server.request("GET /", b"").await.starts_with("HTTP/1.1 404"));
    assert!(server.request("POST /wrong/take/a", &wav(4)).await.starts_with("HTTP/1.1 404"));
    let refused = tokio_tungstenite::connect_async(format!("ws://{}/wrong/ws", server.address)).await;
    assert!(refused.is_err());
    assert!(server.events.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_take_is_saved_and_announced() {
    let server = Server::start("take").await;
    let bytes = wav(100_000);
    assert!(server.request("POST /secret/take/take-1", &bytes).await.starts_with("HTTP/1.1 204"));
    let path = server.dir.join("take-1.wav");
    assert_eq!(fs::read(&path).unwrap(), bytes);
    server.wait_for(Event::Take { take: "take-1".into(), path }).await;
}

#[tokio::test]
async fn broken_uploads_and_bad_names_leave_nothing_behind() {
    let server = Server::start("broken").await;
    let mut cut = wav(1000);
    cut.truncate(500);
    assert!(server.request("POST /secret/take/cut", &cut).await.starts_with("HTTP/1.1 400"));
    assert!(server.request("POST /secret/take/text", b"hello, not audio").await.starts_with("HTTP/1.1 400"));
    assert!(server.request("POST /secret/take/..%2Fescape", &wav(4)).await.starts_with("HTTP/1.1 400"));
    assert_eq!(fs::read_dir(&server.dir).unwrap().count(), 0);
    assert!(server.events.lock().unwrap().is_empty());
}

#[tokio::test]
async fn the_phone_follows_the_recording_state() {
    let server = Server::start("state").await;
    let mut phone = server.phone().await;
    server.wait_for(Event::Connected).await;
    assert_eq!(next_text(&mut phone).await, r#"{"recording":null,"canRedo":false}"#);

    phone.send(WsMessage::text(r#"{"type":"record"}"#)).await.unwrap();
    server.wait_for(Event::RecordPressed).await;
    server.shared.state.send_modify(|state| state.recording = Some("t1".into()));
    assert_eq!(next_text(&mut phone).await, r#"{"recording":"t1","canRedo":false}"#);
    phone.send(WsMessage::text(r#"{"type":"started","take":"t1"}"#)).await.unwrap();
    server.wait_for(Event::Started { take: "t1".into() }).await;

    // Gone and back while recording: the state is told again.
    drop(phone);
    server.wait_for(Event::Disconnected).await;
    let mut phone = server.phone().await;
    assert_eq!(next_text(&mut phone).await, r#"{"recording":"t1","canRedo":false}"#);
}

#[tokio::test]
async fn the_newest_page_is_the_microphone() {
    let server = Server::start("newest").await;
    let mut first = server.phone().await;
    next_text(&mut first).await;
    let mut second = server.phone().await;
    next_text(&mut second).await;
    assert_eq!(next_text(&mut first).await, r#"{"replaced":true}"#);
    second.send(WsMessage::text(r#"{"type":"stop"}"#)).await.unwrap();
    server.wait_for(Event::StopPressed).await;
    assert!(!server.events.lock().unwrap().contains(&Event::Disconnected));
}

#[tokio::test]
async fn the_address_survives_a_restart() {
    let dir = std::env::temp_dir().join(format!("petalo-phone-mic-{}-restart", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let config = || Config { state_dir: dir.clone(), takes_dir: dir.join("takes"), loopback_only: true, port: 47900 };
    let first = PhoneMic::start(config(), Arc::new(|_| {})).await.unwrap();
    let link = first.links().unwrap().remove(0);
    assert!(link.url.starts_with("https://127.0.0.1:"));
    assert!(link.qr_svg.contains("<svg"));
    // A second app at the same time takes the next port.
    let other = PhoneMic::start(config(), Arc::new(|_| {})).await.unwrap();
    assert_ne!(other.links().unwrap()[0].url, link.url);
    drop((first, other));
    tokio::time::sleep(Duration::from_millis(200)).await;
    let again = PhoneMic::start(config(), Arc::new(|_| {})).await.unwrap();
    assert_eq!(again.links().unwrap()[0].url, link.url);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn only_private_addresses_are_offered_and_the_main_one_comes_first() {
    let addresses = lan_addresses().unwrap();
    println!("{addresses:?}");
    assert!(addresses.iter().all(|(ip, _)| ip.is_private()));
    if let Some(main) = default_route_address().filter(|ip| ip.is_private()) {
        assert_eq!(addresses[0].0, main);
    }
}
