//! Camera discovery (SPEC §5). Admin only. Scans run as `discovery` tasks;
//! results are registered only when an admin approves them.

use std::collections::HashMap;

use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use super::error::{ApiError, Problem};
use super::extract::{JsonBody, PathParam};
use crate::audit::{self, action, Event as AuditEvent, Outcome};
use crate::auth::{AdminUser, ClientIp};
use crate::cameras::{
    self, CameraSettings, CameraSummary, CredentialInput, NewCamera, Scheme, TlsMode,
};
use crate::discovery::{self, prober, ranges::Ranges, DiscoveryJob, DiscoveryJobDetail};
use crate::events::Event;
use crate::organization::groups;
use crate::secret::{ExposeSecret, SecretString};
use crate::settings::MAX_SCAN_ADDRESSES;
use crate::tasks::Creator;
use crate::AppState;

#[derive(Debug, Deserialize, ToSchema)]
pub struct DiscoveryRanges {
    /// IPv4 CIDR blocks, single addresses or dash ranges
    /// (`192.0.2.0/24`, `192.0.2.7`, `192.0.2.10-20`). Entries may hold
    /// several, separated by commas, spaces or newlines.
    pub ranges: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DiscoveryPreview {
    pub address_count: u64,
    /// The configured cap (runtime setting `discovery.max_addresses`).
    pub max_addresses: u32,
    /// More than the cap: starting needs `confirm_large: true`.
    pub needs_confirmation: bool,
    /// More than the hard ceiling: can't be scanned at all.
    pub too_large: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct StartDiscovery {
    pub ranges: Vec<String>,
    /// Required to scan more addresses than `discovery.max_addresses`.
    #[serde(default)]
    pub confirm_large: bool,
}

fn parse(inputs: &[String]) -> Result<Ranges, ApiError> {
    Ranges::parse(inputs).map_err(|e| ApiError::BadRequest(e.to_string()))
}

fn preview_of(state: &AppState, ranges: &Ranges) -> DiscoveryPreview {
    let max = state.settings.current().discovery.max_addresses;
    let n = ranges.count();
    DiscoveryPreview {
        address_count: n,
        max_addresses: max,
        needs_confirmation: n > u64::from(max),
        too_large: n > u64::from(MAX_SCAN_ADDRESSES),
    }
}

/// Count the addresses ranges cover and check them against the caps,
/// without starting anything.
///
/// Required role: admin.
#[utoipa::path(
    post,
    path = "/discovery/preview",
    operation_id = "preview_discovery",
    tag = "discovery",
    request_body = DiscoveryRanges,
    responses(
        (status = 200, description = "Address count and caps", body = DiscoveryPreview),
        (status = 400, description = "A range can't be parsed", body = Problem),
        (status = 401, description = "Not signed in", body = Problem),
        (status = 403, description = "Not an admin", body = Problem),
    )
)]
pub async fn preview(
    _admin: AdminUser,
    State(state): State<AppState>,
    JsonBody(body): JsonBody<DiscoveryRanges>,
) -> Result<Json<DiscoveryPreview>, ApiError> {
    let ranges = parse(&body.ranges)?;
    Ok(Json(preview_of(&state, &ranges)))
}

/// Start scanning ranges for AXIS devices.
///
/// Required role: admin. Runs as a `discovery` task (202). Results and
/// progress stream on the `discovery` WebSocket topic; cancel with
/// `POST /tasks/{id}/cancel`. Nothing is registered automatically. Audited.
#[utoipa::path(
    post,
    path = "/discovery/jobs",
    operation_id = "start_discovery",
    tag = "discovery",
    request_body = StartDiscovery,
    responses(
        (status = 202, description = "Scan started", body = DiscoveryJob),
        (status = 400, description = "Invalid ranges, or too many addresses without confirmation", body = Problem),
        (status = 401, description = "Not signed in", body = Problem),
        (status = 403, description = "Not an admin", body = Problem),
    )
)]
pub async fn start(
    admin: AdminUser,
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    JsonBody(body): JsonBody<StartDiscovery>,
) -> Result<(StatusCode, Json<DiscoveryJob>), ApiError> {
    let ranges = parse(&body.ranges)?;
    let p = preview_of(&state, &ranges);
    if p.too_large {
        return Err(ApiError::BadRequest(format!(
            "These ranges cover {} addresses; one scan can cover at most {MAX_SCAN_ADDRESSES}.",
            p.address_count
        )));
    }
    if p.needs_confirmation && !body.confirm_large {
        return Err(ApiError::BadRequest(format!(
            "These ranges cover {} addresses, more than the limit of {}. Confirm to scan them anyway.",
            p.address_count, p.max_addresses
        )));
    }
    let count = u32::try_from(p.address_count).unwrap_or(u32::MAX);
    let settings = state.settings.current().discovery;
    let prober = prober::for_mode(state.config.mode);
    let (db, bus) = (state.db.clone(), state.events.clone());
    // The job row must exist before the scan stores results.
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<()>();
    let creator = Creator {
        id: admin.id,
        username: admin.username.clone(),
    };
    let task = state
        .tasks
        .spawn("discovery", None, Some(creator), move |ctx| async move {
            if ready_rx.await.is_err() {
                return Err(crate::tasks::TaskFailure::internal(
                    "the scan could not be recorded",
                ));
            }
            discovery::run(db, bus, prober, ranges, settings, ctx).await
        })
        .await?;
    let created = discovery::create_job(&state.db, task.id, &body.ranges, count).await;
    // Dropping the sender (on error) makes the task fail instead of hanging.
    if created.is_ok() {
        let _ = ready_tx.send(());
    }
    created?;
    audit::record(
        &state.db,
        AuditEvent::new(action::DISCOVERY_START, Outcome::Success)
            .actor(Some(admin.id), &admin.username)
            .target("discovery", task.id)
            .ip(ip)
            .details(serde_json::json!({
                "ranges": body.ranges, "address_count": count, "confirmed_large": body.confirm_large,
            })),
    )
    .await?;
    let job = discovery::get_job(&state.db, task.id)
        .await?
        .ok_or(ApiError::NotFound)?
        .job;
    Ok((StatusCode::ACCEPTED, Json(job)))
}

/// Recent discovery jobs, newest first (up to 20).
///
/// Required role: admin.
#[utoipa::path(
    get,
    path = "/discovery/jobs",
    operation_id = "list_discovery_jobs",
    tag = "discovery",
    responses(
        (status = 200, description = "Recent jobs", body = Vec<DiscoveryJob>),
        (status = 401, description = "Not signed in", body = Problem),
        (status = 403, description = "Not an admin", body = Problem),
    )
)]
pub async fn list(
    _admin: AdminUser,
    State(state): State<AppState>,
) -> Result<Json<Vec<DiscoveryJob>>, ApiError> {
    Ok(Json(discovery::list_jobs(&state.db, 20).await?))
}

/// A job with its results, duplicates flagged against current cameras.
///
/// Required role: admin.
#[utoipa::path(
    get,
    path = "/discovery/jobs/{id}",
    operation_id = "get_discovery_job",
    tag = "discovery",
    params(("id" = Uuid, Path, description = "Job (task) ID")),
    responses(
        (status = 200, description = "The job and its results", body = DiscoveryJobDetail),
        (status = 401, description = "Not signed in", body = Problem),
        (status = 403, description = "Not an admin", body = Problem),
        (status = 404, description = "No such job", body = Problem),
    )
)]
pub async fn get(
    _admin: AdminUser,
    State(state): State<AppState>,
    PathParam(id): PathParam<Uuid>,
) -> Result<Json<DiscoveryJobDetail>, ApiError> {
    discovery::get_job(&state.db, id)
        .await?
        .map(Json)
        .ok_or(ApiError::NotFound)
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RegisterDiscovered {
    /// Results to register (up to 500).
    pub result_ids: Vec<Uuid>,
    /// Credentials for all of them (none, a shared set, or inline: each
    /// camera then gets its own private copy).
    #[serde(default)]
    pub credentials: Option<CredentialInput>,
    #[serde(default)]
    pub group_ids: Vec<Uuid>,
    #[serde(default = "default_true")]
    pub monitoring_enabled: bool,
    /// Allow Basic authentication over plain HTTP for the results found on
    /// HTTP (ignored for HTTPS ones). Omit to use the camera defaults setting.
    #[serde(default)]
    pub allow_basic_over_http: Option<bool>,
    /// Text to append to a camera's own name (` - ` in between), by result id:
    /// 1-60 characters each. Results without an entry keep their usual name.
    #[serde(default)]
    pub name_suffixes: HashMap<Uuid, String>,
}

/// Longest name suffix, leaving room for the camera's own name.
const MAX_SUFFIX_LEN: usize = 60;

/// Trim and check the name suffixes of a registration.
fn validate_suffixes(body: &RegisterDiscovered) -> Result<HashMap<Uuid, String>, ApiError> {
    body.name_suffixes
        .iter()
        .map(|(id, suffix)| {
            let suffix = suffix.trim();
            if !body.result_ids.contains(id) {
                return Err(ApiError::BadRequest(
                    "name suffix for a result that isn't selected".into(),
                ));
            }
            if suffix.is_empty() || suffix.chars().count() > MAX_SUFFIX_LEN {
                return Err(ApiError::BadRequest(format!(
                    "name suffixes must be 1 to {MAX_SUFFIX_LEN} characters"
                )));
            }
            Ok((*id, suffix.to_owned()))
        })
        .collect()
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RegisteredResult {
    pub result_id: Uuid,
    pub camera: CameraSummary,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SkippedResult {
    pub result_id: Uuid,
    pub reason: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RegisterOutcome {
    pub registered: Vec<RegisteredResult>,
    pub skipped: Vec<SkippedResult>,
}

fn copy_credentials(c: &Option<CredentialInput>) -> Option<CredentialInput> {
    c.as_ref().map(|c| match c {
        CredentialInput::None => CredentialInput::None,
        CredentialInput::Set { id } => CredentialInput::Set { id: *id },
        CredentialInput::Inline { username, password } => CredentialInput::Inline {
            username: username.clone(),
            password: SecretString::from(password.expose_secret().to_owned()),
        },
    })
}

/// Register approved results as cameras.
///
/// Required role: admin. Results already registered (from this scan or as a
/// duplicate of an existing camera) are skipped with a reason. HTTPS devices
/// are pinned to the certificate fingerprint seen during the scan. Each new
/// camera is audited.
#[utoipa::path(
    post,
    path = "/discovery/jobs/{id}/register",
    operation_id = "register_discovered",
    tag = "discovery",
    params(("id" = Uuid, Path, description = "Job (task) ID")),
    request_body = RegisterDiscovered,
    responses(
        (status = 200, description = "What was registered and what was skipped", body = RegisterOutcome),
        (status = 400, description = "Invalid selection or groups", body = Problem),
        (status = 401, description = "Not signed in", body = Problem),
        (status = 403, description = "Not an admin", body = Problem),
        (status = 404, description = "No such job", body = Problem),
    )
)]
pub async fn register(
    admin: AdminUser,
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    PathParam(id): PathParam<Uuid>,
    JsonBody(body): JsonBody<RegisterDiscovered>,
) -> Result<Json<RegisterOutcome>, ApiError> {
    if body.result_ids.is_empty() || body.result_ids.len() > 500 {
        return Err(ApiError::BadRequest(
            "select between 1 and 500 results".into(),
        ));
    }
    let suffixes = validate_suffixes(&body)?;
    let org = super::organization::org_error;
    groups::ensure_exist(&state.db, &body.group_ids)
        .await
        .map_err(org)?;
    if discovery::get_job(&state.db, id).await?.is_none() {
        return Err(ApiError::NotFound);
    }
    let results = discovery::by_id(discovery::classified_results(&state.db, id).await?);
    let defaults = state.settings.current().camera_defaults;
    let allow_basic = body
        .allow_basic_over_http
        .unwrap_or(defaults.allow_basic_over_http);

    let mut out = RegisterOutcome {
        registered: Vec::new(),
        skipped: Vec::new(),
    };
    for rid in crate::organization::unique(&body.result_ids) {
        let skip = |reason: String| SkippedResult {
            result_id: rid,
            reason,
        };
        let Some(d) = results.get(&rid) else {
            out.skipped.push(skip("not a result of this scan".into()));
            continue;
        };
        if d.registered_camera_id.is_some() {
            out.skipped
                .push(skip("already registered from this scan".into()));
            continue;
        }
        if let Some(dup) = &d.duplicate_of {
            let reason = match &dup.camera_name {
                Some(name) => format!("already registered as \"{name}\""),
                None => "the same device appears earlier in this scan".into(),
            };
            out.skipped.push(skip(reason));
            continue;
        }
        // The camera's own name, or none: then it shows its address until the
        // first identity check fills the name in (issue #14).
        let name = cameras::auto_name(&crate::providers::DeviceInfo {
            device_name: d.device_name.clone(),
            model: d.model.clone(),
            serial_number: d.serial_number.clone(),
            hostname: d.hostname.clone(),
            ..Default::default()
        });
        // With a suffix the name is final, so an unnamed camera uses its address.
        let name = match suffixes.get(&rid) {
            Some(suffix) => {
                let base = name.unwrap_or_else(|| cameras::address_label(&d.ip, d.port, d.scheme));
                Some(cameras::name_with_suffix(&base, suffix))
            }
            None => name,
        };
        let https = d.scheme == Scheme::Https;
        let pin = https.then(|| d.tls_fingerprint_sha256.clone()).flatten();
        let new = NewCamera {
            name,
            host: d.ip.clone(),
            port: Some(d.port),
            scheme: Some(d.scheme),
            // Pin the certificate seen during the scan, now that the admin has
            // approved the device; otherwise the default certificate check.
            tls_mode: pin.is_some().then_some(TlsMode::Pinned),
            tls_pinned_sha256: pin,
            monitoring_enabled: body.monitoring_enabled,
            credentials: copy_credentials(&body.credentials),
            allow_basic_over_http: Some(!https && allow_basic),
            group_ids: Vec::new(),
        };
        let (settings, credentials) = match CameraSettings::from_new(new, &defaults) {
            Ok(v) => v,
            Err(e) => {
                out.skipped.push(skip(e.to_string()));
                continue;
            }
        };
        let created =
            match cameras::create(&state.db, &*state.credentials, &settings, credentials).await {
                Ok(c) => c,
                Err(cameras::CameraError::Duplicate) => {
                    out.skipped.push(skip(
                        "a camera with this address and port already exists".into(),
                    ));
                    continue;
                }
                Err(e) => return Err(super::cameras::camera_error(e)),
            };
        let cid = created.summary.id;
        if !body.group_ids.is_empty() {
            groups::set_for_camera(&state.db, cid, &body.group_ids)
                .await
                .map_err(org)?;
        }
        discovery::mark_registered(&state.db, rid, cid).await?;
        let camera = cameras::get(&state.db, cid)
            .await?
            .ok_or(ApiError::NotFound)?;
        let mut details = super::cameras::settings_json(&camera);
        if let Some(obj) = details.as_object_mut() {
            obj.insert("source".into(), serde_json::json!("discovery"));
            obj.insert("discovery_job".into(), serde_json::json!(id));
        }
        audit::record(
            &state.db,
            AuditEvent::new(action::CAMERA_CREATE, Outcome::Success)
                .actor(Some(admin.id), &admin.username)
                .target("camera", cid)
                .ip(ip)
                .details(details),
        )
        .await?;
        state.events.publish(Event::CameraChanged {
            camera: camera.summary.clone(),
        });
        out.registered.push(RegisteredResult {
            result_id: rid,
            camera: camera.summary,
        });
    }
    Ok(Json(out))
}

/// Most devices one credential test checks (the first ones selected).
pub const MAX_CREDENTIAL_TESTS: usize = 20;
/// Devices tested at once, so a test never floods the network or camera accounts.
const CREDENTIAL_TEST_CONCURRENCY: usize = 4;

#[derive(Debug, Deserialize, ToSchema)]
pub struct TestDiscoveredCredentials {
    /// Results to test (1–20).
    pub result_ids: Vec<Uuid>,
    /// The credentials registration would use (none, a shared set, or inline).
    pub credentials: CredentialInput,
    /// Same meaning as in registration; omit to use the camera defaults setting.
    #[serde(default)]
    pub allow_basic_over_http: Option<bool>,
}

/// The outcome for one device.
#[derive(Debug, Serialize, ToSchema)]
pub struct CredentialTestOutcome {
    pub result_id: Uuid,
    pub ip: String,
    /// The camera accepted the credentials (an authenticated request succeeded).
    pub ok: bool,
    pub error_category: Option<crate::providers::ErrorCategory>,
    /// Short reason when not ok; never contains secrets.
    pub message: Option<String>,
}

/// `result` of a `test_credentials` task.
#[derive(Debug, Serialize, ToSchema)]
pub struct CredentialTestResult {
    pub results: Vec<CredentialTestOutcome>,
}

type CredentialTarget = (
    Uuid,
    String,
    std::sync::Arc<dyn crate::providers::CameraProvider>,
);

async fn test_one((result_id, ip, provider): CredentialTarget) -> CredentialTestOutcome {
    // Stream profiles need at least a Viewer account: one authenticated request.
    let (ok, error_category, message) = match provider.get_stream_info().await {
        Ok(_) => (true, None, None),
        Err(e) => (false, Some(e.category()), Some(e.to_string())),
    };
    CredentialTestOutcome {
        result_id,
        ip,
        ok,
        error_category,
        message,
    }
}

/// Check credentials against discovered devices before registering them.
///
/// Required role: admin. Runs as a background task (kind `test_credentials`):
/// returns 202 with the task; its `result` is a `CredentialTestResult`. Each
/// device gets one authenticated request with the same TLS and Basic-auth
/// settings registration would use; failed authentication is never retried.
/// Nothing is stored.
#[utoipa::path(
    post,
    path = "/discovery/jobs/{id}/test-credentials",
    operation_id = "test_discovered_credentials",
    tag = "discovery",
    params(("id" = Uuid, Path, description = "Discovery job id")),
    request_body = TestDiscoveredCredentials,
    responses(
        (status = 202, description = "Test started", body = crate::tasks::Task),
        (status = 400, description = "Invalid selection or credentials", body = Problem),
        (status = 401, description = "Not signed in", body = Problem),
        (status = 403, description = "Not an admin", body = Problem),
        (status = 404, description = "No such job", body = Problem),
    )
)]
pub async fn test_credentials(
    admin: AdminUser,
    State(state): State<AppState>,
    PathParam(id): PathParam<Uuid>,
    JsonBody(body): JsonBody<TestDiscoveredCredentials>,
) -> Result<(StatusCode, Json<crate::tasks::Task>), ApiError> {
    if body.result_ids.is_empty() || body.result_ids.len() > MAX_CREDENTIAL_TESTS {
        return Err(ApiError::BadRequest(format!(
            "select between 1 and {MAX_CREDENTIAL_TESTS} results to test"
        )));
    }
    if discovery::get_job(&state.db, id).await?.is_none() {
        return Err(ApiError::NotFound);
    }
    let results = discovery::by_id(discovery::classified_results(&state.db, id).await?);
    let defaults = state.settings.current().camera_defaults;
    let allow_basic = body
        .allow_basic_over_http
        .unwrap_or(defaults.allow_basic_over_http);
    let credentials = super::credentials::resolve_for_test(&state, body.credentials).await?;
    let factory = state.providers();

    let mut targets = Vec::new();
    for rid in &body.result_ids {
        let d = results
            .get(rid)
            .ok_or_else(|| ApiError::BadRequest("not a result of this scan".into()))?;
        let https = d.scheme == Scheme::Https;
        // As registration would: pin the scanned certificate, else the default check.
        let tls = match (https, d.tls_fingerprint_sha256.as_deref()) {
            (true, Some(fp)) => cameras::tls_policy(TlsMode::Pinned, Some(fp)),
            _ => cameras::tls_policy(defaults.tls_mode, None),
        };
        let target = crate::providers::ProviderTarget {
            host: d.ip.clone(),
            port: d.port,
            https,
            tls,
            credentials: credentials.clone(),
            allow_basic_over_http: !https && allow_basic,
        };
        let entry: CredentialTarget = (*rid, d.ip.clone(), factory.create(&target));
        targets.push(entry);
    }

    let creator = Creator {
        id: admin.id,
        username: admin.username.clone(),
    };
    let total = u32::try_from(targets.len()).unwrap_or(u32::MAX);
    // Boxed up front: keeps the spawned future's type concrete (a generic
    // closure over `dyn` trips rustc's higher-ranked Send check).
    let tests: Vec<futures_util::future::BoxFuture<'static, CredentialTestOutcome>> = targets
        .into_iter()
        .map(|t| Box::pin(test_one(t)) as futures_util::future::BoxFuture<'static, _>)
        .collect();
    let task = state
        .tasks
        .spawn(
            "test_credentials",
            None,
            Some(creator),
            move |ctx| async move {
                use futures_util::StreamExt;
                ctx.progress(0, Some(total), "Testing credentials").await;
                let mut tests =
                    futures_util::stream::iter(tests).buffer_unordered(CREDENTIAL_TEST_CONCURRENCY);
                let mut out = Vec::new();
                loop {
                    let next = tokio::select! {
                        () = ctx.cancel.cancelled() => break,
                        n = tests.next() => n,
                    };
                    let Some(outcome) = next else { break };
                    out.push(outcome);
                    let done = u32::try_from(out.len()).unwrap_or(u32::MAX);
                    ctx.progress(done, Some(total), "Testing credentials").await;
                }
                out.sort_by(|a, b| a.ip.cmp(&b.ip));
                serde_json::to_value(CredentialTestResult { results: out })
                    .map_err(|e| crate::tasks::TaskFailure::internal(e.to_string()))
            },
        )
        .await?;
    Ok((StatusCode::ACCEPTED, Json(task)))
}
