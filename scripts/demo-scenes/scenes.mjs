// Low-poly harbour scenes for demo mode (issue #41). Each scene is a function
// of time t (seconds, 0 <= t < LOOP) that returns an SVG drawing in a
// 1280x720 viewBox. Every motion repeats exactly every LOOP seconds, so the
// rendered clips loop without a jump. Drawn for this project: no third-party
// art. Rendered to video by render.mjs (scripts/gen-demo-clips.ps1).

export const LOOP = 8;
export const W = 1280;
export const H = 720;

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- helpers

/** Deterministic PRNG (mulberry32), so every frame draws the same polygons. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, k) => a + (b - a) * k;
const ease = (k) => (k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k));
/** 0..1 progress of t through [a, b], eased. */
const phase = (t, a, b) => ease((t - a) / (b - a));
/** A wave with a period that divides LOOP. */
const wave = (t, period, offset = 0) => Math.sin(((t + offset) / period) * TAU);

function hsl(h, s, l) {
  return `hsl(${h.toFixed(1)} ${s.toFixed(1)}% ${clamp(l, 0, 100).toFixed(1)}%)`;
}

const pts = (list) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const poly = (list, fill, extra = "") => `<polygon points="${pts(list)}" fill="${fill}" ${extra}/>`;
const rect = (x, y, w, h, fill, extra = "") =>
  `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" ${extra}/>`;
const line = (x1, y1, x2, y2, stroke, width = 2, extra = "") =>
  `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${stroke}" stroke-width="${width}" ${extra}/>`;
const circle = (x, y, r, fill, extra = "") =>
  `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}" ${extra}/>`;

/**
 * A low-poly band: a jittered grid split into triangles, each a shade of the
 * base colour. `shade(x, y, r)` returns [h, s, l] for a triangle centre.
 * `shimmer(i, t)` optionally shifts lightness over time (water).
 */
function facets(seed, x0, y0, x1, y1, cols, rows, shade, t = 0, shimmer = null) {
  const r = rng(seed);
  const grid = [];
  for (let j = 0; j <= rows; j++) {
    const row = [];
    for (let i = 0; i <= cols; i++) {
      const jx = i === 0 || i === cols ? 0 : (r() - 0.5) * 0.7;
      const jy = j === 0 || j === rows ? 0 : (r() - 0.5) * 0.7;
      row.push([x0 + ((i + jx) / cols) * (x1 - x0), y0 + ((j + jy) / rows) * (y1 - y0)]);
    }
    grid.push(row);
  }
  let out = "";
  let n = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = grid[j][i], b = grid[j][i + 1], c = grid[j + 1][i], d = grid[j + 1][i + 1];
      const tris = r() < 0.5 ? [[a, b, d], [a, d, c]] : [[a, b, c], [b, d, c]];
      for (const tri of tris) {
        const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
        const cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
        const [h, s, l] = shade(cx, cy, r());
        const dl = shimmer ? shimmer(n, t, cx, cy) : 0;
        // A hairline stroke in the same colour hides anti-aliasing seams.
        const fill = hsl(h, s, l + dl);
        out += poly(tri, fill, `stroke="${fill}" stroke-width="0.8"`);
        n++;
      }
    }
  }
  return out;
}

function sky(seed, top, bottom, yEnd = H * 0.55) {
  return facets(seed, 0, 0, W, yEnd, 10, 4, (x, y, r) => {
    const k = y / yEnd;
    return [lerp(top[0], bottom[0], k), lerp(top[1], bottom[1], k), lerp(top[2], bottom[2], k) + (r - 0.5) * 3];
  });
}

function water(seed, y0, y1, base, t, cols = 14, rows = 5) {
  return facets(
    seed, 0, y0, W, y1, cols, rows,
    (x, y, r) => [base[0], base[1], base[2] + (y - y0) / (y1 - y0) * -8 + (r - 0.5) * 6],
    t,
    (n, tt) => 3.5 * wave(tt, n % 2 ? 4 : 2, (n * 0.37) % 8),
  );
}

function ground(seed, y0, y1, base, cols = 12, rows = 3) {
  return facets(seed, 0, y0, W, y1, cols, rows, (x, y, r) => [base[0], base[1], base[2] + (r - 0.5) * 5]);
}

const CONTAINER_COLOURS = [
  [4, 62, 46], [205, 60, 38], [28, 80, 50], [150, 35, 34], [210, 12, 70], [45, 85, 52], [190, 55, 40], [0, 0, 35],
];

/** A container seen from the side: front face, darker top edge, ribs. */
function container(x, y, w, h, colour, light = 1) {
  const [hh, s, l] = colour;
  let out = rect(x, y, w, h, hsl(hh, s, l * light));
  out += poly([[x, y], [x + w, y], [x + w - 4, y + 5], [x + 4, y + 5]], hsl(hh, s, l * light + 10));
  const ribs = Math.max(3, Math.round(w / 14));
  for (let i = 1; i < ribs; i++) {
    const xx = x + (w * i) / ribs;
    out += line(xx, y + 6, xx, y + h - 3, hsl(hh, s, l * light - 8), 1.4);
  }
  out += rect(x, y + h - 3, w, 3, hsl(hh, s, l * light - 14));
  return out;
}

/** A stack of containers, `cols` wide and `tiers` high, colours from `seed`. */
function stack(seed, x, y, cols, tiers, cw, ch, light = 1, skip = () => false) {
  const r = rng(seed);
  let out = "";
  for (let i = 0; i < cols; i++) {
    const height = tiers - (r() < 0.3 ? 1 : 0);
    for (let j = 0; j < height; j++) {
      const c = CONTAINER_COLOURS[Math.floor(r() * CONTAINER_COLOURS.length)];
      if (skip(i, j)) continue;
      out += container(x + i * cw, y - (j + 1) * ch, cw - 2, ch - 2, c, light);
    }
  }
  return out;
}

function wheel(x, y, r) {
  return circle(x, y, r, "#1d2329") + circle(x, y, r * 0.45, "#6b7680");
}

/** A container truck facing right; the trailer optionally carries a container. */
function truck(x, y, scale = 1, cabColour = [210, 60, 45], load = null, light = 1) {
  const s = scale;
  let out = "";
  // Trailer chassis
  out += rect(x, y - 20 * s, 230 * s, 10 * s, "#2b3138");
  if (load) out += container(x + 4 * s, y - 70 * s, 222 * s, 50 * s, load, light);
  // Cab
  const [h, sa, l] = cabColour;
  out += poly(
    [[x + 236 * s, y - 12 * s], [x + 236 * s, y - 70 * s], [x + 282 * s, y - 70 * s], [x + 300 * s, y - 42 * s], [x + 300 * s, y - 12 * s]],
    hsl(h, sa, l * light),
  );
  out += poly([[x + 262 * s, y - 64 * s], [x + 282 * s, y - 64 * s], [x + 294 * s, y - 44 * s], [x + 262 * s, y - 44 * s]], hsl(200, 40, 75 * light));
  out += poly([[x + 236 * s, y - 70 * s], [x + 282 * s, y - 70 * s], [x + 276 * s, y - 76 * s], [x + 240 * s, y - 76 * s]], hsl(h, sa, l * light + 10));
  for (const wx of [30, 60, 190, 214, 278]) out += wheel(x + wx * s, y - 6 * s, 11 * s);
  return out;
}

function bird(x, y, t, size = 10, colour = "#2a3440") {
  const flap = wave(t, 0.5) * size * 0.5;
  return `<polyline points="${pts([[x - size, y - flap], [x, y], [x + size, y - flap]])}" fill="none" stroke="${colour}" stroke-width="2.2" stroke-linejoin="round"/>`;
}

function svg(body, bg = "#000") {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" shape-rendering="geometricPrecision"><rect width="${W}" height="${H}" fill="${bg}"/>${body}</svg>`;
}

/**
 * Ship-to-shore crane: legs on the quay, boom out over the ship, a trolley
 * and spreader on the boom. `trolleyX` is the spreader position along the
 * boom, `hoistY` the spreader height.
 */
function stsCrane(x, quayY, trolleyX, hoistY, cargo, colour = [12, 78, 50], light = 1) {
  const [h, s, l] = colour;
  const main = hsl(h, s, l * light);
  const dark = hsl(h, s, l * light - 12);
  const boomY = quayY - 420;
  let out = "";
  // Legs (A-frame, two pairs in perspective)
  out += poly([[x - 70, quayY], [x - 54, quayY], [x - 10, boomY], [x - 26, boomY]], dark);
  out += poly([[x + 90, quayY], [x + 106, quayY], [x + 50, boomY], [x + 34, boomY]], dark);
  out += poly([[x - 50, quayY], [x - 34, quayY], [x + 10, boomY], [x - 6, boomY]], main);
  out += poly([[x + 110, quayY], [x + 126, quayY], [x + 70, boomY], [x + 54, boomY]], main);
  out += rect(x - 64, quayY - 150, 190, 14, dark);
  // Apex and stays
  out += poly([[x + 10, boomY], [x + 54, boomY], [x + 36, boomY - 110], [x + 26, boomY - 110]], main);
  out += line(x + 30, boomY - 108, x + 520, boomY + 2, dark, 3);
  out += line(x + 30, boomY - 108, x - 180, boomY + 2, dark, 3);
  // Boom (out over the water, to the right) and back-reach
  out += poly([[x - 200, boomY - 6], [x + 560, boomY - 6], [x + 560, boomY + 16], [x - 200, boomY + 16]], main);
  out += poly([[x - 200, boomY + 16], [x + 560, boomY + 16], [x + 556, boomY + 22], [x - 196, boomY + 22]], dark);
  // Machinery house and cabin on the trolley
  out += rect(x - 190, boomY - 40, 90, 34, hsl(0, 0, 88 * light));
  const tx = x + trolleyX;
  out += rect(tx - 26, boomY + 16, 52, 18, hsl(0, 0, 30 * light));
  out += rect(tx - 18, boomY + 34, 36, 26, hsl(200, 30, 70 * light));
  // Ropes and spreader
  out += line(tx - 14, boomY + 34, tx - 30, hoistY, "#1b1f24", 2);
  out += line(tx + 14, boomY + 34, tx + 30, hoistY, "#1b1f24", 2);
  out += rect(tx - 64, hoistY, 128, 9, hsl(48, 90, 50 * light));
  if (cargo) out += container(tx - 62, hoistY + 9, 124, 52, cargo, light);
  return out;
}

/** A container ship, bow to the right, with stacks on deck. */
function ship(x, waterY, length, t, seed, light = 1, bob = 2) {
  const dy = wave(t, 4, seed % 4) * bob;
  const y = waterY + dy;
  let out = "";
  out += poly([[x, y - 60], [x + length, y - 60], [x + length + 60, y - 80], [x + length - 20, y + 30], [x + 30, y + 30]], hsl(212, 45, 28 * light));
  out += poly([[x + 30, y + 30], [x + length - 20, y + 30], [x + length - 30, y + 16], [x + 36, y + 16]], hsl(0, 60, 38 * light));
  out += rect(x, y - 66, length + 20, 6, hsl(0, 0, 85 * light));
  // Bridge at the stern
  out += rect(x + 20, y - 170, 70, 104, hsl(0, 0, 90 * light));
  for (let i = 0; i < 4; i++) out += rect(x + 26, y - 160 + i * 22, 58, 7, hsl(205, 35, 30 * light));
  out += rect(x + 46, y - 200, 18, 30, hsl(0, 0, 25 * light));
  out += stack(seed, x + 110, y - 66, Math.floor((length - 120) / 64), 4, 64, 30, light);
  return { svg: out, deckY: y - 66, dy };
}

// ---------------------------------------------------------------- scenes

/** 1. Ship-to-shore crane: a container goes ship -> truck, then truck -> ship. */
function stsScene(t) {
  const quayY = 560;
  const waterY = 600;
  let out = sky(11, [205, 65, 62], [200, 55, 86], 470);
  out += facets(12, 0, 430, W, 470, 12, 1, (x, y, r) => [210, 20, 58 + r * 6]); // far hills
  out += water(13, 470, H, [205, 55, 38], t);
  const s = ship(560, waterY, 640, t, 3, 1, 2);
  out += s.svg;
  // Quay
  out += poly([[0, quayY], [610, quayY], [560, H], [0, H]], hsl(30, 8, 62));
  out += poly([[0, quayY], [610, quayY], [610, quayY + 10], [0, quayY + 10]], hsl(30, 8, 72));
  for (let x = 20; x < 600; x += 90) out += rect(x, quayY + 30, 50, 6, hsl(50, 90, 55));
  // Crane cycle: 0-4 ship -> truck, 4-8 truck -> ship.
  const shipX = 760, truckX = 195;
  // Spreader heights where a carried container rests on the ship's stack or the trailer.
  const topY = 180, onShip = s.deckY - 4 * 30 - 61, onTruck = quayY + 10 - 20 - 61;
  const leg = (t0, fromX, toX, fromY, toY) => {
    // lower 0-0.7, lift 0.9-1.5, travel 1.5-3, lower 3-3.6, release, rise 3.7-4 (of a 4 s leg)
    const k = t - t0;
    let x = fromX, y = topY, carrying = false;
    if (k < 0.7) y = lerp(topY, fromY, phase(k, 0, 0.7));
    else if (k < 0.9) { y = fromY; carrying = true; }
    else if (k < 1.5) { y = lerp(fromY, topY, phase(k, 0.9, 1.5)); carrying = true; }
    else if (k < 3) { x = lerp(fromX, toX, phase(k, 1.5, 3)); carrying = true; }
    else if (k < 3.6) { x = toX; y = lerp(topY, toY, phase(k, 3, 3.6)); carrying = true; }
    else { x = toX; y = lerp(toY, topY, phase(k, 3.6, 4)); }
    return { x, y, carrying, done: k >= 3.6 };
  };
  const cargo = CONTAINER_COLOURS[1];
  const m = t < 4 ? leg(0, shipX, truckX, onShip, onTruck) : leg(4, truckX, shipX, onTruck, onShip);
  // Where the moving container sits when it isn't on the spreader.
  const onShipNow = t < 4 ? !m.carrying && !m.done : m.done && !m.carrying;
  const onTruckNow = t < 4 ? m.done && !m.carrying : !m.carrying && !m.done;
  if (onShipNow) out += container(shipX - 62, onShip + 9, 124, 52, cargo);
  out += truck(80, quayY + 10, 1, [215, 65, 42]);
  if (onTruckNow) out += container(truckX - 62, onTruck + 9, 124, 52, cargo);
  out += stsCrane(300, quayY + 10, m.x - 300, m.y, m.carrying ? cargo : null);
  // Gulls
  out += bird(((t / LOOP) * (W + 200)) - 100, 120 + wave(t, 8) * 10, t);
  out += bird(((t / LOOP) * (W + 200)) - 140, 140 + wave(t, 8, 1) * 10, t + 0.2, 8);
  return svg(out);
}

/** 2. Container yard with a rubber-tyred gantry moving along the stacks. */
function yardScene(t) {
  let out = sky(21, [210, 55, 66], [205, 45, 88], 300);
  out += facets(22, 0, 250, W, 300, 14, 1, (x, y, r) => [215, 15, 62 + r * 8]);
  out += ground(23, 300, H, [35, 6, 52], 14, 4);
  // Back rows (smaller, lighter)
  out += stack(24, 0, 330, 26, 3, 50, 24, 1.05);
  out += stack(25, -20, 420, 20, 4, 68, 32, 1);
  // Lane markings
  for (let x = -40; x < W; x += 120) out += poly([[x, 560], [x + 70, 560], [x + 66, 566], [x - 4, 566]], hsl(50, 85, 60));
  // RTG: moves left/right along the near row; trolley shuttles across.
  const gx = 640 + wave(t, 8) * 260;
  const trolley = wave(t, 4, 1) * 80;
  const frame = hsl(45, 92, 52), frameDark = hsl(40, 85, 42);
  out += stack(26, -10, 640, 15, 4, 90, 40, 1);
  out += poly([[gx - 230, 660], [gx - 214, 660], [gx - 200, 300], [gx - 216, 300]], frameDark);
  out += poly([[gx + 216, 660], [gx + 230, 660], [gx + 216, 300], [gx + 200, 300]], frameDark);
  out += rect(gx - 240, 286, 480, 28, frame);
  out += rect(gx - 240, 314, 480, 6, frameDark);
  out += rect(gx - 230, 600, 460, 12, frameDark);
  for (const wx of [-222, 222]) { out += wheel(gx + wx - 14, 672, 16); out += wheel(gx + wx + 14, 672, 16); }
  out += rect(gx + 150, 320, 46, 40, hsl(200, 25, 72));
  // Trolley, ropes, spreader, container
  const ty = 430 + wave(t, 4, 3) * 40;
  out += rect(gx + trolley - 40, 268, 80, 20, hsl(0, 0, 28));
  out += line(gx + trolley - 20, 288, gx + trolley - 40, ty, "#1b1f24", 2);
  out += line(gx + trolley + 20, 288, gx + trolley + 40, ty, "#1b1f24", 2);
  out += rect(gx + trolley - 70, ty, 140, 9, hsl(48, 90, 50));
  out += container(gx + trolley - 68, ty + 9, 136, 56, CONTAINER_COLOURS[5]);
  return svg(out);
}

/** 3. Straddle carriers driving between container rows. */
function straddleScene(t) {
  let out = sky(31, [200, 50, 70], [195, 40, 90], 260);
  out += ground(32, 260, H, [30, 5, 48], 14, 4);
  out += stack(33, -30, 300, 30, 3, 46, 22, 1.08);
  out += stack(34, -10, 380, 22, 3, 62, 28, 1.03);
  // Aisle
  out += poly([[0, 470], [W, 470], [W, 600], [0, 600]], hsl(30, 5, 42));
  for (let x = 0; x < W; x += 110) out += rect(x + 20, 532, 60, 5, hsl(0, 0, 90));
  const carrier = (x, dir, colour, load) => {
    let s = "";
    const c = hsl(...colour), dark = hsl(colour[0], colour[1], colour[2] - 12);
    s += poly([[x - 90, 590], [x - 76, 590], [x - 76, 330], [x - 90, 330]], dark);
    s += poly([[x + 76, 590], [x + 90, 590], [x + 90, 330], [x + 76, 330]], dark);
    s += rect(x - 100, 310, 200, 26, c);
    s += rect(x + dir * 70 - 22, 268, 44, 42, hsl(200, 30, 72));
    s += rect(x + dir * 70 - 26, 262, 52, 8, c);
    for (const wx of [-83, 83]) s += wheel(x + wx, 596, 15);
    if (load) s += container(x - 70, 440, 140, 60, load);
    s += line(x - 60, 336, x - 60, 440, "#222", 2) + line(x + 60, 336, x + 60, 440, "#222", 2);
    return s;
  };
  const span = W + 500;
  const x1 = ((t / LOOP) * span) - 250;
  const x2 = W + 250 - (((t + 4) % LOOP) / LOOP) * span;
  out += carrier(x2, -1, [200, 70, 45], null);
  out += carrier(x1, 1, [25, 85, 52], CONTAINER_COLOURS[0]);
  out += stack(35, -20, H + 10, 16, 2, 84, 60, 0.95);
  return svg(out);
}

/** 4. Gate lane: a truck arrives, the barrier opens, it drives through. */
function gateScene(t) {
  let out = sky(41, [205, 60, 64], [200, 45, 88], 330);
  out += facets(42, 0, 280, W, 330, 12, 1, (x, y, r) => [140, 15, 50 + r * 8]);
  out += ground(43, 330, H, [30, 5, 45], 12, 3);
  // Lanes
  out += poly([[0, 470], [W, 470], [W, 640], [0, 640]], hsl(220, 6, 34));
  for (let x = 0; x < W; x += 120) out += rect(x + 30, 553, 64, 5, hsl(0, 0, 92));
  // Canopy and booth
  out += rect(700, 250, 400, 24, hsl(205, 70, 40));
  out += rect(700, 274, 400, 6, hsl(205, 70, 30));
  for (const px of [716, 1076]) out += rect(px, 280, 14, 360, hsl(0, 0, 70));
  out += rect(1000, 360, 90, 110, hsl(0, 0, 88));
  out += rect(1012, 378, 66, 36, hsl(200, 40, 60));
  out += `<text x="900" y="268" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="18" fill="#fff" text-anchor="middle">GATE 3</text>`;
  // Truck: arrives 0-3, waits, leaves 4.2-7
  const stopX = 380;
  let x;
  if (t < 3) x = lerp(-420, stopX, phase(t, 0, 3));
  else if (t < 4.2) x = stopX;
  else x = lerp(stopX, W + 120, phase(t, 4.2, 7.4));
  const barrier = t < 3.2 ? 0 : t < 4 ? phase(t, 3.2, 4) : t < 6.2 ? 1 : 1 - phase(t, 6.2, 7);
  // Traffic light
  out += rect(1110, 380, 26, 64, hsl(0, 0, 15));
  out += circle(1123, 396, 8, barrier > 0.9 ? hsl(0, 30, 25) : hsl(0, 85, 55));
  out += circle(1123, 426, 8, barrier > 0.9 ? hsl(130, 80, 50) : hsl(130, 20, 22));
  out += truck(x, 610, 1.05, [0, 70, 45], CONTAINER_COLOURS[2]);
  // Barrier arm, pivot at the booth, swings up
  const ang = -barrier * 80 * (Math.PI / 180);
  const px = 990, py = 500;
  const ex = px - Math.cos(ang) * 300, ey = py + Math.sin(ang) * 300;
  out += rect(px - 8, py - 6, 28, 140, hsl(0, 0, 40));
  out += line(px, py, ex, ey, "#f4f4f4", 9, `stroke-linecap="round"`);
  for (let i = 1; i < 6; i += 2) {
    const a = i / 6, b = (i + 1) / 6;
    out += line(lerp(px, ex, a), lerp(py, ey, a), lerp(px, ex, b), lerp(py, ey, b), "#d33", 9);
  }
  return svg(out);
}

/** 5. Harbour entrance: an anchored ship, a tug crossing, a lighthouse, gulls. */
function seaScene(t) {
  let out = sky(51, [250, 40, 50], [390, 85, 74], 400); // hue 250 -> 390 (=30) runs through violet and red, not green
  out += circle(300, 330, 46, hsl(40, 95, 80));
  out += water(52, 400, H, [212, 50, 40], t, 16, 6);
  // Sun glitter
  for (let i = 0; i < 10; i++) {
    const y = 420 + i * 26, w = 60 - i * 3 + wave(t, 2, i * 0.3) * 10;
    out += rect(300 - w / 2, y, w, 4, hsl(40, 90, 75), `opacity="0.7"`);
  }
  // Breakwater with lighthouse
  out += poly([[860, 420], [W, 400], [W, 445], [880, 440]], hsl(30, 6, 45));
  out += poly([[1120, 400], [1150, 400], [1144, 250], [1126, 250]], hsl(0, 0, 94));
  for (const y of [290, 340]) out += poly([[1124, y], [1146, y], [1147, y + 18], [1123, y + 18]], hsl(0, 75, 50));
  out += rect(1120, 228, 30, 22, hsl(48, 90, 70));
  const beam = wave(t, 4);
  if (beam > 0) out += poly([[1135, 238], [1135 - 400 * beam, 210], [1135 - 400 * beam, 266]], hsl(50, 100, 85), `opacity="${(0.35 * beam).toFixed(2)}"`);
  out += ship(380, 470, 560, t, 6, 0.92, 3).svg;
  // Tug: crosses right to left in front, with a wake
  const tx = W + 160 - (t / LOOP) * (W + 360);
  const ty = 600 + wave(t, 2) * 3;
  out += poly([[tx + 140, ty - 4], [tx + 220, ty - 2], [tx + 220, ty + 4], [tx + 140, ty + 8]], hsl(0, 0, 92), `opacity="0.7"`);
  out += poly([[tx, ty - 26], [tx + 130, ty - 26], [tx + 140, ty - 12], [tx + 120, ty + 10], [tx + 10, ty + 10]], hsl(0, 75, 45));
  out += rect(tx + 30, ty - 62, 60, 36, hsl(0, 0, 94));
  out += rect(tx + 36, ty - 54, 48, 9, hsl(205, 40, 30));
  out += rect(tx + 52, ty - 86, 12, 24, hsl(0, 0, 20));
  for (let i = 0; i < 4; i++) {
    const k = ((t / LOOP) + i * 0.25) % 1;
    out += bird(lerp(-60, W + 60, k), 150 + i * 30 + wave(t, 8, i) * 14, t + i * 0.13, 9 + (i % 2) * 3, "#33404c");
  }
  return svg(out);
}

/** 6. Quay at night: floodlights, a crane working, lit ship. */
function nightScene(t) {
  let out = sky(61, [230, 55, 10], [225, 40, 22], 430);
  const r = rng(62);
  for (let i = 0; i < 70; i++) {
    const x = r() * W, y = r() * 360, tw = 0.5 + 0.5 * wave(t, i % 2 ? 2 : 4, r() * 8);
    out += circle(x, y, 1 + r() * 1.2, "#fff", `opacity="${(0.3 + 0.6 * tw).toFixed(2)}"`);
  }
  out += circle(1080, 110, 30, hsl(50, 40, 88));
  out += water(63, 470, H, [225, 45, 14], t, 16, 6);
  const s = ship(560, 590, 620, t, 9, 0.45, 2);
  out += s.svg;
  // Ship lights
  for (let i = 0; i < 4; i++) out += rect(590, 450 + i * 22 + s.dy, 46, 5, hsl(45, 100, 70));
  // Quay
  out += poly([[0, 570], [620, 570], [580, H], [0, H]], hsl(220, 10, 20));
  // Floodlight masts with light cones
  for (const [mx, ph] of [[120, 0], [470, 2]]) {
    const flick = 0.85 + 0.15 * (wave(t, 2, ph) > 0.95 ? 0 : 1);
    out += poly([[mx - 4, 570], [mx + 4, 570], [mx + 2, 220], [mx - 2, 220]], hsl(0, 0, 30));
    out += rect(mx - 26, 206, 52, 16, hsl(45, 100, 85));
    out += poly([[mx - 26, 222], [mx + 26, 222], [mx + 200, 640], [mx - 200, 640]], hsl(48, 100, 75), `opacity="${(0.18 * flick).toFixed(2)}"`);
  }
  // Crane silhouette, trolley shuttling
  const tx = 520 + 220 * (0.5 - 0.5 * Math.cos((t / LOOP) * TAU * 2));
  const hy = 240 + 60 * (0.5 - 0.5 * Math.cos((t / LOOP) * TAU * 4));
  out += stsCrane(260, 580, tx - 260, hy, CONTAINER_COLOURS[4], [10, 60, 40], 0.55);
  // Reflections of the lights
  for (let i = 0; i < 6; i++) {
    const y = 610 + i * 16, w = 50 + wave(t, 2, i * 0.4) * 20;
    out += rect(470 - w / 2, y, w, 3, hsl(45, 100, 70), `opacity="0.35"`);
    out += rect(612 - w / 3, y + 6, w * 0.6, 3, hsl(45, 100, 70), `opacity="0.3"`);
  }
  return svg(out, "#05070d");
}

/** 7. Rail terminal: a rail-mounted gantry moves containers between wagons and a stack. */
function railScene(t) {
  let out = sky(71, [205, 50, 68], [200, 40, 90], 290);
  out += ground(72, 290, H, [80, 15, 42], 12, 3);
  out += stack(73, -20, 360, 28, 3, 50, 24, 1.05);
  // Ballast, sleepers and rails
  out += poly([[0, 560], [W, 560], [W, 640], [0, 640]], hsl(25, 10, 38));
  for (let x = 0; x < W; x += 26) out += rect(x, 586, 12, 46, hsl(25, 30, 28));
  out += rect(0, 590, W, 5, hsl(0, 0, 70)) + rect(0, 624, W, 5, hsl(0, 0, 70));
  // Wagons with containers; one slot is the crane's.
  const slot = 1;
  for (let i = 0; i < 4; i++) {
    const wx = 40 + i * 320;
    out += rect(wx, 560, 290, 14, hsl(0, 0, 25));
    out += wheel(wx + 40, 580, 13) + wheel(wx + 70, 580, 13) + wheel(wx + 220, 580, 13) + wheel(wx + 250, 580, 13);
    if (i !== slot) out += container(wx + 10, 494, 270, 66, CONTAINER_COLOURS[(i * 3) % 8]);
  }
  // Stack area in front of the rails (right), source/target of the crane
  out += stack(74, 860, 520, 4, 1, 100, 46, 1);
  // Gantry cycle: 0-4 stack -> wagon, 4-8 wagon -> stack (seamless).
  const wagonX = 40 + slot * 320 + 145, stackX = 1080;
  const topY = 330, onWagon = 494 - 9, onStack = 474 - 75;
  const legMove = (t0, fromX, toX, fromY, toY) => {
    const k = t - t0;
    let x = fromX, y = topY, carrying = false;
    if (k < 0.7) y = lerp(topY, fromY, phase(k, 0, 0.7));
    else if (k < 0.9) { y = fromY; carrying = true; }
    else if (k < 1.5) { y = lerp(fromY, topY, phase(k, 0.9, 1.5)); carrying = true; }
    else if (k < 3) { x = lerp(fromX, toX, phase(k, 1.5, 3)); carrying = true; }
    else if (k < 3.6) { x = toX; y = lerp(topY, toY, phase(k, 3, 3.6)); carrying = true; }
    else { x = toX; y = lerp(toY, topY, phase(k, 3.6, 4)); }
    return { x, y, carrying, done: k >= 3.6 };
  };
  const cargo = CONTAINER_COLOURS[6];
  const m = t < 4 ? legMove(0, stackX, wagonX, onStack, onWagon) : legMove(4, wagonX, stackX, onWagon, onStack);
  const atStack = t < 4 ? !m.carrying && !m.done : m.done && !m.carrying;
  const atWagon = t < 4 ? m.done && !m.carrying : !m.carrying && !m.done;
  if (atStack) out += container(stackX - 135, onStack + 9, 270, 66, cargo);
  if (atWagon) out += container(wagonX - 135, onWagon + 9, 270, 66, cargo);
  // Gantry: full-width bridge on two legs, trolley at m.x
  const frame = hsl(205, 70, 45), dark = hsl(205, 70, 33);
  out += poly([[60, 660], [80, 660], [96, 270], [76, 270]], dark);
  out += poly([[1200, 660], [1220, 660], [1204, 270], [1184, 270]], dark);
  out += rect(40, 250, 1200, 26, frame) + rect(40, 276, 1200, 6, dark);
  out += rect(m.x - 44, 232, 88, 22, hsl(0, 0, 25)) + rect(m.x - 30, 282, 60, 30, hsl(200, 30, 72));
  out += line(m.x - 20, 312, m.x - 130, m.y, "#1b1f24", 2) + line(m.x + 20, 312, m.x + 130, m.y, "#1b1f24", 2);
  out += rect(m.x - 138, m.y, 276, 9, hsl(48, 90, 50));
  if (m.carrying) out += container(m.x - 135, m.y + 9, 270, 66, cargo);
  return svg(out);
}

/** 8. Perimeter fence: mostly still; grass sways, a patrol car passes, birds. */
function perimeterScene(t) {
  let out = sky(81, [205, 55, 70], [195, 40, 90], 330);
  out += facets(82, 0, 260, W, 330, 12, 1, (x, y, r) => [130, 20, 45 + r * 8]);
  out += ground(83, 330, H, [95, 35, 38], 14, 5);
  // Service road
  out += poly([[0, 420], [W, 400], [W, 470], [0, 500]], hsl(30, 6, 40));
  // Trees in the distance
  const r = rng(84);
  for (let i = 0; i < 9; i++) {
    const x = 60 + i * 140 + r() * 40, h = 90 + r() * 50, sway = wave(t, 4, i) * 4;
    out += rect(x - 4, 330 - 20, 8, 22, hsl(25, 40, 25));
    out += poly([[x - 34, 312], [x + 34, 312], [x + sway, 312 - h]], hsl(130, 35, 26 + r() * 8));
  }
  // Patrol car passes 5-7 s
  if (t > 4.8 && t < 7.4) {
    const cx = lerp(-200, W + 80, phase(t, 4.8, 7.4));
    const cy = 452 - (cx / W) * 18;
    out += poly([[cx, cy], [cx + 130, cy], [cx + 130, cy - 22], [cx + 100, cy - 44], [cx + 34, cy - 44], [cx + 14, cy - 22], [cx, cy - 22]], hsl(0, 0, 94));
    out += rect(cx, cy - 16, 130, 6, hsl(215, 80, 45));
    out += rect(cx + 60, cy - 50, 14, 6, (t * 4) % 1 < 0.5 ? hsl(30, 100, 55) : hsl(30, 60, 30));
    out += wheel(cx + 28, cy + 2, 11) + wheel(cx + 104, cy + 2, 11);
  }
  // Fence in perspective: posts get taller towards the camera (left)
  const post = (k) => [lerp(-40, W + 40, k), lerp(700, 540, Math.pow(k, 0.7))];
  for (let i = 0; i <= 14; i++) {
    const k = i / 14, [x, base] = post(k), h = lerp(420, 140, Math.pow(k, 0.6));
    out += rect(x - lerp(9, 3, k), base - h, lerp(18, 6, k), h, hsl(0, 0, 55));
    // Barbed-wire arm
    out += line(x, base - h, x - lerp(26, 8, k), base - h - lerp(28, 9, k), hsl(0, 0, 45), lerp(4, 1.5, k));
  }
  // Mesh: diagonal lines between first and last post
  const [x0, b0] = post(0), [x1, b1] = post(1);
  const h0 = 420, h1 = 140;
  for (let i = 0; i <= 60; i++) {
    const k = i / 60;
    const xa = lerp(x0, x1, k), ba = lerp(b0, b1, Math.pow(k, 0.7)), ha = lerp(h0, h1, Math.pow(k, 0.6));
    out += line(xa, ba, xa + lerp(60, 15, k), ba - ha, hsl(0, 0, 70), lerp(1.6, 0.6, k), `opacity="0.75"`);
    out += line(xa, ba - ha, xa + lerp(60, 15, k), ba, hsl(0, 0, 70), lerp(1.6, 0.6, k), `opacity="0.75"`);
  }
  for (const f of [0.02, 0.5]) {
    out += line(x0, b0 - h0 * (1 - f), x1, b1 - h1 * (1 - f), hsl(0, 0, 50), 3);
  }
  // Grass tufts in front, swaying
  for (let i = 0; i < 40; i++) {
    const gx = (i * 37) % W, gy = 690 + (i % 3) * 10, sway = wave(t, 2, i * 0.2) * 5;
    out += poly([[gx - 8, gy], [gx + 8, gy], [gx + sway, gy - 26 - (i % 4) * 6]], hsl(95, 40, 30 + (i % 3) * 4));
  }
  out += bird(lerp(-60, W + 60, (t / LOOP) % 1), 160 + wave(t, 8) * 20, t);
  out += bird(lerp(-60, W + 60, ((t / LOOP) + 0.08) % 1), 180 + wave(t, 8, 1) * 20, t + 0.15, 8);
  return svg(out);
}

/** Scene name -> draw(t). Order matters: it is the fallback assignment order. */
export const SCENES = {
  "sts-crane": stsScene,
  "yard-rtg": yardScene,
  straddle: straddleScene,
  gate: gateScene,
  "harbour-sea": seaScene,
  "quay-night": nightScene,
  rail: railScene,
  perimeter: perimeterScene,
};
