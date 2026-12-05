// Regression: two overlapping renders of the brew iPad batch list (the first sign-in after a page load fired both a
// hashchange route and an explicit route) used to leave an orphan 15-second refresh timer. That timer later redrew
// the batch list over an open checklist. These tests run the real batches.js against a tiny fake page.
import { test } from "node:test";
import assert from "node:assert/strict";

const timers = new Set();
const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
globalThis.setInterval = (fn, ms) => { const id = realSet(fn, 60_000); id.unref?.(); timers.add(id); return id; };
globalThis.clearInterval = (id) => { timers.delete(id); realClear(id); };
const cl = { toggle() {}, add() {}, remove() {} };
globalThis.document = { body: { classList: cl }, activeElement: null, addEventListener() {}, removeEventListener() {}, getElementById: () => null, visibilityState: "visible" };
globalThis.window = { addEventListener() {}, scrollTo() {} };
let release = null, gate = null;
const batches = [{ id: 1, status: "active", batch_code: "GC-1", done: 1, total: 5, steps: [] }];
globalThis.fetch = async () => {
  if (gate) await gate;
  return { status: 200, ok: true, json: async () => ({ batches }) };
};
const { setKiosk, renderBatchList, stopLive } = await import("../public/js/batches.js");
const fakeView = () => ({ innerHTML: "", addEventListener() {}, contains: () => false, querySelector: () => null, querySelectorAll: () => [] });

test("two overlapping batch-list renders leave only one refresh timer, and stopLive clears it", async () => {
  setKiosk(true, { name: "Bo Brewer" });
  const view = fakeView();
  await Promise.all([renderBatchList(view), renderBatchList(view)]);
  assert.equal(timers.size, 1, "exactly one refresh timer should be running");
  stopLive();
  assert.equal(timers.size, 0, "leaving the page must stop every refresh timer");
});

test("a batch list that finishes loading after the page changed does not draw or start a timer", async () => {
  setKiosk(true, { name: "Bo Brewer" });
  const view = fakeView();
  gate = new Promise((r) => { release = r; });
  const pending = renderBatchList(view);
  stopLive();                       // the brewer opened a checklist (or signed out) meanwhile
  release(); gate = null;
  await pending;
  assert.equal(view.innerHTML, "", "a replaced list must not paint over the new page");
  assert.equal(timers.size, 0);
});
