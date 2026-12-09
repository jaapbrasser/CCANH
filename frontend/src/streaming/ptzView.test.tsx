import { act, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { renderWithQuery } from "../test/render";
import { server } from "../test/server";
import {
  advance,
  clearPtzViews,
  isMoving,
  setPtzView,
  usePtzView,
  viewTransform,
  type PtzView,
} from "./ptzView";

const HOME: PtzView = { pan: 0, tilt: 0, zoom: 1.6, pan_speed: 0, tilt_speed: 0, zoom_speed: 0 };

describe("demo PTZ view", () => {
  afterEach(clearPtzViews);

  it("advances at its speeds and stops at the limits", () => {
    const moving = { ...HOME, pan_speed: 0.5, tilt_speed: -0.25, zoom_speed: 1 };
    expect(isMoving(moving)).toBe(true);
    expect(isMoving(HOME)).toBe(false);
    const later = advance(moving, 1);
    expect(later.pan).toBeCloseTo(0.5);
    expect(later.tilt).toBeCloseTo(-0.25);
    expect(later.zoom).toBeCloseTo(2.6);
    const far = advance(moving, 100);
    expect([far.pan, far.tilt, far.zoom]).toEqual([1, -1, 4]);
    expect(advance({ ...HOME, zoom_speed: -1 }, 100).zoom).toBe(1.25);
  });

  it("crops to the view: centred at home, shifted when panned or tilted", () => {
    expect(viewTransform(HOME)).toBe("scale(1.6000) translate(0.000%, 0.000%)");
    // Zoom 2 shows half the picture; full right pan moves the centre a quarter.
    expect(viewTransform({ ...HOME, zoom: 2, pan: 1 })).toBe("scale(2.0000) translate(-25.000%, 0.000%)");
    expect(viewTransform({ ...HOME, zoom: 2, tilt: 1 })).toBe("scale(2.0000) translate(0.000%, 25.000%)");
  });

  function Probe({ id }: { id: string }) {
    const v = usePtzView(id);
    return <span data-testid="view">{v ? `zoom ${v.view.zoom}` : "none"}</span>;
  }

  const health = (mode: string) =>
    http.get("/api/v1/health", () =>
      HttpResponse.json({ status: "ok", version: "0.5.0", mode, uptime_seconds: 1, checks: {} }),
    );

  it("fetches the view in demo mode, then follows the live socket", async () => {
    server.use(
      health("demo"),
      http.get("/api/v1/cameras/:id/ptz/view", () => HttpResponse.json({ view: HOME })),
    );
    renderWithQuery(<Probe id="cam-1" />);
    expect(await screen.findByText("zoom 1.6")).toBeInTheDocument();
    act(() => setPtzView("cam-1", { ...HOME, zoom: 3 }));
    expect(screen.getByTestId("view")).toHaveTextContent("zoom 3");
  });

  it("has no view outside demo mode, even for a socket message", async () => {
    let asked = false;
    server.use(
      health("production"),
      http.get("/api/v1/cameras/:id/ptz/view", () => {
        asked = true;
        return HttpResponse.json({ view: HOME });
      }),
    );
    renderWithQuery(<Probe id="cam-2" />);
    act(() => setPtzView("cam-2", HOME));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("view")).toHaveTextContent("none");
    expect(asked).toBe(false);
  });
});
