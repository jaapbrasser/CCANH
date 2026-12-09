//! Server startup shared by the `crane` and `cranedemo` executables: logging,
//! TLS, database, demo seeding, state and serving until shutdown.
//!
//! Lives outside the library because it uses `anyhow`, which is reserved for
//! the executables (both include this file as a module).

use anyhow::Context;
use tokio_util::sync::CancellationToken;

use crane::config::{Config, Mode};
use crane::{storage, telemetry, tls, AppState};

/// Called once the server is about to accept connections, with its base URL
/// (e.g. `http://127.0.0.1:8080/`).
pub type OnReady = Box<dyn FnOnce(&str) + Send>;

/// Run the server until `shutdown` is cancelled (or, with `listen_for_signals`,
/// until Ctrl+C / SIGTERM / console close). With `listener` the caller has
/// already bound the socket; otherwise `config.socket_addr()` is bound.
pub async fn run(
    config: Config,
    listener: Option<tokio::net::TcpListener>,
    shutdown: CancellationToken,
    listen_for_signals: bool,
    on_ready: Option<OnReady>,
) -> anyhow::Result<()> {
    let _telemetry = telemetry::init(&config)?;

    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        mode = ?config.mode,
        data_dir = %config.data_dir.display(),
        "starting crane"
    );

    let tls = tls::load(&config).context("setting up TLS")?;
    match &tls {
        Some(setup) => tracing::info!(
            certificate = %setup.cert_path.display(),
            sha256 = %setup.fingerprint_sha256,
            generated = setup.generated,
            "TLS enabled; verify this fingerprint when the browser asks"
        ),
        None if !config.server.bind.is_loopback() => tracing::warn!(
            bind = %config.server.bind,
            "serving plain HTTP on a non-loopback address; traffic (including passwords) \
             is not encrypted. Set server.tls.mode to \"files\" or \"self_signed\""
        ),
        None => {}
    }

    let db_path = config.database_path();
    let demo = config.mode == Mode::Demo;
    if demo && !config.demo_keep_state {
        crane::demo::reset_database_file(&db_path)?;
    }
    let db = storage::connect(&db_path)
        .await
        .with_context(|| format!("opening database {}", db_path.display()))?;
    crane::dashboards::normalize_layouts(&db)
        .await
        .context("converting dashboards to 2×2 or 3×3")?;
    let credentials = crane::credentials::platform_store(&config.data_dir)
        .context("setting up the camera credential store")?;
    tracing::info!(store = credentials.name(), "camera credential store ready");
    if demo {
        let seeded = crane::demo::seed(&db, &*credentials).await?;
        tracing::warn!(
            database = %db_path.display(),
            seeded_users = seeded.users,
            seeded_cameras = seeded.cameras,
            "DEMO MODE: simulated cameras only; demo accounts are admin/crane-demo-admin \
             and viewer/crane-demo-viewer"
        );
    }

    let addr = config.socket_addr();
    let listener = match listener {
        Some(l) => l,
        None => tokio::net::TcpListener::bind(addr)
            .await
            .with_context(|| format!("binding to {addr}"))?,
    };
    let local = listener.local_addr().unwrap_or(addr);
    let scheme = if tls.is_some() { "https" } else { "http" };
    tracing::info!(address = %local, "listening on {scheme}://{local}");

    let state = AppState::new(config, db, credentials);
    state
        .settings
        .load(&state.db)
        .await
        .context("loading runtime settings")?;
    let interrupted = state.tasks.mark_interrupted().await?;
    if interrupted > 0 {
        tracing::warn!(
            count = interrupted,
            "marked tasks interrupted by the last shutdown as failed"
        );
    }
    if let Some(token) = state.issue_setup_token_if_needed().await? {
        // SPEC §14.2: the one-time token goes to the console and the log.
        tracing::warn!(
            setup_token = %token,
            "no users exist: open {scheme}://{local}/setup and enter this one-time setup token, \
             or stop the server and run `crane --create-admin <username>`"
        );
        eprintln!(
            "\n  First-run setup: open {scheme}://{local}/setup\n  One-time setup token: {token}\n"
        );
    }

    if listen_for_signals {
        tokio::spawn(wait_for_signal(shutdown.clone()));
    }
    if let Some(ready) = on_ready {
        ready(&format!("{scheme}://{local}/"));
    }

    crane::serve(listener, state, tls.map(|t| t.config), shutdown).await?;
    tracing::info!("shutdown complete");
    Ok(())
}

/// Cancel `token` on Ctrl+C (and SIGTERM on Unix).
async fn wait_for_signal(token: CancellationToken) {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            tracing::error!(error = %err, "failed to listen for Ctrl+C");
            std::future::pending::<()>().await;
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut sig) => {
                sig.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "failed to listen for SIGTERM");
                std::future::pending::<()>().await;
            }
        }
    };
    // Windows: closing the console window (CTRL_CLOSE_EVENT) gives the
    // process a few seconds, enough to shut down cleanly.
    #[cfg(windows)]
    let terminate = async {
        match tokio::signal::windows::ctrl_close() {
            Ok(mut sig) => {
                sig.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "failed to listen for console close");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(any(unix, windows)))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
    tracing::info!("shutdown signal received");
    token.cancel();
}
