// A drawn signature that works with a finger, a pencil or a mouse. It keeps the strokes as points in a 600 x 200 space
// (the server stores and prints them as vector lines), so there is no image to forge or resize.
export const SIG_W = 600, SIG_H = 200;

export function createSignaturePad(canvas, { onChange = () => {} } = {}) {
  const ctx = canvas.getContext("2d");
  let strokes = [], cur = null;

  function size() {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    redraw();
  }
  function toPt(e) {
    const r = canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(SIG_W, ((e.clientX - r.left) / r.width) * SIG_W)), Math.max(0, Math.min(SIG_H, ((e.clientY - r.top) / r.height) * SIG_H))];
  }
  function redraw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const s = canvas.width / SIG_W;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.lineWidth = 2.6; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#0d1f59"; ctx.fillStyle = "#0d1f59";
    for (const st of strokes) {
      if (st.length === 1) { ctx.beginPath(); ctx.arc(st[0][0], st[0][1], 1.6, 0, 7); ctx.fill(); continue; }
      ctx.beginPath(); ctx.moveTo(st[0][0], st[0][1]);
      for (let i = 1; i < st.length; i++) ctx.lineTo(st[i][0], st[i][1]);
      ctx.stroke();
    }
  }
  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    cur = [toPt(e)]; strokes.push(cur); redraw(); e.preventDefault();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!cur) return;
    const p = toPt(e), last = cur[cur.length - 1];
    if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 1.2) return;
    if (cur.length < 590) cur.push(p);
    redraw(); e.preventDefault();
  });
  const end = () => { if (cur) { cur = null; onChange(); } };
  canvas.addEventListener("pointerup", end); canvas.addEventListener("pointercancel", end);
  window.addEventListener("resize", size);
  size();
  return {
    strokes: () => strokes.slice(0, 40).map((s) => s.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10])),
    isEmpty: () => strokes.reduce((n, s) => n + s.length, 0) < 6,
    clear() { strokes = []; redraw(); onChange(); },
    resize: size
  };
}
