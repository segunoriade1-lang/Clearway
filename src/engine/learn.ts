import { DEFAULT_TOL, POST, setTolerances, type CrossingId, type Tolerance } from './core';
import { SCHEDULE } from '../data/schedule';
import { loadTrips, type Journal } from './journal';

/* Learning how far off the timetable the trains really run, from your own real drives.
   When you are stopped at a gate, the moment you get moving again is roughly when the gate lifted. Compare that with
   when the timetable says the gate should lift for the nearest train, and you have one sample of how late (or early)
   that train ran. Each crossing's tolerance follows the samples, so Clearway hedges where the trains really are erratic. */

export interface Sample { id: CrossingId; off: number }

/** How late (+) or early (-) the train that held the gate ran, given when the gate lifted. */
export function inferOffset(id: CrossingId, gateUp: number): number | null {
  let late: number | null = null, early: number | null = null;
  for (const [, s] of SCHEDULE[id]) {
    const x = gateUp - (s + POST);
    if (x >= -10 && x <= 180 && (late == null || x < late)) late = x;
    if (x < -10 && x >= -150 && (early == null || x > early)) early = x;
  }
  // a late train is far more common than an early one, so prefer it unless the early reading is much closer
  if (late != null && (early == null || late <= 2 * Math.abs(early))) return Math.max(0, Math.round(late));
  return early != null ? Math.round(early) : null;
}

/** Samples from real (not simulated) trips: every "stopped about N s" outcome. */
export function samplesFrom(trips: Journal[]): Sample[] {
  const out: Sample[] = [];
  for (const j of trips) {
    if (j.sim || j.events.some((e) => e.text.startsWith('Simulator truth'))) continue;
    if (j.events.some((e) => e.text === 'You said the gates are up: just traffic')) continue;
    const moving = j.events.find((e) => e.kind === 'world' && e.text.startsWith('Moving again at '));
    for (const e of j.events) {
      const m = e.kind === 'outcome' && /^(50|58|61) Ave: stopped about (\d+) s/.exec(e.text);
      if (!m) continue;
      // when you got moving again is when the gate lifted; older trips only have the crossing time, a few seconds later
      const off = inferOffset(m[1] as CrossingId, moving ? moving.t : e.t - 4);
      if (off != null) out.push({ id: m[1] as CrossingId, off });
    }
  }
  return out;
}

const q = (xs: number[], p: number) => { const a = xs.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; };

/** Per crossing: head toward the lateness seen in 4 of 5 stops (plus a little), within sensible bounds. */
export function tolerancesFrom(samples: Sample[]): Partial<Record<CrossingId, Tolerance>> {
  const out: Partial<Record<CrossingId, Tolerance>> = {};
  for (const id of ['50', '58', '61'] as CrossingId[]) {
    const xs = samples.filter((s) => s.id === id).map((s) => s.off); if (!xs.length) continue;
    const lates = xs.filter((x) => x >= 0), earlies = xs.filter((x) => x < 0).map((x) => -x);
    // move from the default toward what you've seen, more firmly as the evidence builds (one stop shifts it a third of the way)
    const toward = (d: number, seen: number, n: number) => Math.round(d + (seen - d) * (n / (n + 2)));
    out[id] = {
      late: lates.length ? Math.min(120, Math.max(DEFAULT_TOL.late, toward(DEFAULT_TOL.late, q(lates, 0.8) + 5, lates.length))) : DEFAULT_TOL.late,
      early: earlies.length ? Math.min(90, Math.max(DEFAULT_TOL.early, toward(DEFAULT_TOL.early, q(earlies, 0.8) + 5, earlies.length))) : DEFAULT_TOL.early,
      n: xs.length,
    };
  }
  return out;
}

/** Re-learn from everything saved so far. Call at start-up and after each real trip. */
export function relearn() { const s = samplesFrom(loadTrips()); setTolerances(tolerancesFrom(s)); return s; }
