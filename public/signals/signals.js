// The agent signals board. No text.
//   Working and needs-you agents each get their own line, edge to edge, stacked like the
//   Unknown Pleasures plot, flat: lower lines hide the ones above them.
//   Ready agents are not drawn at all. A line fades in when its agent starts working and fades
//   out some seconds after it finishes.
//   A host that cannot be reached gets one still, dim, dashed grey line at the very back; its
//   agents' lines fade out as if they were ready (their status is unknown).
// From 23blocks-OS/ai-maestro-visualization-experiments agent-signals/public/signals.js (8916bec): the data now comes
// from GET /api/agents/signals, the canvas is sharp on high-density screens, and ?count=1 adds the one line of text.
// The activity level follows the spend rate when known,
// and a line jumps for a moment when its state changes or a message reaches it.
import { READY_DELAY_MS, inMain, isBusy, sortMain, slots, lineArea } from "/signals/layout.mjs";

(() => {
  const cv = document.getElementById("c");
  // CPU-backed canvas: the hidden-line fills are big polygons, and on Mini Lola the GPU path was far slower
  const ctx = cv.getContext("2d", { alpha: false, willReadFrequently: true });
  const DEMO = Number(new URLSearchParams(location.search).get("demo")) || 0;
  const DELAY = DEMO ? 4000 : READY_DELAY_MS;
  const DEBUG = new URLSearchParams(location.search).get("debug") === "1";
  const dbg = { n: 0, ms: 0, at: 0 };
  const FRAME_MS = 42; // about 24 a second; the board is ambient, not a game
  const SAFETY_MS = 15000; // the push decides; this only catches up if the socket is down or a push was missed
  const BG = "#05070b";
  const AIR = 0.06; // black space kept at the top and at the bottom, as a share of the height
  const SIDE = 0.01; // black space kept at the left and at the right: the lines use 98% of the width
  const WIDTH = 1.4; // every line is the same weight; more agents only means closer lines

  let W = 0, H = 0;
  // Sharp on phone and Retina screens (the app's strip); at most 2x, the drawing is CPU-bound
  function size() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  addEventListener("resize", size);
  size();

  // ---- data -------------------------------------------------------------
  const lines = new Map(); // agent id -> line, only for agents that are working or have just finished
  const online = new Map(); // agent id -> presence, every online agent
  const seenEvents = new Set();

  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function newLine(id) {
    const h = hash(id);
    const h2 = hash(id + "#2");
    const r = (n, lo, hi) => lo + (((h2 >>> n) & 255) / 255) * (hi - lo);
    return {
      id, order: 0, presence: "working", level: 0.06, spike: 0, alpha: 0, gone: false,
      y: 0, ty: 0, readySince: null, merging: false, fresh: true,
      phase: (h % 628) / 100, seed: (h % 997) / 31, hue: h % 360,
      // each line has its own character, so no two move alike
      fm: r(0, 0.55, 1.7), // wave spacing (period along the line)
      sm: r(8, 0.55, 1.6), // speed
      am: r(16, 0.7, 1.15), // height
      c2: r(24, 0.12, 0.45), // weight of the second, faster wave
      seed2: (h2 % 991) / 17, seed3: (h2 % 983) / 13,
      burst: 0, nextBurst: performance.now() / 1000 + Math.random() * 8,
    };
  }

  function apply(state) {
    const now = performance.now();
    online.clear();
    state.agents.forEach((a, i) => {
      online.set(a.id, a.presence);
      let l = lines.get(a.id);
      if (!isBusy(a.presence)) {
        // ready or unknown: not drawn. An existing line fades out after the delay.
        if (l) {
          if (l.readySince == null) l.readySince = now;
          l.presence = "ready"; l.order = i; l.gone = false;
        }
        return;
      }
      if (!l) {
        l = newLine(a.id); l.alpha = 0.5; l.spike = 0.8;
        lines.set(a.id, l);
      } else if (l.presence !== a.presence) l.spike = 0.8;
      l.presence = a.presence; l.readySince = null; l.merging = false; l.order = i; l.gone = false;
      l.real = typeof a.level === "number" ? a.level : null; // real activity (lib/spend.mjs), when known
    });
    // one line for each unreachable host, at the back; it fades out when the host answers again
    for (const h of state.hostsDown || []) {
      const id = "host:" + h.id;
      online.set(id, "host-down");
      let l = lines.get(id);
      if (!l) { l = newLine(id); lines.set(id, l); }
      l.presence = "host-down"; l.order = -1; l.gone = false; l.merging = false; l.readySince = null;
    }
    for (const [id, l] of lines) if (!online.has(id)) l.gone = true;
    for (const e of state.events || []) {
      if (seenEvents.has(e.id)) continue;
      seenEvents.add(e.id);
      const l = lines.get(e.agentId);
      if (l) l.spike = 1;
    }
    if (seenEvents.size > 500) seenEvents.clear();
  }

  // The state comes from AI Maestro (services/agent-signals-service.ts). Not asked while the page is hidden
  // (a phone keeps a WebView alive in the background). ?count=1 writes "3 working · 1 needs you" under the board.
  const countEl = new URLSearchParams(location.search).get("count") === "1" ? document.getElementById("count") : null;
  // ?feed=parent: the dashboard sidebar sends the agents its list shows (postMessage), so the board and the list
  // never disagree; no polling then
  const FROM_PARENT = new URLSearchParams(location.search).get("feed") === "parent";
  if (FROM_PARENT) addEventListener("message", (e) => { if (e.origin === location.origin && e.data?.type === "signals") apply(e.data.state); });
  // Pushed, as the dashboard is: the server's /status socket announces every status change (this host's agents and,
  // within a second, the other hosts'), and the page then fetches the board state at once. One fetch at a time; a
  // change during a fetch fetches again right after.
  let fetching = false, again = false;
  async function refresh() {
    if (FROM_PARENT || document.hidden) return;
    if (fetching) { again = true; return; }
    fetching = true;
    try {
      const r = await fetch("/api/agents/signals", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const state = await r.json();
        apply(state);
        if (countEl) {
          const { working, needsYou } = state.counts;
          countEl.textContent = working || needsYou ? `${working} working` + (needsYou ? ` · ${needsYou} need${needsYou === 1 ? "s" : ""} you` : "") : "nothing working";
          countEl.hidden = false;
        }
      }
    } catch {
      // keep drawing what we have
    } finally {
      fetching = false;
      if (again) { again = false; refresh(); }
    }
  }
  function listen() {
    if (FROM_PARENT) return;
    const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/status");
    ws.onmessage = (e) => { try { if (JSON.parse(e.data).type === "status_update") refresh(); } catch { /* not ours */ } };
    ws.onopen = refresh;
    ws.onclose = () => setTimeout(listen, 2000);
  }
  function poll() {
    refresh();
    setTimeout(poll, SAFETY_MS);
  }
  document.addEventListener("visibilitychange", refresh);

  // ?demo=N draws N made-up agents (mostly ready, a few busy) so the look can be judged
  function startDemo(n) {
    const states = ["working", "ready", "ready", "ready", "ready", "ready", "ready", "needs-you"];
    const agents = Array.from({ length: n }, (_, i) => ({
      id: "demo-" + i, name: "demo-" + i, host: "demo", presence: states[(i * 5) % states.length],
    }));
    apply({ agents, events: [] });
    setInterval(() => {
      const a = agents[Math.floor(Math.random() * agents.length)];
      a.presence = states[Math.floor(Math.random() * states.length)];
      apply({ agents, events: [{ id: "e" + Math.random(), agentId: agents[Math.floor(Math.random() * n)].id }] });
    }, 1500);
  }

  // ---- drawing ----------------------------------------------------------
  // Drifting, never-repeating value in about [-1, 1]: sines at rates that do not line up
  const noise = (t, s) =>
    (Math.sin(t * 1.3 + s * 7.1) + Math.sin(t * 2.1 + s * 3.3) * 0.6 + Math.sin(t * 0.37 + s) +
      Math.sin(t * 0.171 + s * 1.9) * 0.8 + Math.sin(t * 0.083 + s * 5.3) * 0.7) / 4.1;
  const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  const ease = (rate, dt) => 1 - Math.pow(1 - rate, dt * 30);

  function targetLevel(l, t) {
    switch (l.presence) {
      // Real activity when the server knows it (spend rate, lib/spend.mjs); else the old simulated swing
      case "working": return l.real != null ? Math.max(0.1, l.real) * (0.85 + 0.15 * noise(t * 0.8, l.seed)) : 0.55 + 0.45 * noise(t * 0.8, l.seed);
      case "needs-you": return 0.55 + 0.3 * Math.sin(t * 2.2 + l.seed) + 0.1 * noise(t, l.seed2);
      default: return 0.06; // finished: it is about to fade out
    }
  }

  // The 2xAI Lab trace: interlocked waves that swell in the middle and pinch at the ends.
  // fm stretches or squeezes the waves along the line; c2 is the weight of the faster one.
  // With fillDepth the space under the line is painted with the background first, so this line
  // hides whatever was drawn behind it (the lines further up): the Unknown Pleasures look.
  const curveX = new Float32Array(161);
  const curveY = new Float32Array(161);
  function trace(cy, amp, k, phase, seed, pts, color, alpha, width, fm, c2, fillDepth = 0, fillAlpha = 1) {
    for (let i = 0; i <= pts; i++) {
      const u = i / pts;
      const wave =
        amp * Math.sin(Math.PI * u) *
          (Math.sin(u * (6 + k * 1.7) * fm * Math.PI + phase * (2 + k * 0.6) + k + seed) * 0.6 +
            Math.sin(u * (13 + k * 2.3) * fm * Math.PI - phase * 3 + k * 2) * c2 * Math.cos(phase * 0.3 + k));
      curveX[i] = W / 2 + (u - 0.5) * W * (1 - 2 * SIDE);
      curveY[i] = cy + wave;
    }
    if (fillDepth > 0) {
      ctx.globalAlpha = Math.min(1, fillAlpha);
      ctx.fillStyle = BG;
      ctx.beginPath();
      ctx.moveTo(curveX[0], curveY[0]);
      for (let i = 1; i <= pts; i++) ctx.lineTo(curveX[i], curveY[i]);
      for (let i = pts; i >= 0; i--) ctx.lineTo(curveX[i], curveY[i] + fillDepth);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(curveX[0], curveY[0]);
    for (let i = 1; i <= pts; i++) ctx.lineTo(curveX[i], curveY[i]);
    ctx.stroke();
  }

  // An unreachable host: still, dim, dashed and grey, so it reads as "no signal", not as work
  function drawHostLine(l, dt, top, bottom) {
    l.y += (l.ty - l.y) * ease(0.12, dt);
    l.alpha += ((l.gone ? 0 : 1) - l.alpha) * ease(0.04, dt);
    ctx.setLineDash([7, 9]);
    trace(l.y, 1.5, 0, l.seed, l.seed, 90, "hsl(210,6%,50%)", 0.35 * l.alpha, WIDTH, 1, 0, 0, 1);
    ctx.setLineDash([]);
  }

  function drawLine(l, maxAmp, pts, t, dt, top, bottom) {
    if (l.presence === "host-down") return drawHostLine(l, dt, top, bottom);
    l.y += (l.ty - l.y) * ease(0.12, dt);
    l.level += (targetLevel(l, t) - l.level) * ease(0.135, dt);
    l.spike *= Math.pow(0.93, dt * 24);
    // now and then a line bursts for a second or two, at a random moment
    if (t > l.nextBurst) {
      l.burst = l.presence === "ready" ? 0 : 0.3 + Math.random() * 0.5;
      l.nextBurst = t + 2 + Math.random() * 11;
    }
    l.burst *= Math.pow(0.96, dt * 24);
    const level = Math.min(1.25, Math.max(0, l.level) + l.spike * 0.7 + l.burst);
    // speed and wave spacing wander slowly, so a line never settles into one rhythm
    l.phase += dt * (0.18 + 0.8 * level) * l.sm * (1 + 0.3 * noise(t * 0.5, l.seed3));
    const fm = l.fm * (1 + 0.25 * noise(t * 0.4, l.seed2));
    // fades in when its agent starts working, and out when it finishes (or goes away)
    const alphaTarget = l.gone || l.merging ? 0 : 1;
    l.alpha += (alphaTarget - l.alpha) * ease(0.08, dt);

    // depth: 0 at the top (far) to 1 at the bottom (near). Far lines are dimmer, thinner and swing
    // less. A line that needs you is exempt, so it stays the first thing the eye finds.
    const needs = l.presence === "needs-you";
    const d = 1; // flat: every line equally near
    const heightWander = 0.75 + 0.35 * noise(t * 0.6, l.seed3);
    let amp = Math.max(1.2, maxAmp * (0.04 + 0.96 * level) * l.am * heightWander * (0.78 + 0.22 * d));
    // near the edge of the area a line swings less, so the black space above and below stays black
    amp = Math.min(amp, Math.max(3, Math.min(l.y - top, bottom - l.y) + 6));
    const width = WIDTH * (needs ? 1.3 : 0.8 + 0.55 * d);
    // one colour family for every agent; brightness follows how busy it is. Orange is the one accent.
    const hue = 200 + ((l.hue % 21) - 10);
    const main = needs ? "hsl(34,100%,58%)" : `hsl(${hue},68%,${50 + 22 * Math.min(1, level)}%)`;
    const pale = needs ? "hsl(40,100%,82%)" : `hsl(${hue},35%,86%)`;
    const base = l.alpha * (needs ? 1 : 0.42 + 0.58 * d);
    const fillDepth = Math.min(maxAmp * 1.3, H - l.y);

    trace(l.y, amp, 0, l.phase, l.seed, pts, main, base, width, fm, l.c2, fillDepth, l.alpha);
    // more activity, more signals: extra traces fade in as the level rises
    const second = smooth((level - 0.3) / 0.2);
    if (second > 0.02) trace(l.y, amp * 0.8, 1, l.phase, l.seed, pts, pale, base * 0.7 * second, width, fm, l.c2, 0, 1);
    const third = smooth((level - 0.65) / 0.2);
    if (third > 0.02) trace(l.y, amp * 0.6, 2, l.phase, l.seed, pts, main, base * 0.6 * third, width, fm, l.c2, 0, 1);
    if (needs) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 3 + l.seed);
      trace(l.y, amp, 0, l.phase, l.seed, pts, main, base * 0.22 * pulse, width * 3.2, fm, l.c2, 0, 1);
    }
  }

  let last = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    if (document.hidden || ts - last < FRAME_MS) return;
    const dt = Math.min((ts - last) / 1000, 0.2);
    last = ts;
    const t = ts / 1000;
    const now = performance.now();

    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);

    // a finished agent's line fades out after the delay; faded lines are dropped
    for (const [id, l] of lines) {
      if (!l.gone && l.presence === "ready" && !inMain("ready", l.readySince, now, DELAY)) l.merging = true;
      if ((l.gone || l.merging) && l.alpha < 0.02) lines.delete(id);
    }

    const mainLines = sortMain([...lines.values()].filter((l) => !l.merging && !l.gone));
    const { top, bottom } = lineArea(H, AIR);
    // flat, edge to edge (Juan 2026-12-05: the perspective did not make many agents readable)
    const ys = slots(mainLines.length, top, bottom);
    mainLines.forEach((l, i) => {
      l.ty = ys[i];
      if (l.fresh) { l.y = l.ty; l.fresh = false; } // a new line appears in its slot and fades in
    });

    const band = (bottom - top) / Math.max(mainLines.length, 1);
    // busy lines may rise above their slot and overlap the neighbours
    const maxAmp = Math.max(band * 0.45, Math.min(55, band * 3.5));
    const pts = mainLines.length > 24 ? 90 : 160;

    // far to near, so each line hides what is behind it
    for (const l of [...lines.values()].sort((a, b) => a.y - b.y)) drawLine(l, maxAmp, pts, t, dt, top, bottom);
    // SECOND PASS, kept for its motion: the lines advance twice per frame. Its first purpose (a dark slab over the
    // floor glow, Juan 2026-11-07) went with the glow on 2026-12-05, when Juan asked for flat lines and no glow.
    // far to near, so each line hides what is behind it
    for (const l of [...lines.values()].sort((a, b) => a.y - b.y)) drawLine(l, maxAmp, pts, t, dt, top, bottom);
    ctx.globalAlpha = 1;
    if (DEBUG) {
      // ?debug=1: log how long drawing takes, so a slow machine can be measured
      dbg.n++; dbg.ms += performance.now() - now;
      if (ts - dbg.at > 5000) {
        console.log(`frames=${dbg.n} avg_draw_ms=${(dbg.ms / dbg.n).toFixed(1)} lines=${lines.size} pts=${pts}`);
        dbg.n = 0; dbg.ms = 0; dbg.at = ts;
      }
    }
  }

  if (DEMO) startDemo(DEMO);
  else { listen(); poll(); }
  requestAnimationFrame(frame);
})();
