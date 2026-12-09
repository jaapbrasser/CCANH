import type { components } from "../api/schema";

type Scheme = components["schemas"]["Scheme"];

export interface CameraEndpoint {
  scheme: Scheme;
  host: string;
  port: number;
}

/** The camera's own web interface, e.g. `http://192.0.2.10:80/`. Never carries credentials. */
export function cameraUrl({ scheme, host, port }: CameraEndpoint): string {
  // IPv6 literals need brackets in a URL.
  const h = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${scheme}://${h}:${port}/`;
}
