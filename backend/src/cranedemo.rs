//! `cranedemo` executable (#42): double-click to run CCANH in demo mode on
//! this computer and open it in the default browser.
//!
//! It is the same server as `crane`, always in demo mode: no config file or
//! `CRANE_*` environment is read, it listens on 127.0.0.1 only, and it keeps
//! its data apart from a production install. If the preferred port is taken
//! (for example by the CCANH service) it uses the next free one. Starting it
//! again while it runs just opens the browser at the running instance.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use anyhow::Context;
use clap::Parser;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;

use crane::config::{Config, Mode};

mod startup;

/// Preferred port; the next [`PORT_ATTEMPTS`] - 1 ports are tried after it.
const DEFAULT_PORT: u16 = 8080;
const PORT_ATTEMPTS: u16 = 10;
/// Records the port of the running instance, in the data directory.
const INSTANCE_FILE: &str = "cranedemo.instance";
const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

#[derive(Debug, Parser)]
#[command(
    name = "cranedemo",
    version,
    about = "CCANH demo: runs the server in demo mode on this computer and opens it in the browser"
)]
struct Cli {
    /// Port to listen on. Without it, 8080 or the next free port is used.
    #[arg(long)]
    port: Option<u16>,

    /// Don't open the browser.
    #[arg(long)]
    no_browser: bool,

    /// Data directory (default: %LOCALAPPDATA%\CCANH\demo on Windows).
    #[arg(long, value_name = "DIR")]
    data_dir: Option<PathBuf>,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(err) => return fail(&format!("failed to start async runtime: {err}")),
    };
    match runtime.block_on(run(cli)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            tracing::error!(error = format!("{err:#}"), "fatal error");
            fail(&format!("{err:#}"))
        }
    }
}

/// Print the error and, on Windows, keep the console window open so someone
/// who double-clicked the exe can read it.
fn fail(message: &str) -> ExitCode {
    eprintln!("\n  CCANH demo could not start: {message}\n");
    #[cfg(windows)]
    {
        use std::io::IsTerminal;
        if std::io::stdin().is_terminal() {
            eprintln!("  Press Enter to close this window.");
            let _ = std::io::stdin().read_line(&mut String::new());
        }
    }
    ExitCode::FAILURE
}

async fn run(cli: Cli) -> anyhow::Result<()> {
    let data_dir = cli.data_dir.clone().unwrap_or_else(default_data_dir);
    std::fs::create_dir_all(&data_dir)
        .with_context(|| format!("creating {}", data_dir.display()))?;

    if let Some(url) = running_instance(&data_dir).await {
        println!("\n  The CCANH demo is already running at {url}\n");
        if !cli.no_browser {
            open_browser(&url);
        }
        return Ok(());
    }

    let listener = bind(cli.port).await?;
    let port = listener
        .local_addr()
        .context("reading the bound port")?
        .port();
    let config = demo_config(data_dir.clone(), port)?;
    let instance_file = data_dir.join(INSTANCE_FILE);
    std::fs::write(&instance_file, port.to_string())
        .with_context(|| format!("writing {}", instance_file.display()))?;

    let open = !cli.no_browser;
    let on_ready: startup::OnReady = Box::new(move |url: &str| {
        print_banner(url);
        if open {
            open_browser(url);
        }
    });
    let result = startup::run(
        config,
        Some(listener),
        CancellationToken::new(),
        true,
        Some(on_ready),
    )
    .await;
    // Only remove the file if it is still ours (a later instance may have
    // replaced a file it judged stale).
    if std::fs::read_to_string(&instance_file).ok().as_deref() == Some(&port.to_string()) {
        let _ = std::fs::remove_file(&instance_file);
    }
    result
}

/// `%LOCALAPPDATA%\CCANH\demo` on Windows; elsewhere the XDG data directory.
/// Never the production data directory.
fn default_data_dir() -> PathBuf {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return PathBuf::from(local).join("CCANH").join("demo");
    }
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
        return PathBuf::from(xdg).join("ccanh").join("demo");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("ccanh")
            .join("demo");
    }
    PathBuf::from("cranedemo-data")
}

/// Built-in defaults in demo mode, loopback only, plain HTTP (the default),
/// quiet console. Deliberately ignores config.toml and `CRANE_*`.
fn demo_config(data_dir: PathBuf, port: u16) -> anyhow::Result<Config> {
    let mut config = Config {
        mode: Mode::Demo,
        data_dir,
        ..Config::default()
    };
    config.server.bind = LOOPBACK;
    config.server.port = port;
    config.logging.level = "warn".into();
    config.validate()?;
    Ok(config)
}

/// Bind on 127.0.0.1. An explicit port must be free; otherwise try 8080 and
/// the following ports, then any free port.
async fn bind(explicit: Option<u16>) -> anyhow::Result<TcpListener> {
    if let Some(port) = explicit {
        let addr = SocketAddr::new(LOOPBACK, port);
        if answers(addr).await {
            anyhow::bail!("port {port} is in use");
        }
        return TcpListener::bind(addr)
            .await
            .with_context(|| format!("binding to {addr}"));
    }
    for port in candidate_ports(DEFAULT_PORT) {
        if let Some(listener) = try_bind(port).await {
            return Ok(listener);
        }
    }
    TcpListener::bind(SocketAddr::new(LOOPBACK, 0))
        .await
        .context("binding to a free port on 127.0.0.1")
}

fn candidate_ports(first: u16) -> impl Iterator<Item = u16> {
    (0..PORT_ATTEMPTS).filter_map(move |i| first.checked_add(i))
}

/// Bind `port` on 127.0.0.1 unless something already answers there. The
/// connect check matters on Windows, where binding 127.0.0.1 can succeed even
/// though another program (e.g. the CCANH service) listens on 0.0.0.0.
async fn try_bind(port: u16) -> Option<TcpListener> {
    let addr = SocketAddr::new(LOOPBACK, port);
    if answers(addr).await {
        return None;
    }
    TcpListener::bind(addr).await.ok()
}

/// Whether something accepts connections at `addr`.
async fn answers(addr: SocketAddr) -> bool {
    tokio::time::timeout(Duration::from_millis(300), TcpStream::connect(addr))
        .await
        .is_ok_and(|r| r.is_ok())
}

/// The URL of a CCANH demo already running from this data directory: its
/// instance file names a port where a server answers `/api/v1/health` with
/// `mode: demo`. A stale file (crash, or another program on that port) is
/// ignored.
async fn running_instance(data_dir: &Path) -> Option<String> {
    let port: u16 = std::fs::read_to_string(data_dir.join(INSTANCE_FILE))
        .ok()?
        .trim()
        .parse()
        .ok()?;
    let body = tokio::time::timeout(Duration::from_secs(2), health(port))
        .await
        .ok()??;
    let json: serde_json::Value = serde_json::from_str(&body).ok()?;
    (json.get("mode")?.as_str()? == "demo").then(|| format!("http://127.0.0.1:{port}/"))
}

/// GET /api/v1/health over plain HTTP/1.0; returns the body.
async fn health(port: u16) -> Option<String> {
    let mut stream = TcpStream::connect(SocketAddr::new(LOOPBACK, port))
        .await
        .ok()?;
    stream
        .write_all(b"GET /api/v1/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .ok()?;
    let mut response = Vec::new();
    stream
        .take(64 * 1024)
        .read_to_end(&mut response)
        .await
        .ok()?;
    let text = String::from_utf8(response).ok()?;
    let (_, body) = text.split_once("\r\n\r\n")?;
    Some(body.to_owned())
}

fn print_banner(url: &str) {
    println!(
        "\n  CCANH demo is running at {url}\n\n  \
         Simulated cameras only. Sign in as\n    \
         admin  / crane-demo-admin   (administrator)\n    \
         viewer / crane-demo-viewer  (viewer)\n\n  \
         Close this window or press Ctrl+C to stop.\n"
    );
}

/// Open `url` in the default browser. Failure only costs the convenience.
fn open_browser(url: &str) {
    #[cfg(windows)]
    let result = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(url).spawn();
    #[cfg(not(any(windows, target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(url).spawn();
    if let Err(err) = result {
        tracing::warn!(error = %err, "could not open the browser");
        println!("  Open {url} in your browser.");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_ports_stop_at_the_top_of_the_range() {
        assert_eq!(
            candidate_ports(8080).collect::<Vec<_>>(),
            (8080..8090).collect::<Vec<_>>()
        );
        assert_eq!(
            candidate_ports(65534).collect::<Vec<_>>(),
            vec![65534, 65535]
        );
    }

    #[test]
    fn demo_config_is_demo_on_loopback() {
        let config = demo_config(PathBuf::from("x"), 8081).unwrap();
        assert_eq!(config.mode, Mode::Demo);
        assert!(config.server.bind.is_loopback());
        assert_eq!(config.server.port, 8081);
        assert!(!config.tls_enabled());
        assert!(config.database_path().ends_with("demo.db"));
    }

    #[tokio::test]
    async fn try_bind_skips_a_port_that_is_in_use() {
        let taken = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let port = taken.local_addr().unwrap().port();
        assert!(try_bind(port).await.is_none());
        drop(taken);
        assert!(try_bind(port).await.is_some());
    }

    #[tokio::test]
    async fn explicit_port_in_use_is_an_error() {
        let taken = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let port = taken.local_addr().unwrap().port();
        assert!(bind(Some(port)).await.is_err());
    }

    /// Answer one connection with a fixed HTTP response.
    async fn fake_server(body: &'static str) -> u16 {
        let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut s, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = s.read(&mut buf).await;
                let reply =
                    format!("HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{body}");
                let _ = s.write_all(reply.as_bytes()).await;
            }
        });
        port
    }

    #[tokio::test]
    async fn finds_a_running_demo_instance() {
        let dir = tempfile::tempdir().unwrap();
        let port = fake_server(r#"{"status":"ok","mode":"demo"}"#).await;
        std::fs::write(dir.path().join(INSTANCE_FILE), port.to_string()).unwrap();
        assert_eq!(
            running_instance(dir.path()).await,
            Some(format!("http://127.0.0.1:{port}/"))
        );
    }

    #[tokio::test]
    async fn ignores_production_servers_and_stale_files() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(running_instance(dir.path()).await, None, "no file");

        let port = fake_server(r#"{"status":"ok","mode":"production"}"#).await;
        std::fs::write(dir.path().join(INSTANCE_FILE), port.to_string()).unwrap();
        assert_eq!(running_instance(dir.path()).await, None, "not a demo");

        let closed = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);
        std::fs::write(dir.path().join(INSTANCE_FILE), port.to_string()).unwrap();
        assert_eq!(
            running_instance(dir.path()).await,
            None,
            "nothing listening"
        );

        std::fs::write(dir.path().join(INSTANCE_FILE), "garbage").unwrap();
        assert_eq!(running_instance(dir.path()).await, None, "unreadable");
    }
}
