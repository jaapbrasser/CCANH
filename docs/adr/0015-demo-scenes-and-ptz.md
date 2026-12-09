# ADR 0015: Demo scenes and simulated PTZ

- Status: accepted
- Date: 2026-12-09
- Phase: 13 (issue #41)

## Context

Demo mode showed ffmpeg test patterns (colour bars, a Mandelbrot zoom). For
demos and training the owner wanted it to look like the real site: low-poly
animations of cranes, ships, containers, about eight of them. The PTZ pad
(ADR 0013) was accepted by demo PTZ cameras but the picture didn't move.

SPEC §12.3 requires demo video to go through the same stream manager and
egress as real cameras, with no encoder at runtime, so the server can't
render a moving camera view on the fly. Two options were weighed (in the
issue): **A**, pre-render each PTZ scene at a grid of view positions and switch
clips at keyframes; **B**, keep one clip per scene and let the player crop and
scale it to a view the server reports. The owner chose **B**.

## Decisions

### Scenes

- Eight scenes, drawn for this project as SVG in
  `scripts/demo-scenes/scenes.mjs`: ship-to-shore crane, yard with a gantry
  crane, straddle carriers, gate lane, harbour entrance at sunset, quay at
  night, rail terminal, perimeter fence. Every motion repeats exactly every
  8 s, so the clips loop without a jump (the cranes move a container one way
  in the first 4 s and back in the next 4 s).
- `render.mjs` draws the frames with headless Chromium (Playwright, already a
  frontend dev dependency) and pipes them as PNG straight into one ffmpeg per
  scene, which writes both profiles; no frames are stored. Format unchanged:
  Annex-B with AUDs, Main profile, no B-frames, 2 s GOP; main 1280×720 @ 25
  fps (700 kbit/s), grid 640×360 @ 15 fps (200 kbit/s). Eight scenes come to
  about 6 MB embedded (was 1.2 MB). No timestamp overlay: the UI shows the
  camera name, and text would scale with the PTZ zoom.
- Each fleet camera has a scene by host (`catalog::scene`); a test checks every
  scene is shown by at least one healthy camera. Other demo cameras get one by
  address hash.

### Simulated PTZ (option B)

- `PtzView` (`providers`): pan and tilt -1..1, zoom 1.25..4, plus the speed of
  each per second. It is a position and a velocity, so a client can animate
  between messages and the server only speaks when the movement changes.
- `CameraProvider::ptz_view()`, default `None`. The DemoProvider keeps a view
  per host in a process-wide map (like the restart state), starting at zoom
  1.6 so there is room to pan; `ptz_move` folds the elapsed movement into the
  position and sets the new speeds (full speed: the pan range in 4 s, zoom
  +1 per second), always within the limits. The contract suite checks that a
  reported view follows the move and stays in range.
- `PtzControl` gets the event bus and publishes `Event::PtzView` after a
  camera takes a command, including the watchdog's stop. It goes out as the
  `ptz_view` WebSocket message on the `camera_status` topic (ADR 0007), which
  every signed-in client already subscribes to.
- `GET /api/v1/cameras/{id}/ptz/view` (viewer) returns the current view, or
  `null` for real cameras and cameras without PTZ, so a player opened later
  starts at the right place.
- Frontend: `streaming/ptzView.ts` keeps the latest view per camera, fetches
  the initial one only in demo mode, and `LivePlayer` applies it as a CSS
  transform (`scale` + `translate`, `object-cover`) on the video element,
  animated with `requestAnimationFrame` while the view moves. The DOM is not
  re-rendered per frame and nothing changes for real cameras.

## Consequences

- PTZ in demo mode is smooth and costs no extra video, but it is a crop of a
  1280×720 picture: at 4× the image is soft. Acceptable for a demo.
- The view is per server process and resets on restart, as demo data does.
- Viewers of the same camera see the same movement; the video stream stays
  shared.
- Rejected: option A (real video per view position) would have meant coarse
  steps and several times the embedded size.
