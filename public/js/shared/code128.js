// Code 128 (set B) as an SVG, for the batch barcode on prep labels and the shelf tags. No dependencies.
// Bar patterns: the standard 107-symbol Code 128 table (1 = bar module, 0 = space module).
export const BARS = [11011001100, 11001101100, 11001100110, 10010011000, 10010001100, 10001001100, 10011001000, 10011000100, 10001100100, 11001001000, 11001000100, 11000100100, 10110011100, 10011011100, 10011001110, 10111001100, 10011101100, 10011100110, 11001110010, 11001011100, 11001001110, 11011100100, 11001110100, 11101101110, 11101001100, 11100101100, 11100100110, 11101100100, 11100110100, 11100110010, 11011011000, 11011000110, 11000110110, 10100011000, 10001011000, 10001000110, 10110001000, 10001101000, 10001100010, 11010001000, 11000101000, 11000100010, 10110111000, 10110001110, 10001101110, 10111011000, 10111000110, 10001110110, 11101110110, 11010001110, 11000101110, 11011101000, 11011100010, 11011101110, 11101011000, 11101000110, 11100010110, 11101101000, 11101100010, 11100011010, 11101111010, 11001000010, 11110001010, 10100110000, 10100001100, 10010110000, 10010000110, 10000101100, 10000100110, 10110010000, 10110000100, 10011010000, 10011000010, 10000110100, 10000110010, 11000010010, 11001010000, 11110111010, 11000010100, 10001111010, 10100111100, 10010111100, 10010011110, 10111100100, 10011110100, 10011110010, 11110100100, 11110010100, 11110010010, 11011011110, 11011110110, 11110110110, 10101111000, 10100011110, 10001011110, 10111101000, 10111100010, 11110101000, 11110100010, 10111011110, 10111101110, 11101011110, 11110101110, 11010000100, 11010010000, 11010011100, 1100011101011];
const START_B = 104, STOP = 106;

/** Symbol values for `text` (printable ASCII 32-126), including start, checksum and stop. */
export function code128Values(text) {
  const s = String(text);
  if (!/^[\x20-\x7e]*$/.test(s)) throw new Error("Code 128B only encodes printable ASCII.");
  const vals = [START_B, ...[...s].map((c) => c.charCodeAt(0) - 32)];
  const check = vals.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103;
  return [...vals, check, STOP];
}

/** The module string (e.g. "11010010000...") with the 10-module quiet zones on both sides. */
export function code128Modules(text) {
  return "0".repeat(10) + code128Values(text).map((v) => String(BARS[v])).join("") + "0".repeat(10);
}

/** SVG markup. height and module width are in SVG units; scales to whatever width the label gives it. */
export function code128Svg(text, { height = 60, module = 2, label = false } = {}) {
  const m = code128Modules(text);
  let x = 0, rects = "";
  for (let i = 0; i < m.length;) {
    let j = i; while (j < m.length && m[j] === m[i]) j++;
    if (m[i] === "1") rects += `<rect x="${i * module}" y="0" width="${(j - i) * module}" height="${height}"/>`;
    i = j; x = j;
  }
  const w = x * module, th = label ? height + 16 : height;
  const txt = label ? `<text x="${w / 2}" y="${height + 13}" text-anchor="middle" font-family="ui-monospace,Menlo,monospace" font-size="13">${String(text).replace(/[<&]/g, "")}</text>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${th}" preserveAspectRatio="none" role="img" aria-label="Barcode ${String(text).replace(/["<&]/g, "")}" shape-rendering="crispEdges"><rect width="${w}" height="${th}" fill="#fff"/><g fill="#000">${rects}</g>${txt}</svg>`;
}
