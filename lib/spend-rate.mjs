// From 23blocks-OS/ai-maestro-visualization-experiments agent-signals/lib/spend.mjs (8916bec); the same rule as Lares.
// Real activity for the waves (Lares F012 step 3): the spend rate, from the cumulative cost in AI Maestro's status
// snapshots (GET /api/sessions/activity -> snapshots, by agent id and name, updated every 15-40 s per agent).
// Checked 2026-11-11: the hook's lastActivity changes only with the state, and context tokens can stand still for a
// whole turn, so neither is a rate. A drop in cost means a new conversation: the history starts over.
// The same rule as Lares (app/Sources/Lares/Network/NetworkData.swift, SpendTracker).
export function createSpendTracker({ windowMs = 180_000 } = {}) {
  const samples = new Map(); // id -> [{ t, cost }]
  return {
    add(id, cost, t) {
      let s = samples.get(id) ?? [];
      const last = s[s.length - 1];
      if (last && cost < last.cost) s = [];
      if (!s.length || s[s.length - 1].cost !== cost) s.push({ t, cost });
      s = s.filter((x) => t - x.t <= windowMs);
      samples.set(id, s);
    },
    // dollars per minute; null until two different costs, or one that has not moved for a minute
    rate(id, now) {
      const s = samples.get(id);
      if (!s?.length) return null;
      const first = s[0], last = s[s.length - 1];
      if (now - first.t < 60_000 && s.length < 2) return null;
      const spanMin = Math.max(now - first.t, 60_000) / 60_000;
      return (last.cost - first.cost) / spanMin;
    },
    forget(keep) { for (const id of [...samples.keys()]) if (!keep.has(id)) samples.delete(id); },
  };
}

// Wave height 0..1, log scale, full at $3/min (at $1/min, $0.82 and $4.40 looked the same; measured 2026-11-11).
export const FULL_AT_PER_MIN = 3;
export function levelFromRate(r) {
  if (r == null) return null;
  return Math.min(1, Math.max(0, Math.log10(1 + (Math.max(0, r) * 10) / FULL_AT_PER_MIN) / Math.log10(11)));
}
