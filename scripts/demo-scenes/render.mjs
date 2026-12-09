// Render the demo scenes (scenes.mjs) with headless Chromium and encode them
// with ffmpeg, piping PNG frames straight in (nothing is written but the
// clips). Used by scripts/gen-demo-clips.ps1.
//
//   node scripts/demo-scenes/render.mjs <out-dir> [scene ...]
//
// Writes <out-dir>/<scene>-main.h264 (1280x720 @ 25 fps, 700 kbit/s) and
// <scene>-grid.h264 (640x360 @ 15 fps, 200 kbit/s): H.264 Annex-B with access
// unit delimiters, Main profile, no B-frames, 2 s GOP (SPEC §12.3).
// Playwright comes from frontend/node_modules (npm ci in frontend/ first).
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LOOP, SCENES, W, H } from "./scenes.mjs";

const FPS = 25;
export const PROFILES = [
  { name: "main", width: 1280, height: 720, fps: 25, bitrate: "700k" },
  { name: "grid", width: 640, height: 360, fps: 15, bitrate: "200k" },
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { chromium } = await import(pathToFileURL(join(root, "frontend/node_modules/playwright/index.mjs")).href);

const [outDir, ...only] = process.argv.slice(2);
if (!outDir) {
  console.error("usage: render.mjs <out-dir> [scene ...]");
  process.exit(2);
}
const names = only.length ? only : Object.keys(SCENES);

/** One ffmpeg reading PNGs on stdin and writing both profiles. */
function encoder(scene) {
  const split = PROFILES.map((_, i) => `[v${i}]`).join("");
  const chains = PROFILES.map(
    (p, i) => `[v${i}]scale=${p.width}:${p.height}:flags=lanczos,fps=${p.fps}[o${i}]`,
  ).join(";");
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
    "-filter_complex", `[0:v]split=${PROFILES.length}${split};${chains}`,
  ];
  PROFILES.forEach((p, i) => {
    const gop = 2 * p.fps;
    args.push(
      "-map", `[o${i}]`,
      "-c:v", "libx264", "-profile:v", "main", "-pix_fmt", "yuv420p", "-preset", "slow", "-bf", "0",
      "-b:v", p.bitrate, "-maxrate", p.bitrate, "-bufsize", p.bitrate,
      "-x264-params", `aud=1:keyint=${gop}:min-keyint=${gop}:scenecut=0`,
      "-f", "h264", join(outDir, `${scene}-${p.name}.h264`),
    );
  });
  const proc = spawn("ffmpeg", args, { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((ok, fail) =>
    proc.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited with ${code} for ${scene}`)))),
  );
  return { stdin: proc.stdin, done };
}

const write = (stream, buf) =>
  new Promise((ok, fail) => stream.write(buf, (e) => (e ? fail(e) : ok())));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.setContent(`<canvas id="c" width="${W}" height="${H}"></canvas>`);
try {
  for (const name of names) {
    const draw = SCENES[name];
    if (!draw) throw new Error(`unknown scene ${name}`);
    const enc = encoder(name);
    const frames = Math.round(LOOP * FPS);
    for (let i = 0; i < frames; i++) {
      const png = await page.evaluate(async (src) => {
        const img = new Image();
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(src);
        await img.decode();
        const c = document.getElementById("c");
        const ctx = c.getContext("2d");
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        return c.toDataURL("image/png").split(",")[1];
      }, draw(i / FPS));
      await write(enc.stdin, Buffer.from(png, "base64"));
    }
    enc.stdin.end();
    await enc.done;
    console.log(`  ${name}: ${frames} frames`);
  }
} finally {
  await browser.close();
}
