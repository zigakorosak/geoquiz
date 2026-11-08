// Touch/pen taps, recognized from pointer events instead of trusting the
// browser's own "click" after a touch. On tablets that click is
// unreliable in ways a mouse never is: the browser may move it to a
// different element than the one under the finger (Chrome's touch
// adjustment picks the "likeliest" nearby target), drop it when the finger
// drifted a little while d3-zoom was handling the same touch as a pan, or
// read a quick select-then-confirm pair as a double tap. Each of those
// made a tap on the map do nothing or hit a neighbor, so it took several.
//
// A tap here: one pointer only for the whole touch (a second finger makes
// it a pinch), down and up within TAP_SLOP_PX and TAP_MAX_MS. `handler`
// gets { clientX, clientY, target }: where the finger first touched (a
// finger drifts as it lifts, so the touch-down point is the one aimed),
// and the pointerup's target. The browser's click that usually follows
// is then a duplicate; `isTapClick(event)` tells listeners to ignore it.
// Mouse input is left entirely to ordinary click events.

const TAP_SLOP_PX = 12;
const TAP_MAX_MS = 800;
// How long after a recognized tap a click counts as its duplicate. The
// browser's click follows its pointerup within a frame or two, or ~300ms
// where it still waits to rule out a double tap.
const TAP_CLICK_WINDOW_MS = 700;

export function onTap(element, handler) {
  const down = new Map(); // pointerId -> { x, y, t }
  let multi = false; // more than one pointer down since the last all-up
  let lastTap = null; // { x, y, t } of the last recognized tap

  const onDown = (e) => {
    if (e.pointerType === "mouse") return;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    if (down.size > 1) multi = true;
  };
  const onUp = (e) => {
    const start = down.get(e.pointerId);
    if (!start) return;
    down.delete(e.pointerId);
    const wasMulti = multi;
    if (down.size === 0) multi = false;
    if (wasMulti) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP_SLOP_PX) return;
    if (e.timeStamp - start.t > TAP_MAX_MS) return;
    lastTap = { x: e.clientX, y: e.clientY, t: performance.now() };
    handler({ clientX: start.x, clientY: start.y, target: e.target });
  };
  const onCancel = (e) => {
    down.delete(e.pointerId);
    if (down.size === 0) multi = false;
  };
  element.addEventListener("pointerdown", onDown);
  element.addEventListener("pointerup", onUp);
  element.addEventListener("pointercancel", onCancel);

  return {
    // A click that's the browser's own echo of a tap already handled:
    // soon after it and near it (the browser may have adjusted the
    // position a little).
    isTapClick(event) {
      if (!lastTap || performance.now() - lastTap.t > TAP_CLICK_WINDOW_MS) return false;
      if (event.pointerType === "mouse") return false;
      return Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 60;
    },
    destroy() {
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onCancel);
    },
  };
}
