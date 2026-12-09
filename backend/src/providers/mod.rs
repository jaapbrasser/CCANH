//! Camera provider abstraction (SPEC §4.3).
//!
//! The application core only talks to cameras through [`CameraProvider`]. One
//! provider instance exists per registered camera, built by [`ProviderFactory`]
//! from the camera record and the run mode. Demo and production share every code
//! path above this trait (SPEC §1.1 principle 6).
//!
//! `Unsupported` is a normal result, not a failure: callers record it and carry on.

pub mod axis;
#[cfg(test)]
pub(crate) mod contract;
pub mod demo;
mod factory;

use std::fmt;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;

pub use factory::{ProviderFactory, ProviderTarget};

/// Error categories shared by the API, UI and retry policy (SPEC §10.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
pub enum ErrorCategory {
    Unreachable,
    Timeout,
    AuthFailed,
    TlsError,
    Unsupported,
    ProtocolError,
    RateLimited,
    Internal,
}

impl ErrorCategory {
    /// Whether retrying soon is reasonable. Auth failures are never retried in a
    /// tight loop: repeated attempts can lock out camera accounts (SPEC §10.4).
    pub fn is_retryable(self) -> bool {
        matches!(
            self,
            ErrorCategory::Unreachable | ErrorCategory::Timeout | ErrorCategory::RateLimited
        )
    }
}

/// Provider errors. Messages are short and must never contain credentials.
#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum ProviderError {
    #[error("not supported: {feature}")]
    Unsupported { feature: String },
    #[error("unreachable: {0}")]
    Unreachable(String),
    #[error("timed out: {0}")]
    Timeout(String),
    #[error("authentication failed: {0}")]
    AuthFailed(String),
    #[error("TLS error: {0}")]
    Tls(String),
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("rate limited: {0}")]
    RateLimited(String),
    #[error("internal error: {0}")]
    Internal(String),
}

impl ProviderError {
    pub fn unsupported(feature: impl Into<String>) -> Self {
        ProviderError::Unsupported {
            feature: feature.into(),
        }
    }

    pub fn category(&self) -> ErrorCategory {
        match self {
            ProviderError::Unsupported { .. } => ErrorCategory::Unsupported,
            ProviderError::Unreachable(_) => ErrorCategory::Unreachable,
            ProviderError::Timeout(_) => ErrorCategory::Timeout,
            ProviderError::AuthFailed(_) => ErrorCategory::AuthFailed,
            ProviderError::Tls(_) => ErrorCategory::TlsError,
            ProviderError::Protocol(_) => ErrorCategory::ProtocolError,
            ProviderError::RateLimited(_) => ErrorCategory::RateLimited,
            ProviderError::Internal(_) => ErrorCategory::Internal,
        }
    }
}

/// Basic network information, where the camera reports it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct NetworkInfo {
    pub ipv4_address: Option<String>,
    pub subnet_mask: Option<String>,
    pub gateway: Option<String>,
    pub dhcp: Option<bool>,
}

/// Device identification. Every field is optional: models differ.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct DeviceInfo {
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub firmware_version: Option<String>,
    pub serial_number: Option<String>,
    pub mac_address: Option<String>,
    pub device_name: Option<String>,
    pub hostname: Option<String>,
    pub network: Option<NetworkInfo>,
}

/// Result of a reachability + identity probe.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeResult {
    pub response_time_ms: u32,
    pub device: DeviceInfo,
}

/// Point-in-time status from the camera.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CameraStatus {
    pub response_time_ms: u32,
    pub uptime_seconds: Option<u64>,
}

/// Capability groups drive the sections of the camera detail page (SPEC §6.3):
/// a new group becomes a new section without a redesign.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityGroup {
    Device,
    Network,
    Video,
    Audio,
    Ptz,
    Io,
    Events,
    Storage,
    Analytics,
}

/// One capability (an API or feature) and whether this camera supports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Capability {
    /// Stable key, e.g. `video.h264` or `api.basic-device-info`.
    pub key: String,
    pub group: CapabilityGroup,
    pub label: String,
    pub supported: bool,
    /// API version, where applicable.
    pub version: Option<String>,
    /// Short extra information, e.g. why it's unsupported.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CameraCapabilities {
    pub items: Vec<Capability>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum VideoCodec {
    H264,
    H265,
    Mjpeg,
}

/// Identifies a stream profile on a camera, e.g. `"main"` or `"grid"`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(transparent)]
pub struct StreamProfileId(pub String);

impl fmt::Display for StreamProfileId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// A stream profile. AXIS profiles only carry the parameters an admin saved in
/// them, so codec and resolution may be unknown (the camera default applies).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct StreamProfile {
    /// Profile name used in stream requests. Empty for the camera's default stream.
    #[schema(value_type = String)]
    pub id: StreamProfileId,
    pub name: String,
    pub codec: Option<VideoCodec>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<u32>,
    pub bitrate_kbps: Option<u32>,
}

/// An upstream media source: codec parameters, then timestamped access units.
/// See [`crate::streaming::media`].
pub use crate::streaming::media::MediaSource;

/// Where a simulated PTZ camera is looking (demo mode, issue #41, ADR 0015).
/// Real cameras don't report one: their video moves by itself. The demo video
/// doesn't, so the UI crops and scales it to this view.
///
/// `pan` and `tilt` run from -1 (left/bottom) to 1 (right/top) across the
/// picture; `zoom` from 1.25 to 4 (1 would show the whole picture). The
/// speeds are per second and keep applying, within those limits, until the
/// next view arrives.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PtzView {
    pub pan: f64,
    pub tilt: f64,
    pub zoom: f64,
    pub pan_speed: f64,
    pub tilt_speed: f64,
    pub zoom_speed: f64,
}

impl PtzView {
    pub const MIN_ZOOM: f64 = 1.25;
    pub const MAX_ZOOM: f64 = 4.0;
    /// Pan/tilt travel per second at full speed (the whole range in 4 s).
    pub const PAN_RATE: f64 = 0.5;
    /// Zoom change per second at full speed.
    pub const ZOOM_RATE: f64 = 1.0;
    /// Where a demo PTZ camera starts.
    pub const HOME: PtzView = PtzView {
        pan: 0.0,
        tilt: 0.0,
        zoom: 1.6,
        pan_speed: 0.0,
        tilt_speed: 0.0,
        zoom_speed: 0.0,
    };

    /// The view `secs` later, kept within the limits.
    pub fn advanced(&self, secs: f64) -> PtzView {
        PtzView {
            pan: (self.pan + self.pan_speed * secs).clamp(-1.0, 1.0),
            tilt: (self.tilt + self.tilt_speed * secs).clamp(-1.0, 1.0),
            zoom: (self.zoom + self.zoom_speed * secs).clamp(Self::MIN_ZOOM, Self::MAX_ZOOM),
            ..*self
        }
    }

    /// The same position moving as `mv` says.
    pub fn moving(&self, mv: PtzMove) -> PtzView {
        let speed = |v: i8, rate: f64| f64::from(v) / f64::from(PtzMove::MAX_SPEED) * rate;
        PtzView {
            pan_speed: speed(mv.pan, Self::PAN_RATE),
            tilt_speed: speed(mv.tilt, Self::PAN_RATE),
            zoom_speed: speed(mv.zoom, Self::ZOOM_RATE),
            ..*self
        }
    }
}

/// Continuous pan/tilt/zoom speeds (issue #31), each -100..=100: positive pans
/// right, tilts up and zooms in. All zero stops. Cameras keep moving until
/// they get a stop.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
pub struct PtzMove {
    pub pan: i8,
    pub tilt: i8,
    pub zoom: i8,
}

impl PtzMove {
    pub const STOP: PtzMove = PtzMove {
        pan: 0,
        tilt: 0,
        zoom: 0,
    };
    pub const MAX_SPEED: i8 = 100;

    pub fn is_stop(&self) -> bool {
        *self == Self::STOP
    }

    /// Whether every speed is within -100..=100.
    pub fn in_range(&self) -> bool {
        [self.pan, self.tilt, self.zoom]
            .iter()
            .all(|v| (-Self::MAX_SPEED..=Self::MAX_SPEED).contains(v))
    }
}

/// The interface every camera integration implements (SPEC §4.3).
///
/// `async_trait` is used because providers are held as `dyn CameraProvider`.
/// Implementations must time out every network call and never block.
#[async_trait]
pub trait CameraProvider: Send + Sync {
    /// Reachability and identity.
    async fn probe(&self) -> Result<ProbeResult, ProviderError>;
    async fn get_device_info(&self) -> Result<DeviceInfo, ProviderError>;
    async fn get_status(&self) -> Result<CameraStatus, ProviderError>;
    async fn get_capabilities(&self) -> Result<CameraCapabilities, ProviderError>;
    async fn get_stream_info(&self) -> Result<Vec<StreamProfile>, ProviderError>;

    /// Open an upstream media source. Called ONLY by the stream manager.
    async fn open_stream(
        &self,
        profile: &StreamProfileId,
        cancel: CancellationToken,
    ) -> Result<Box<dyn MediaSource>, ProviderError>;

    /// Restart the camera (issue #33). Returns once the camera has accepted the
    /// request; it then goes offline while it reboots, which the status
    /// monitor sees as usual.
    async fn restart(&self) -> Result<(), ProviderError>;

    /// Start, change or stop continuous pan/tilt/zoom movement (issue #31).
    /// Cameras without PTZ answer `Unsupported`. Speeds are within range
    /// (callers check [`PtzMove::in_range`]).
    async fn ptz_move(&self, mv: PtzMove) -> Result<(), ProviderError>;

    /// Where a simulated PTZ camera is looking (demo mode, ADR 0015). Real
    /// cameras return `None`, the default.
    fn ptz_view(&self) -> Option<PtzView> {
        None
    }

    /// SHA-256 fingerprint of the certificate the camera presented on the last
    /// HTTPS connection, for "test connection" and pinning. `None` when not
    /// applicable (plain HTTP, simulated cameras).
    fn tls_fingerprint(&self) -> Option<String> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn categories_map_and_auth_is_not_retryable() {
        assert_eq!(
            ProviderError::unsupported("ptz").category(),
            ErrorCategory::Unsupported
        );
        assert_eq!(
            ProviderError::AuthFailed("401".into()).category(),
            ErrorCategory::AuthFailed
        );
        assert!(!ErrorCategory::AuthFailed.is_retryable());
        assert!(ErrorCategory::Timeout.is_retryable());
    }

    #[test]
    fn category_serializes_snake_case() {
        assert_eq!(
            serde_json::to_string(&ErrorCategory::AuthFailed).unwrap(),
            "\"auth_failed\""
        );
        assert_eq!(
            serde_json::to_string(&ErrorCategory::TlsError).unwrap(),
            "\"tls_error\""
        );
    }
}
