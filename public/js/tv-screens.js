// Scales each 1920x1080 TV mirror to fit its card (the trivia TV page draws a fixed 1920x1080 stage and scales itself;
// we give the frame a real 1080p size and shrink it with CSS so text stays crisp and layout matches the TV exactly).
const fit = () => {
  document.querySelectorAll(".tvs-stage").forEach((box) => {
    const k = box.clientWidth / 1920;
    box.style.setProperty("--k", String(k));
    box.style.height = `${Math.round(1080 * k)}px`;
  });
};
new ResizeObserver(fit).observe(document.body);
addEventListener("resize", fit);
fit();
