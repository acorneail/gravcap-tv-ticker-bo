import { test } from "node:test";
import assert from "node:assert/strict";
import { code128Modules } from "../public/js/shared/code128.js";
import { decodeLine, decodeImage } from "../public/js/shared/barcode-decode.js";

// Render a barcode into a row of grey pixels: scale (px per module), blur, noise, a lighting gradient, an offset.
function render(text, { scale = 3, blur = 1, noise = 12, gradient = 60, pad = 40, seed = 7 } = {}) {
  const m = code128Modules(text);
  const n = Math.round(m.length * scale) + pad * 2;
  const raw = new Float64Array(n).fill(235);
  for (let x = 0; x < n; x++) { const mi = Math.floor((x - pad) / scale); if (mi >= 0 && mi < m.length && m[mi] === "1") raw[x] = 25; }
  let s = seed; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const out = new Uint8Array(n);
  for (let x = 0; x < n; x++) {
    let acc = 0, c = 0;
    for (let k = -blur; k <= blur; k++) { const j = Math.min(n - 1, Math.max(0, x + k)); acc += raw[j]; c++; }
    const v = acc / c - gradient * (x / n) + (rnd() - 0.5) * 2 * noise;
    out[x] = Math.max(0, Math.min(255, Math.round(v)));
  }
  return out;
}

test("Code 128 decoder reads batch codes and shelf codes at many sizes, blurred, noisy, unevenly lit", () => {
  let tiny = 0, tinyOk = 0;
  for (const code of ["P26112601", "R26112603", "L0001", "L0012", "L0123", "P-261126-01"]) {
    for (const seed of [1, 7, 99, 1234]) {
      for (const scale of [2.5, 3, 3.7, 4.3, 6]) assert.equal(decodeLine(render(code, { scale, seed })), code, `${code} at ${scale} px/module`);
      // 2 px per module with blur is the edge of what a phone camera gives; most single lines still read, and a
      // camera frame tries 24 lines, so it's enough.
      for (const scale of [2, 2.3]) { tiny++; if (decodeLine(render(code, { scale, seed })) === code) tinyOk++; }
    }
  }
  assert.ok(tinyOk / tiny > 0.85, `${tinyOk}/${tiny} at 2 px/module`);
});

test("upside down reads the same; a wrong checksum or a cut-off code reads nothing", () => {
  const row = render("P26112601");
  assert.equal(decodeLine(row.slice().reverse()), "P26112601");
  assert.equal(decodeLine(row.slice(0, Math.round(row.length * 0.7))), null);
  assert.equal(decodeLine(new Uint8Array(400).fill(200)), null);
  // flip one bar's width: checksum or pattern fails
  const m = code128Modules("L0001").split("");
  const bad = m.join("").replace("1101", "1001");
  const r = new Uint8Array(bad.length * 3).map((_, x) => (bad[Math.floor(x / 3)] === "1" ? 20 : 230));
  assert.notEqual(decodeLine(r), "L0001");
});

test("decodeImage finds a code in a 2-D frame, also when the label is sideways", () => {
  const line = render("L0003", { scale: 3 });
  const w = line.length, h = 120;
  const img = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; const v = y > 20 && y < 100 ? line[x] : 235; img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255; }
  assert.equal(decodeImage(img), "L0003");
  const rot = { width: h, height: w, data: new Uint8ClampedArray(w * h * 4) };
  for (let y = 0; y < w; y++) for (let x = 0; x < h; x++) { const s = (x * w + y) * 4, o = (y * h + x) * 4; for (let c = 0; c < 4; c++) rot.data[o + c] = img.data[s + c]; }
  assert.equal(decodeImage(rot), "L0003");
});
