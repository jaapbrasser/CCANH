import { cameraUrl, type CameraEndpoint } from "./cameraUrl";

/**
 * A camera address that opens the camera's web interface in a new tab (#40).
 * `show` picks what's displayed; the link always uses the full URL. Clicks stop
 * here, so they never select a row or open a tile.
 */
export function CameraAddress({
  camera,
  show = "host-port",
  className = "",
}: {
  camera: CameraEndpoint;
  show?: "host" | "host-port" | "url";
  className?: string;
}) {
  const url = cameraUrl(camera);
  const text =
    show === "url" ? url.replace(/\/$/, "") : show === "host" ? camera.host : `${camera.host}:${camera.port}`;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open ${url} in a new tab`}
      className={`font-mono text-sky-300 hover:underline ${className}`}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {text}
    </a>
  );
}
