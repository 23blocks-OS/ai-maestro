// Where each line goes on the board. Pure functions, so tests can run without a browser.

// A ready agent keeps its line this long before it fades out, so a line does not
// flap in and out during a busy turn.
export const READY_DELAY_MS = 10_000;

// Is this line still shown? Working, needs-you and host-down (one line for an unreachable host)
// always are. Ready, unknown (an agent of an unreachable host) and offline keep an existing line
// for the delay, then it fades out.
const ALWAYS = new Set(["working", "needs-you", "host-down"]);
export function inMain(presence, readySince, now, delayMs = READY_DELAY_MS) {
  if (ALWAYS.has(presence)) return true;
  return readySince != null && now - readySince < delayMs;
}

// Is this agent drawn with its own line? (Ready and unknown agents are not.)
export const isBusy = (presence) => presence === "working" || presence === "needs-you";

// Unreachable hosts at the very back (top), then needs-you, then the server's order (by name),
// so teams stay together.
export function sortMain(lines) {
  const rank = (l) => (l.presence === "host-down" ? -1 : l.presence === "needs-you" ? 0 : 1);
  return [...lines].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
}

// Centres of n equal slots between top and bottom.
export function slots(n, top, bottom) {
  const band = (bottom - top) / Math.max(n, 1);
  return Array.from({ length: n }, (_, i) => top + band * (i + 0.5));
}

// Slot centres with perspective: rows are packed closer together at the top (far) and spread
// out towards the bottom (near). gamma 1 is the same as slots(); about 1.2 to 1.4 looks like depth.
export function depthSlots(n, top, bottom, gamma) {
  return Array.from({ length: n }, (_, i) => top + (bottom - top) * Math.pow((i + 0.5) / n, gamma));
}

// The room for the lines: the middle of the screen. `air` is the share of the height kept black
// at the top and at the bottom (0.15 = 15% each).
export function lineArea(height, air) {
  return { top: height * air, bottom: height * (1 - air) };
}
