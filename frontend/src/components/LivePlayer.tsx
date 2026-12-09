import { useEffect, useRef, useState } from "react";
import { attachPlayer, mseSupported } from "../streaming/player";
import { streams, type StreamState } from "../streaming/registry";
import { usePausedWhenHidden } from "../streaming/visibility";
import { advance, isMoving, usePtzView, viewTransform } from "../streaming/ptzView";

const OVERLAY: Partial<Record<StreamState | "unsupported", string>> = {
  connecting: "Connecting…",
  starting: "Starting stream…",
  reconnecting: "Reconnecting to camera…",
  failed: "Live video unavailable",
  stopped: "Stream stopped",
  unsupported: "Live video not supported",
};

/** Live video for a camera. Players of the same camera and profile share one stream. */
export function LivePlayer({
  cameraId,
  profile,
  purpose = "detail",
  label,
  pauseWhenHidden = false,
  fill = false,
}: {
  cameraId: string;
  /** Stream profile; omit to let the server choose for `purpose`. */
  profile?: string;
  purpose?: "detail" | "grid";
  label: string;
  /** Disconnect after a few seconds off-screen or in a hidden tab (dashboard tiles). */
  pauseWhenHidden?: boolean;
  /** Fill the parent instead of keeping a 16:9 box. */
  fill?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const paused = usePausedWhenHidden(box, pauseWhenHidden);
  const supported = mseSupported();
  const [state, setState] = useState<StreamState | "unsupported">(supported ? "connecting" : "unsupported");
  const [message, setMessage] = useState<string | null>(
    supported ? null : "This browser can't play live video (Media Source Extensions missing).",
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // Don't open a connection this browser can't play.
    if (!video.current || !supported || paused) return;
    const conn = streams.connection(cameraId, profile, purpose);
    return attachPlayer(video.current, conn, {
      onState: (s, m) => {
        setState(s);
        setMessage(m);
      },
    });
  }, [cameraId, profile, purpose, attempt, supported, paused]);

  // Demo PTZ cameras: crop and scale the picture to the simulated view,
  // animating while it moves (ADR 0015). Styles are set directly, so the
  // animation doesn't re-render React.
  const ptz = usePtzView(cameraId);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (!ptz) {
      el.style.transform = "";
      return;
    }
    const apply = () => {
      el.style.transform = viewTransform(advance(ptz.view, (performance.now() - ptz.at) / 1000));
    };
    apply();
    if (!isMoving(ptz.view)) return;
    let frame = requestAnimationFrame(function tick() {
      apply();
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [ptz]);

  const overlay = paused
    ? "Paused while not visible"
    : state === "running" || state === "draining"
      ? null
      : OVERLAY[state];
  const canRetry = !paused && (state === "failed" || state === "stopped");

  return (
    <div ref={box} className={`relative w-full overflow-hidden rounded bg-black ${fill ? "h-full" : "aspect-video"}`}>
      <video ref={video} aria-label={`Live video: ${label}`} className={`h-full w-full ${ptz ? "object-cover" : "object-contain"}`}
        data-ptz-view={ptz ? "demo" : undefined}
        muted playsInline autoPlay />
      {overlay && (
        <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 p-4 text-center text-sm text-slate-200">
          <span className="font-medium">{overlay}</span>
          {message && !paused && <span className="max-w-md text-xs text-slate-400">{message}</span>}
          {canRetry && (
            <button
              type="button"
              className="rounded border border-slate-500 px-3 py-1 text-xs hover:bg-slate-800"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}
