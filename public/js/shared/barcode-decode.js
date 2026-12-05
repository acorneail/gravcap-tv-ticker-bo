// Code 128 decoder for camera frames (iPad Safari has no BarcodeDetector). Reads one row (or column) of grey
// pixels, turns it into bar/space widths, and decodes start, symbols, checksum and stop. Pure functions, no DOM,
// so the same code runs in the browser and in the Node tests.
import { BARS } from "./code128.js";

const PATTERNS = new Map();   // "211214" (element widths) -> symbol value
const EDGES = new Map();      // "3324" (pair widths) -> [{ v, w }]
BARS.forEach((b, v) => {
  const bits = String(b).slice(0, 11);
  const w = []; let i = 0;
  while (i < bits.length) { let j = i; while (j < bits.length && bits[j] === bits[i]) j++; w.push(j - i); i = j; }
  if (w.length === 6) {
    PATTERNS.set(w.join(""), v);
    // edge-to-similar-edge distances (bar+space pairs) hold up when blur or ink spread make every bar fatter
    const e = [w[0] + w[1], w[1] + w[2], w[2] + w[3], w[3] + w[4]].join("");
    (EDGES.get(e) || EDGES.set(e, []).get(e)).push({ v, w });
  }
});

/** Bar/space run lengths of a row of grey values (0-255). Returns { runs, firstDark } or null for a flat row. */
export function runsOf(row, mix = 0.5) {
  const n = row.length;
  let lo = 255, hi = 0;
  for (let i = 0; i < n; i++) { const v = row[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  if (hi - lo < 35) return null;
  // Adaptive threshold: local mean over a window, nudged toward the global midpoint (handles glare and shadows).
  const win = Math.max(16, Math.round(n / 10)), mid = (lo + hi) / 2;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + row[i];
  const runs = []; let cur = null, len = 0, firstDark = null;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - win), b = Math.min(n, i + win);
    const t = mix * ((pre[b] - pre[a]) / (b - a)) + (1 - mix) * mid;
    const dark = row[i] < t;
    if (cur === null) { cur = dark; firstDark = dark; len = 1; }
    else if (dark === cur) len++;
    else { runs.push(len); cur = dark; len = 1; }
  }
  runs.push(len);
  return { runs, firstDark };
}

function symbolAt(runs, i) {
  if (i + 6 > runs.length) return -1;
  let total = 0;
  for (let k = 0; k < 6; k++) total += runs[i + k];
  const mod = total / 11;
  // 1) edge distances
  const e = []; let ok = true;
  for (let k = 0; k < 4; k++) { const d = Math.round((runs[i + k] + runs[i + k + 1]) / mod); if (d < 2 || d > 7) { ok = false; break; } e.push(d); }
  if (ok) {
    const c = EDGES.get(e.join(""));
    if (c && c.length === 1) return c[0].v;
    if (c) {   // rare ties: pick the candidate whose element widths fit best
      let best = null, bestErr = Infinity;
      for (const x of c) { let err = 0; for (let k = 0; k < 6; k++) err += Math.abs(runs[i + k] / mod - x.w[k]); if (err < bestErr) { bestErr = err; best = x; } }
      return best.v;
    }
  }
  // 2) element widths
  const q = [];
  let sum = 0;
  for (let k = 0; k < 6; k++) { const e = Math.min(4, Math.max(1, Math.round(runs[i + k] / mod))); q.push(e); sum += e; }
  if (sum !== 11) {   // fix the element whose rounding was worst
    let best = -1, err = 0;
    for (let k = 0; k < 6; k++) {
      const exact = runs[i + k] / mod, d = sum > 11 ? q[k] - exact : exact - q[k];
      if (d > err && (sum > 11 ? q[k] > 1 : q[k] < 4)) { err = d; best = k; }
    }
    if (best < 0) return -1;
    q[best] += sum > 11 ? -1 : 1;
    if (q.reduce((a, b) => a + b, 0) !== 11) return -1;
  }
  const v = PATTERNS.get(q.join(""));
  return v === undefined ? -1 : v;
}

function valuesToText(vals) {
  let set = vals[0] === 103 ? "A" : vals[0] === 104 ? "B" : "C";
  let out = "", shift = false;
  for (let i = 1; i < vals.length; i++) {
    const v = vals[i];
    const use = shift ? (set === "A" ? "B" : "A") : set; shift = false;
    if (use === "C") {
      if (v < 100) out += String(v).padStart(2, "0");
      else if (v === 100) set = "B"; else if (v === 101) set = "A";
      continue;
    }
    if (v === 98) { shift = true; continue; }
    if (v === 99) { set = "C"; continue; }
    if (v === 100) { if (use === "A") set = "B"; continue; }   // in B, 100 is FNC4: ignored
    if (v === 101) { if (use === "B") set = "A"; continue; }
    if (v >= 96) continue;   // FNC1-3
    out += use === "B" ? String.fromCharCode(v + 32) : v < 64 ? String.fromCharCode(v + 32) : String.fromCharCode(v - 64);
  }
  return out;
}

function decodeFrom(runs, start) {
  const s = symbolAt(runs, start);
  if (s < 103 || s > 105) return null;
  // quiet zone: the space before the start symbol is at least ~4 modules wide (or it's the row edge)
  const mod = runs.slice(start, start + 6).reduce((a, b) => a + b, 0) / 11;
  if (start > 0 && runs[start - 1] < mod * 4) return null;
  const vals = [s];
  let i = start + 6;
  const finish = () => {
    if (vals.length < 3) return null;
    const check = vals.slice(0, -1).reduce((sum, x, k) => sum + x * (k || 1), 0) % 103;
    if (check !== vals[vals.length - 1]) return null;
    return valuesToText(vals.slice(0, -1)) || null;
  };
  let lastMod = mod;
  while (i + 3 <= runs.length) {
    // The stop starts 2-3-3 modules; its thin tail often blurs together, so the prefix plus the checksum is enough.
    const near = (w, m) => Math.abs(runs[i + w] / lastMod - m) < 0.7;
    if (vals.length >= 3 && near(0, 2) && near(1, 3) && runs[i + 2] / lastMod > 2.4) { const t = finish(); if (t) return t; }
    if (i + 6 > runs.length) return null;
    lastMod = runs.slice(i, i + 6).reduce((a, b) => a + b, 0) / 11;
    const v = symbolAt(runs, i);
    if (v < 0) return null;
    if (v === 106) return finish();
    vals.push(v);
    if (vals.length > 60) return null;
    i += 6;
  }
  return null;
}

/** Decode one line of grey pixels. Tries both directions (an upside-down label reads right to left). */
export function decodeLine(row) {
  const smooth = new Uint8Array(row.length);
  for (let i = 0; i < row.length; i++) smooth[i] = (row[Math.max(0, i - 1)] + 2 * row[i] + row[Math.min(row.length - 1, i + 1)]) >> 2;
  for (const [src, mix] of [[row, 0.5], [smooth, 0.5], [smooth, 1], [row, 0]]) {
    const t = decodeRuns(runsOf(src, mix));
    if (t) return t;
  }
  return null;
}

function decodeRuns(r) {
  if (!r) return null;
  for (const runs of [r.runs, r.runs.slice().reverse()]) {
    const firstDarkHere = runs === r.runs ? r.firstDark : (r.runs.length % 2 === 1 ? r.firstDark : !r.firstDark);
    for (let i = firstDarkHere ? 0 : 1; i + 6 < runs.length; i += 2) {
      const t = decodeFrom(runs, i);
      if (t) return t;
    }
  }
  return null;
}

/**
 * Decode an image (RGBA ImageData-like { data, width, height }). Samples rows across the middle, and columns too
 * when `columns` is set (a label held sideways). Returns the text two lines agree on, or one line when `single`.
 */
export function decodeImage(img, { rows = 24, columns = true, single = false } = {}) {
  const { data, width: w, height: h } = img;
  const seen = new Map();
  const grey = (x, y) => { const o = (y * w + x) * 4; return (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8; };
  const hit = (t) => { const n = (seen.get(t) || 0) + 1; seen.set(t, n); return single || n >= 2 ? t : null; };
  const row = new Uint8Array(w);
  for (let k = 0; k < rows; k++) {
    const y = Math.round(h * (0.15 + 0.7 * (k + 0.5) / rows));
    for (let x = 0; x < w; x++) row[x] = grey(x, y);
    const t = decodeLine(row); if (t && hit(t)) return t;
  }
  if (columns) {
    const col = new Uint8Array(h);
    for (let k = 0; k < rows; k++) {
      const x = Math.round(w * (0.15 + 0.7 * (k + 0.5) / rows));
      for (let y = 0; y < h; y++) col[y] = grey(x, y);
      const t = decodeLine(col); if (t && hit(t)) return t;
    }
  }
  return null;
}
