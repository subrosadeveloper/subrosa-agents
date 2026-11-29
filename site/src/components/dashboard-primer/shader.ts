export const ROWS = 40;
export const RIM = 0.1; // ceramic rim, × bar height (keep in sync with the engine)

// 3×5 pixel font: 0–9 and %, row 0 at the top, bit (row * 3 + col).
const GLYPHS = [
  ['111', '101', '101', '101', '111'],
  ['010', '110', '010', '010', '111'],
  ['111', '001', '111', '100', '111'],
  ['111', '001', '111', '001', '111'],
  ['101', '101', '111', '001', '001'],
  ['111', '100', '111', '001', '111'],
  ['111', '100', '111', '101', '111'],
  ['111', '001', '001', '001', '001'],
  ['111', '101', '111', '101', '111'],
  ['111', '101', '111', '001', '111'],
  ['101', '001', '010', '100', '101'],
];
const FONT = GLYPHS.map((rows) => rows.reduce((m, row, r) => [...row].reduce((mm, ch, c) => (ch === '1' ? mm | (1 << (r * 3 + c)) : mm), m), 0));

/**
 * The site, one texel per cell (ROWS tall; x 0..A, y 0..1 up). A wall of primer is painted, left to right, into a
 * mural (a whale in a sunset sea; the palette turns over with every coat). The front is ragged per row and runs a
 * little ahead where the roller is; fresh paint is glossier and drips a cell or two.
 *
 *   crew     rolling scaffold at the front: roller painter on top (rolls up and down), brush painter on the lower
 *            deck, an edger on the ground; a runner carrying buckets between the van and the scaffold; a mixer at
 *            the paint station; at 99% they down tools (sitting, scratching heads, a "?" bubble)
 *   gantry   a girder along the top with a trolley over the front, a sign hanging from it with the percent
 *   right    the crew's van with a ladder on the roof and a dog on top (asleep at 99%)
 *   above    a strip of real sky, clouds, the sun, gulls
 *   wash     after 100%: a rain cloud crosses left → right (uWash) and the paint runs off, back to primer
 */
export const SCENE_FRAG = /* glsl */ `#version 300 es
precision highp float;

uniform float uA;
uniform float uTime;
uniform float uProg;    // painted fraction 0..1
uniform float uScaf;    // scaffold x (scene units)
uniform float uRunner;  // runner x
uniform float uRunDir;  // runner facing ±1
uniform int uPhase;     // 0 painting, 1 stalled at 99, 2 flash, 3 rain
uniform float uWash;    // rain front 0..1 (−1 = no rain)
uniform int uPct;
uniform int uCoat;

out vec4 o;

const float ROWS = ${ROWS}.0;
const float TS = 1.0 / ROWS;
const int FONT[11] = int[11](${FONT.join(', ')});
const float WALL0 = 0.14;
const float WALL1 = 0.8;

float A;
vec3 col;
vec2 C; // this cell

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float sdBox(vec2 p, vec2 b) { vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float sdEll(vec2 p, vec2 r) { return (length(p / r) - 1.0) * min(r.x, r.y); }
float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
vec2 cellOf(vec2 p) { return floor(p * ROWS); }

// ── The mural (three palettes, one per coat) ────────────────────────────────
vec3 pal(int i) {
  int k = int(mod(float(uCoat - 1), 3.0));
  // sky top, sky low, sea, deep, sun, whale, belly, crest
  if (k == 1) {
    vec3 P[8] = vec3[8](vec3(0.1, 0.12, 0.32), vec3(0.3, 0.2, 0.5), vec3(0.12, 0.3, 0.5), vec3(0.06, 0.15, 0.32), vec3(0.98, 0.94, 0.76), vec3(0.9, 0.5, 0.62), vec3(1.0, 0.86, 0.9), vec3(0.7, 0.86, 1.0));
    return P[i];
  }
  if (k == 2) {
    vec3 P[8] = vec3[8](vec3(0.78, 0.94, 0.86), vec3(0.98, 0.9, 0.7), vec3(0.3, 0.72, 0.62), vec3(0.14, 0.46, 0.46), vec3(1.0, 0.62, 0.3), vec3(0.34, 0.4, 0.78), vec3(0.88, 0.92, 1.0), vec3(1.0, 1.0, 0.96));
    return P[i];
  }
  vec3 P[8] = vec3[8](vec3(0.96, 0.79, 0.37), vec3(1.0, 0.53, 0.12), vec3(0.34, 0.31, 0.28), vec3(0.12, 0.11, 0.10), vec3(1.0, 0.42, 0.02), vec3(0.13, 0.12, 0.11), vec3(0.91, 0.87, 0.78), vec3(1.0, 0.96, 0.89));
  return P[i];
}

vec3 mural(vec2 p) {
  float t = uTime;
  float wy = (p.y - WALL0) / (WALL1 - WALL0);
  float sea = 0.46 + 0.025 * sin(p.x * 3.0);
  vec3 c;
  if (wy > sea) {
    float q = floor((wy - sea) / (1.0 - sea) * 5.0 + hash(C) * 0.9) / 5.0;
    c = mix(pal(1), pal(0), q);
    // Striped retro sun, low over the sea.
    vec2 sp = p - vec2(1.05, WALL0 + 0.62 * (WALL1 - WALL0));
    if (length(sp) < 0.15 && !(sp.y < 0.0 && fract(sp.y * 26.0) < 0.35)) c = pal(4);
    // Gulls.
    for (int i = 0; i < 3; i++) {
      vec2 g = cellOf(p) - cellOf(vec2(1.9 + float(i) * 0.5 + 0.03 * sin(t * 0.5 + float(i)), WALL0 + (0.8 - float(i) * 0.06) * (WALL1 - WALL0)));
      if (g.y == 0.0 && abs(g.x) == 1.0 || g.y == -1.0 && g.x == 0.0) c = pal(7);
    }
    // A far island.
    float ix = (p.x - (A - 1.1)) / 0.55;
    float isl = sea + 0.11 * max(0.0, 1.0 - ix * ix);
    if (wy < isl) c = mix(pal(3), pal(1), 0.35);
  } else {
    float q = floor(wy / sea * 4.0 + hash(C + 3.0) * 0.9) / 4.0;
    c = mix(pal(3), pal(2), q);
    // Crests.
    for (int i = 0; i < 2; i++) {
      float cy = sea - 0.12 - float(i) * 0.17;
      float w = cy + 0.03 * sin(p.x * 9.0 + float(i) * 2.0);
      if (abs(wy - w) < TS * 0.9 / (WALL1 - WALL0) && fract(p.x * 1.6 + float(i) * 0.4) < 0.7) c = pal(7);
    }
  }
  // The whale: body across the waterline, a fluke, a spout.
  vec2 wq = p - vec2(3.2, WALL0 + 0.42 * (WALL1 - WALL0));
  float body = sdEll(wq, vec2(0.85, 0.16));
  body = min(body, sdEll(wq - vec2(-0.75, 0.05), vec2(0.22, 0.08)));
  vec2 fq = wq - vec2(-1.02, 0.16);
  float fluke = min(sdEll(fq - vec2(-0.06, 0.04), vec2(0.09, 0.04)), sdEll(fq - vec2(0.06, 0.06), vec2(0.09, 0.04)));
  body = min(body, fluke);
  if (body < 0.0) {
    c = pal(5);
    if (wq.y < -0.05 && wq.x > -0.65 && fract(wq.y * 40.0) < 0.5) c = pal(6);
    if (length(wq - vec2(0.55, 0.03)) < TS * 1.1) c = vec3(0.05);
  }
  vec2 sq = wq - vec2(0.42, 0.24);
  if (abs(sq.x) < 0.02 + sq.y * 0.4 && sq.y > 0.0 && sq.y < 0.14 && fract(sq.y * 22.0 + sq.x * 10.0) < 0.6) c = pal(7);
  // Brush texture.
  c *= 0.96 + 0.06 * hash(floor(C / vec2(2.0, 1.0)));
  return c;
}

// ── The crew ────────────────────────────────────────────────────────────────
// A painter in whites, feet at o.y = 0, facing +x when f = 1. Returns a colour id: 0 none, 1 skin, 2 cap,
// 3 shirt, 4 whites, 5 boots/hair, 6 bucket, 7 roller/brush.
// Poses: 0 stand · 1 walk (legs apart) · 2 walk (together) · 3 arms up · 4 sit · 5 / 8 carry (legs apart / together)
// · 6 arm out · 7 scratch head
int painter(vec2 o, int pose, float f) {
  o.x *= f;
  int x = int(o.x);
  int y = int(o.y);
  if (pose == 4) {
    if (y == 0 && x >= 1 && x <= 3) return x == 3 ? 5 : 4;
    if (y == 1 && x >= -1 && x <= 2) return 4;
    if (y >= 2 && y <= 3 && x >= -1 && x <= 1) return 3;
    if (y == 2 && x == 2) return 1;
    if (y == 4 && (x == -1 || x == 0)) return x == -1 ? 5 : 1;
    if (y == 5 && x >= -1 && x <= 1) return 2;
    return 0;
  }
  bool apart = pose != 2 && pose != 8;
  if (y == 0) return (apart ? (x == -1 || x == 1) : x == 0) ? 5 : 0;
  if (y >= 1 && y <= 2) return (apart ? (x == -1 || x == 1) : x == 0) ? 4 : 0;
  if (y >= 3 && y <= 4 && x >= -1 && x <= 1) return 4;
  if (y >= 5 && y <= 6 && x >= -1 && x <= 1) return 3;
  if (pose == 3 && x == 2 && y >= 6 && y <= 8) return 1;
  if ((pose == 0 || pose == 1 || pose == 2) && x == 1 && y == 4) return 1;
  if (pose == 5 || pose == 8) {
    if (x == 2 && y == 5) return 1;
    if (x >= 2 && x <= 3 && y >= 2 && y <= 4) return y == 4 ? 7 : 6;
  }
  if (pose == 6 && y == 6 && x == 2) return 1;
  if (pose == 6 && y == 6 && x == 3) return 7;
  if (pose == 7 && x == 1 && y >= 7 && y <= 8) return 1;
  if (y == 7 && x >= -1 && x <= 0) return x == -1 ? 5 : 1;
  if (y == 8 && x >= -1 && x <= 1) return 2;
  return 0;
}

void person(vec2 at, int pose, float f, vec3 cap, vec3 shirt, vec3 skin) {
  int id = painter(cellOf(C * TS + TS * 0.5) - cellOf(at), pose, f);
  if (id == 0) return;
  vec3 c = id == 1 ? skin : id == 2 ? cap : id == 3 ? shirt : id == 4 ? vec3(0.95, 0.94, 0.9) : id == 5 ? vec3(0.22, 0.17, 0.15) : id == 6 ? vec3(0.62, 0.64, 0.66) : pal(4);
  if (id == 4 && hash(C + 5.0) > 0.82) c = mix(pal(5), pal(4), hash(C));
  col = c;
}

// A speech bubble 5 × 7 cells with a tail: 0 = ?, 1 = !, 2 = z.
void bubble(vec2 at, int kind) {
  vec2 o = cellOf(C * TS + TS * 0.5) - cellOf(at);
  bool corner = abs(o.x) == 2.0 && (o.y == 0.0 || o.y == 6.0);
  if (abs(o.x) <= 2.0 && o.y >= 0.0 && o.y <= 6.0 && !corner) {
    col = vec3(1.0);
    vec3 ink = vec3(0.2, 0.18, 0.2);
    vec3 red = vec3(1.0, 0.41, 0.02);
    float x = o.x;
    float y = o.y;
    if (kind == 0) {
      if ((y == 5.0 && abs(x) <= 1.0) || (y == 4.0 && x == 1.0) || (y == 3.0 && x == 0.0) || (y == 1.0 && x == 0.0)) col = ink;
    } else if (kind == 1) {
      if (x == 0.0 && (y >= 3.0 && y <= 5.0 || y == 1.0)) col = red;
    } else {
      if ((y == 5.0 || y == 2.0) && abs(x) <= 1.0) col = ink;
      if ((y == 4.0 && x == 1.0) || (y == 3.0 && x == 0.0)) col = ink;
    }
  }
  if (o.x == -1.0 && o.y == -1.0) col = vec3(1.0);
}

void scene(vec2 p) {
  float t = uTime;
  float stall = uPhase == 1 ? 1.0 : 0.0;

  // ── Sky strip above the wall ──
  col = mix(vec3(0.65, 0.64, 0.60), vec3(0.26, 0.25, 0.24), smoothstep(WALL1, 1.0, p.y));
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec2 cc = vec2(mod(fi * 1.7 + t * 0.03 * (1.0 + fi * 0.3), A + 0.6) - 0.3, 0.88 + 0.03 * sin(fi * 2.0));
    float d = min(sdEll(p - cc, vec2(0.1, 0.022)), sdEll(p - cc - vec2(0.05, 0.015), vec2(0.06, 0.022)));
    if (d < 0.0) col = p.y < cc.y - 0.008 ? vec3(0.77, 0.76, 0.73) : vec3(0.98, 0.97, 0.94);
  }
  vec2 sunP = vec2(A - 1.6, 0.9);
  if (length(p - sunP) < 0.05) col = vec3(1.0, 0.92, 0.55);

  // ── The wall: primer, painted up to the ragged front ──
  if (p.y > WALL0 && p.y < WALL1) {
    float row = floor(p.y * ROWS);
    float X = uProg * (A + 0.1) - 0.05;
    float rollerY = 0.55 + 0.17 * sin(t * 2.2);
    float ry0 = (p.y - rollerY) / 0.07;
    float rag = 0.04 * sin(row * 1.7) + 0.03 * (hash(vec2(row, 3.0)) - 0.5) + 0.05 * exp(-ry0 * ry0) * (1.0 - stall);
    float front = X + rag;
    vec3 primer = vec3(0.87, 0.85, 0.81) * (0.97 + 0.05 * hash(floor(C / vec2(5.0, 3.0))));
    if (hash(C + 9.0) > 0.985) primer *= 0.92;
    bool painted = p.x < front;
    // Rain: where it has passed, the paint is gone; just behind it, drips still running.
    if (uWash >= 0.0) {
      float wx = uWash * (A + 0.6) - 0.3;
      if (p.x < wx) {
        float run = hash(vec2(C.x, 1.0));
        float dripTo = WALL1 - (wx - p.x) * 2.6 * (0.6 + run);
        painted = p.y < dripTo && fract(C.x * 0.37 + run) < 0.4 && p.x > wx - 0.45 && painted;
      }
    }
    col = painted ? mural(p) : primer;
    // Fresh paint: lighter just behind the front, a drip here and there.
    if (painted && uWash < 0.0 && front - p.x < 0.07) col = mix(col, vec3(1.0), 0.12);
    if (!painted && uWash < 0.0 && p.x - front < 0.06) {
      float dr = hash(vec2(C.x, 7.0));
      if (dr > 0.72 && p.y < WALL1 - 0.02 && fract(p.y * 3.0 + dr) < 0.12) col = mural(vec2(front - 0.01, p.y));
    }
    // Masking tape along the top and bottom.
    if (p.y > WALL1 - TS * 1.2 || p.y < WALL0 + TS * 1.2) col = vec3(0.95, 0.88, 0.6);
  }

  // ── Ground: pavement with a drop cloth spattered where they've been ──
  if (p.y <= WALL0) {
    col = mod(floor(p.x / 0.14) + floor(p.y / 0.07), 2.0) < 1.0 ? vec3(0.62, 0.62, 0.64) : vec3(0.58, 0.58, 0.6);
    if (p.y > WALL0 - TS * 1.1) col = vec3(0.46, 0.46, 0.5);
    float X = uProg * (A + 0.1);
    if (p.y < 0.075 && p.x < X + 0.35 && p.x > 0.1) {
      col = vec3(0.94, 0.93, 0.9);
      if (hash(C + 21.0) > 0.9 && p.x < X) col = mural(vec2(p.x, 0.3 + hash(C) * 0.4));
    }
  }

  // ── Van and dog (right) ──
  float vx = A - 0.55;
  vec2 vq = p - vec2(vx, 0.21);
  float van = sdBox(vq, vec2(0.34, 0.1)) - 0.02;
  if (van < 0.0) {
    col = vec3(0.95, 0.78, 0.24);
    if (vq.y < -0.04) col = vec3(0.93, 0.37, 0.04);
    if (vq.x > 0.12 && vq.y > 0.0 && vq.y < 0.08 && vq.x < 0.3) col = vec3(0.25, 0.25, 0.24); // windscreen
    if (length(vq - vec2(-0.08, 0.0)) < 0.045) col = pal(4); // the paint-drop mark
  }
  if (van > 0.0 && van < TS) col = vec3(0.24, 0.26, 0.3);
  for (int i = 0; i < 2; i++) {
    vec2 wq = p - vec2(vx + (i == 0 ? -0.2 : 0.2), 0.105);
    if (length(wq) < 0.045) col = length(wq) < 0.018 ? vec3(0.7) : vec3(0.15, 0.15, 0.18);
  }
  // Ladder on the roof.
  if (abs(p.y - 0.345) < TS * 0.6 && abs(p.x - vx) < 0.26) col = vec3(0.8, 0.62, 0.3);
  if (abs(p.y - 0.33) < TS * 1.5 && abs(fract((p.x - vx) * 12.0) - 0.5) < 0.12 && abs(p.x - vx) < 0.26) col = vec3(0.8, 0.62, 0.3);
  // Dog on the roof: tail wags; asleep at 99%.
  vec2 dg = cellOf(p) - cellOf(vec2(vx + 0.12, 0.355));
  bool dogB = dg.y >= 0.0 && dg.y <= 1.0 && dg.x >= -2.0 && dg.x <= 1.0;
  bool dogH = dg.x >= 1.0 && dg.x <= 2.0 && dg.y >= 2.0 && dg.y <= 3.0;
  bool dogL = dg.y == -1.0 && (dg.x == -2.0 || dg.x == 1.0);
  float wag = stall > 0.5 ? 0.0 : step(0.5, fract(t * 4.0));
  bool tail = dg.x == -3.0 && dg.y == 1.0 + wag;
  if (dogB || dogH || dogL || tail) {
    col = vec3(0.82, 0.62, 0.38);
    if (dogH && dg.y == 3.0 && dg.x == 1.0) col = vec3(0.5, 0.34, 0.2);
    if (dogH && dg.y == 2.0 && dg.x == 2.0) col = vec3(0.12);
  }
  if (stall > 0.5 && fract(t * 0.5) < 0.7) bubble(vec2(vx + 0.2, 0.47), 2);

  // ── Paint station ──
  float px2 = A - 1.35;
  vec2 bq = p - vec2(px2, 0.19);
  float tub = sdBox(bq, vec2(0.05, 0.05));
  if (tub < 0.0) col = bq.y > 0.035 ? pal(4) : vec3(0.68, 0.7, 0.72);
  if (tub > 0.0 && tub < TS) col = vec3(0.3, 0.3, 0.34);
  if (sdSeg(p, vec2(px2 + 0.01, 0.23), vec2(px2 + 0.06 + 0.01 * sin(t * 9.0), 0.34)) < TS * 0.6) col = vec3(0.3, 0.3, 0.34);
  for (int i = 0; i < 3; i++) {
    vec2 cq = p - vec2(px2 + 0.1 + float(i) * 0.05, 0.165 + (i == 1 ? 0.06 : 0.0));
    if (sdBox(cq, vec2(0.02, 0.025)) < 0.0) col = i == 1 ? pal(5) : (i == 0 ? pal(2) : pal(0));
  }
  person(vec2(px2 - 0.1, 0.14), stall > 0.5 ? 0 : (fract(t * 1.6) < 0.5 ? 6 : 0), 1.0, vec3(0.98, 0.42, 0.04), vec3(0.9, 0.55, 0.3), vec3(0.62, 0.42, 0.3));

  // ── Scaffold at the front ──
  float S = uScaf;
  vec2 sp = p - vec2(S, 0.0);
  bool pole = (abs(sp.x + 0.14) < TS * 0.6 || abs(sp.x - 0.14) < TS * 0.6) && p.y > 0.11 && p.y < 0.64;
  bool deck = abs(sp.x) < 0.17 && (abs(p.y - 0.35) < TS * 0.8 || abs(p.y - 0.6) < TS * 0.8);
  float bx = sdSeg(sp, vec2(-0.14, 0.12), vec2(0.14, 0.35));
  float bx2 = sdSeg(sp, vec2(0.14, 0.12), vec2(-0.14, 0.35));
  bool brace = (bx < TS * 0.5 || bx2 < TS * 0.5) && p.y > 0.12 && p.y < 0.35;
  if (pole || brace) col = vec3(0.55, 0.54, 0.51);
  if (deck) col = vec3(0.72, 0.52, 0.32);
  for (int i = 0; i < 2; i++) {
    vec2 wq = sp - vec2(i == 0 ? -0.14 : 0.14, 0.1);
    if (length(wq) < TS * 1.4) col = vec3(0.18, 0.18, 0.2);
  }
  // Roller painter on the top deck; pole from the hands to the roller on the wall.
  vec2 top = vec2(S - 0.03, 0.6 + TS);
  if (stall > 0.5) {
    person(top + vec2(0.04, -TS * 1.0), 4, 1.0, vec3(1.0, 0.41, 0.02), vec3(0.18, 0.18, 0.17), vec3(0.95, 0.76, 0.6));
  } else {
    float ry = 0.55 + 0.17 * sin(t * 2.2);
    vec2 hand = top + vec2(TS * 2.5, TS * 8.0);
    vec2 head = vec2(S + 0.12, ry);
    if (sdSeg(p, hand, head) < TS * 0.55) col = vec3(0.5, 0.4, 0.3);
    if (abs(p.y - head.y) < TS * 0.9 && abs(p.x - head.x) < TS * 2.6) col = pal(4);
    person(top, 3, 1.0, vec3(1.0, 0.41, 0.02), vec3(0.18, 0.18, 0.17), vec3(0.95, 0.76, 0.6));
  }
  // Brush painter on the lower deck.
  vec2 low = vec2(S + 0.02, 0.35 + TS);
  person(low, stall > 0.5 ? 7 : (fract(t * 2.4) < 0.5 ? 6 : 0), 1.0, vec3(0.98, 0.78, 0.22), vec3(0.26, 0.25, 0.23), vec3(0.7, 0.5, 0.36));
  if (stall > 0.5 && fract(t * 0.4) < 0.6) bubble(low + vec2(-0.02, TS * 10.0), 0);
  // Edger along the bottom of the wall.
  person(vec2(S + 0.22, 0.14 - TS), stall > 0.5 ? 0 : (fract(t * 1.8) < 0.5 ? 6 : 0), stall > 0.5 ? -1.0 : 1.0, vec3(0.98, 0.43, 0.04), vec3(0.96, 0.78, 0.25), vec3(0.93, 0.72, 0.56));
  // Runner with buckets, between the van and the scaffold.
  // Full buckets go left to the scaffold; he walks back empty-handed.
  bool step2 = fract(t * 4.0) < 0.5;
  int rp = uPhase == 1 ? 0 : (uRunDir < 0.0 ? (step2 ? 5 : 8) : (step2 ? 1 : 2));
  person(vec2(uRunner, 0.14 - TS), rp, uRunDir, vec3(0.98, 0.42, 0.04), vec3(0.95, 0.8, 0.3), vec3(0.55, 0.38, 0.28));
  if (uPhase == 1 && fract(t * 0.33 + 0.5) < 0.4) bubble(vec2(uRunner, 0.14 + TS * 10.0), 1);

  // ── Gantry along the top, the trolley over the front, and the sign (last, so nothing hides the number) ──
  float gy = 0.955;
  if (abs(p.y - gy) < TS * 1.6 && p.x > 0.25 && p.x < A - 0.25) {
    col = vec3(0.22, 0.22, 0.21);
    if (abs(fract(p.x * ROWS / 4.0 + (p.y - gy) * ROWS / 4.0) - 0.5) < 0.18) col = vec3(0.44, 0.43, 0.41);
  }
  float sx = uScaf + 0.05;
  vec2 so = cellOf(p) - cellOf(vec2(sx, gy));
  if (abs(so.x) <= 2.0 && so.y >= -2.0 && so.y <= -1.0) col = vec3(0.9, 0.62, 0.2);
  // The sign: digits, then %.
  int n = uPct;
  int nd = n >= 100 ? 3 : (n >= 10 ? 2 : 1);
  float hw = float(2 * nd + 3); // glyphs (4 cells each, the last 3) + a cell of padding + the border, each side
  float sway = floor(sin(t * 1.4) * 0.8 + 0.5);
  vec2 sg = cellOf(p) - cellOf(vec2(sx, gy - TS * 12.0)) - vec2(sway, 0.0);
  if (sg.y >= 7.0 && sg.y <= 9.0 && abs(abs(sg.x) - (hw - 2.0)) < 0.5) col = vec3(0.25, 0.25, 0.3); // cables
  if (abs(sg.x) <= hw && sg.y >= 0.0 && sg.y <= 6.0) {
    col = (abs(sg.x) == hw || sg.y == 0.0 || sg.y == 6.0) ? vec3(0.25, 0.22, 0.24) : vec3(0.99, 0.97, 0.9);
    int gx = int(sg.x + hw) - 2;
    int gyy = int(5.0 - sg.y);
    if (gyy >= 0 && gyy < 5 && gx >= 0) {
      int slot = gx / 4;
      int cx = gx - slot * 4;
      if (cx < 3 && slot <= nd) {
        int d = slot == nd ? 10 : (nd == 3 ? (slot == 0 ? 1 : 0) : (nd == 2 ? (slot == 0 ? n / 10 : n - (n / 10) * 10) : n));
        if (((FONT[d] >> (gyy * 3 + cx)) & 1) == 1) col = slot == nd ? vec3(1.0, 0.41, 0.02) : vec3(0.15, 0.13, 0.16);
      }
    }
  }

}

void main() {
  A = uA;
  C = floor(gl_FragCoord.xy);
  scene((C + 0.5) / ROWS);
  o = vec4(col, 1.0);
}
`;

/**
 * The bar (device px, y down): ceramic rim → recessed track of sharp cells → the flash at 100% (the track blows
 * out white and a warm glow spills round the rim) → soft drop shadow.
 */
export const PRIMER_FRAG = /* glsl */ `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform vec4 uBox;
uniform float uFlash;
uniform sampler2D uScene;
uniform vec2 uTexN;

out vec4 o;

const float ROWS = ${ROWS}.0;
const float RIMK = ${RIM};

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float sdPill(vec2 p, vec2 b) { float r = b.y; vec2 q = abs(p) - vec2(b.x - r, 0.0); return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

vec3 cells(vec2 s, float pxc) {
  vec2 g = s * ROWS;
  vec2 fl = floor(g);
  vec2 cd = fract(g) - 0.5;
  float rr = 0.5 - 0.5 / max(pxc, 1.0);
  vec2 f = (cd - clamp(cd, -rr, rr)) * pxc + 0.5;
  return texture(uScene, (fl + f) / uTexN).rgb;
}

vec4 over(vec4 dst, vec4 src) { return src + dst * (1.0 - src.a); }

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 c0 = uBox.xy + 0.5 * uBox.zw;
  vec2 hb = 0.5 * uBox.zw;
  float Hh = uBox.w;
  float rim = RIMK * Hh;
  float dO = sdPill(p - c0, hb);
  float dT = sdPill(p - c0, hb - rim);
  vec2 tl = vec2(uBox.x + rim, uBox.y + rim);
  float tH = Hh - 2.0 * rim;
  vec4 col = vec4(0.0);

  float dS = sdPill(p - c0 - vec2(0.0, 0.08 * Hh), hb);
  col = over(col, vec4(0.1, 0.08, 0.06, 1.0) * (1.0 - smoothstep(-0.05 * Hh, 0.3 * Hh, dS)) * 0.26);
  float gl = exp(-max(dO, 0.0) / (0.35 * Hh)) * 0.75 * uFlash;
  col = over(col, vec4(vec3(1.0, 0.86, 0.5) * gl, gl));

  if (dO < 1.0) {
    vec2 s = vec2((p.x - tl.x) / tH, 1.0 - (p.y - tl.y) / tH);
    vec3 tc = cells(s, tH / ROWS);
    float inset = smoothstep(0.0, 0.12 * Hh, -dT);
    float topSh = smoothstep(0.0, 0.22 * Hh, -sdPill(p - c0 - vec2(0.0, 0.05 * Hh), hb - rim));
    tc *= mix(0.55, 1.0, inset) * mix(0.75, 1.0, topSh);
    tc = mix(tc, vec3(1.0, 0.99, 0.95), uFlash);
    col = over(col, vec4(tc, 1.0) * (1.0 - smoothstep(-1.0, 1.0, dT)));

    if (dT > -1.0) {
      float tR = clamp(-dO / rim, 0.0, 1.0);
      vec2 e = vec2(1.0, 0.0);
      vec2 gr = normalize(vec2(sdPill(p + e.xy - c0, hb) - sdPill(p - e.xy - c0, hb), sdPill(p + e.yx - c0, hb) - sdPill(p - e.yx - c0, hb)) + 1e-5);
      float slope = cos(3.14159 * tR) * 0.92;
      vec3 n = normalize(vec3(gr.x * slope, -gr.y * slope, 0.55));
      vec3 L = normalize(vec3(-0.45, 0.7, 0.55));
      float dif = max(dot(n, L), 0.0);
      float spec = pow(max(dot(reflect(vec3(0.0, 0.0, -1.0), n), L), 0.0), 40.0);
      vec3 rc = vec3(0.96, 0.93, 0.87) * (0.45 + 0.65 * dif) + vec3(1.0) * spec * 0.55;
      rc = mix(rc, vec3(1.0, 0.97, 0.88), uFlash * 0.6);
      col = over(col, vec4(rc, 1.0) * (1.0 - smoothstep(-1.0, 1.0, dO)) * smoothstep(-1.0, 1.0, dT));
    }
  }
  o = vec4(col.rgb + (hash(gl_FragCoord.xy) - 0.5) / 255.0 * col.a, col.a);
}
`;
