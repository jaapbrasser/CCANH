import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../api/client";
import { useHealth } from "../api/health";
import type { components } from "../api/schema";

/**
 * Demo PTZ (issue #41, ADR 0015): simulated PTZ cameras keep a virtual view
 * that moves at the commanded speed. The demo video itself doesn't move, so
 * the player crops and scales it to that view. Real cameras have no view.
 */
export type PtzView = components["schemas"]["PtzView"];

export const MIN_ZOOM = 1.25;
export const MAX_ZOOM = 4;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The view `secs` later, within the limits (mirrors the server). */
export function advance(v: PtzView, secs: number): PtzView {
  return {
    ...v,
    pan: clamp(v.pan + v.pan_speed * secs, -1, 1),
    tilt: clamp(v.tilt + v.tilt_speed * secs, -1, 1),
    zoom: clamp(v.zoom + v.zoom_speed * secs, MIN_ZOOM, MAX_ZOOM),
  };
}

export const isMoving = (v: PtzView) => v.pan_speed !== 0 || v.tilt_speed !== 0 || v.zoom_speed !== 0;

/** CSS transform showing `v` of a picture that fills its element. */
export function viewTransform(v: PtzView): string {
  const travel = (1 - 1 / v.zoom) / 2; // how far the centre can move, as a fraction of the picture
  const x = -v.pan * travel * 100;
  const y = v.tilt * travel * 100;
  return `scale(${v.zoom.toFixed(4)}) translate(${x.toFixed(3)}%, ${y.toFixed(3)}%)`;
}

/** A view with the moment it was received (performance.now()). */
export interface TimedView {
  view: PtzView;
  at: number;
}

const live = new Map<string, TimedView>();
const listeners = new Set<() => void>();

/** Record a `ptz_view` message from the live socket. */
export function setPtzView(cameraId: string, view: PtzView, at = performance.now()): void {
  live.set(cameraId, { view, at });
  listeners.forEach((l) => l());
}

/** Forget every view (tests, sign-out). */
export function clearPtzViews(): void {
  live.clear();
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/**
 * The simulated view of `cameraId`, or null (real cameras, cameras without
 * PTZ, not demo mode). Only asks the server in demo mode.
 */
export function usePtzView(cameraId: string): TimedView | null {
  const { data: health } = useHealth();
  const demo = health?.mode === "demo";
  const fromSocket = useSyncExternalStore(subscribe, () => live.get(cameraId));
  const initial = useQuery({
    queryKey: ["ptz-view", cameraId],
    queryFn: () => unwrap(api.GET("/api/v1/cameras/{id}/ptz/view", { params: { path: { id: cameraId } } })),
    enabled: demo && !fromSocket,
    staleTime: Infinity,
  });
  // Seed the store once, so later messages and this agree on the start time.
  const fetched = initial.data?.view;
  useEffect(() => {
    if (fetched && !live.has(cameraId)) setPtzView(cameraId, fetched);
  }, [cameraId, fetched]);
  if (!demo) return null;
  return fromSocket ?? null;
}
