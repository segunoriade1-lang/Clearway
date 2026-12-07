import { CROSSINGS, type CrossingId, type LatLon } from './core';
import { ADJ, N, P, ROADS, SIG, STOP, axisOf, segT, type Axis, type Pt, type RoadType } from './network';
import type { Dest } from './intents';

/* Routing on the real streets, so a live GPS drive gets the same picture of the road as the simulator:
   - snaps your fix to the street you are on, using your direction of travel
   - finds the quickest legal way to each crossing: no U-turns, and the tracks are crossed eastbound on the way
     to work and westbound on the way home
   - adds the typical wait at each signal (from its timing), each stop sign and each turn
   An avenue with no such route, or only an absurd detour, is "behind you". */

/** Typical cruising speed on each kind of road, a little under the limit. */
const CRUISE: Record<RoadType, number> = { mac: 15, ave: 12.5, loc: 10 };
const STOP_DELAY = 5, TURN_DELAY = 4;
/** How far from a street a fix can be and still count as on it (GPS noise). */
const SNAP = 45;

export interface RouteTo { id: CrossingId; time: number; /** seconds of it spent at lights and stop signs: the uncertain part */ ctrl: number; /** the worst case: a full red at every light left */ ctrlMax: number; dist: number; path: string[] }
export interface Routes {
  /** the fix is on (or next to) one of the mapped streets */
  onNetwork: boolean;
  to: Partial<Record<CrossingId, RouteTo>>;
  /** reachable without a U-turn or a silly detour */
  reachable(id: CrossingId): boolean;
  /** where we think you are, for the log */
  where: string;
  /** the fix these routes were computed from */
  at?: LatLon;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** Expected wait for a random arrival at a signal: P(red) × mean remaining red = red² / (2 · cycle). */
export function signalDelay(node: string, axis: Axis): number {
  const s = SIG[node]; if (!s) return 0;
  const [a, b] = s[axis]; const red = s.cyc - (b - a);
  return (red * red) / (2 * s.cyc);
}
const turned = (a: Pt, b: Pt, c: Pt) => {
  const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
  return (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1) < 0.82;
};

/** Pass through `n`, having come from `prev`, heading for `next`: what it costs at the intersection. */
function nodeCost(prev: string | null, n: string, next: string) {
  if (!prev) return { t: 0, ctrl: 0, max: 0 };
  const ax = axisOf(N[prev], N[n]);
  let ctrl = signalDelay(n, ax), max = 0;
  const s = SIG[n]; if (s) max = s.cyc - (s[ax][1] - s[ax][0]) + 3;
  if (STOP[n] === ax) { ctrl += STOP_DELAY; max += STOP_DELAY * 2; }
  const turn = turned(N[prev], N[n], N[next]) ? TURN_DELAY : 0;
  return { t: ctrl + turn, ctrl, max };
}

/** Which way you cross the tracks: east to work, west going home. */
const rightWay = (dest: Dest, from: string, xNode: string) => (dest === 'work' ? N[from].x < N[xNode].x : N[from].x > N[xNode].x);

interface Start { node: string; prev: string | null; t: number; d: number; ctrl: number; max: number }

/** Snap a fix to the streets. `heading` is a unit vector (east, north) or null when not moving. */
function snap(q: Pt, heading: Pt | null): { starts: Start[]; off: number; where: string } {
  let best = 1e9, where = '';
  const starts: Start[] = [];
  for (const r of ROADS) for (let i = 1; i < r.n.length; i++) {
    const a = r.n[i - 1], b = r.n[i], A = N[a], B = N[b];
    const L = dist(A, B), ux = (B.x - A.x) / L, uy = (B.y - A.y) / L;
    const s = Math.max(0, Math.min(L, (q.x - A.x) * ux + (q.y - A.y) * uy));
    const d = Math.hypot(A.x + ux * s - q.x, A.y + uy * s - q.y);
    if (d < best) { best = d; where = a + '–' + b; }
    if (d > SNAP) continue;
    const cruise = CRUISE[r.t];
    // toward b, or toward a; with a heading, only the direction you are actually driving
    const fwd = heading ? heading.x * ux + heading.y * uy : 0;
    if (!heading || fwd > 0.3) starts.push({ node: b, prev: a, t: (L - s) / cruise, d: L - s, ctrl: 0, max: 0 });
    if (!heading || fwd < -0.3) starts.push({ node: a, prev: b, t: s / cruise, d: s, ctrl: 0, max: 0 });
  }
  return { starts, off: best, where };
}

/**
 * Quickest legal route from a fix to each crossing.
 * Off the mapped streets (e.g. still downtown), you join at the nearest end: Macleod from the north on the
 * way to work, otherwise the nearest street corner.
 */
export function routes(p: LatLon, heading: Pt | null, dest: Dest): Routes {
  const q = P(p.lat, p.lon);
  let { starts, off, where } = snap(q, heading);
  let onNetwork = starts.length > 0;
  if (!onNetwork) {
    // drive to the network first: straight-line distance stretched a little for real streets
    if (dest === 'work') { const d = dist(q, N.MN) * 1.3; starts = [{ node: 'MN', prev: null, t: d / 13, d, ctrl: 0, max: 0 }]; where = 'approaching Macleod from the north'; }
    else {
      let k = 'W', bd = 1e9; for (const n in N) { const d = dist(q, N[n]); if (d < bd) { bd = d; k = n; } }
      const d = bd * 1.4; starts = [{ node: k, prev: null, t: d / 11, d, ctrl: 0, max: 0 }]; where = 'joining at ' + k;
    }
  } else where = 'on ' + where + (off > 15 ? ' (±' + Math.round(off) + ' m)' : '');

  // Dijkstra over (node, came-from) so that U-turns and the approach to each signal are known
  type S = { node: string; prev: string | null; t: number; d: number; ctrl: number; max: number; path: string[] };
  const best: Record<string, number> = {};
  const open: S[] = starts.map((s) => ({ ...s, path: s.prev ? [s.prev, s.node] : [s.node] }));
  const to: Partial<Record<CrossingId, RouteTo>> = {};
  while (open.length) {
    let bi = 0; for (let i = 1; i < open.length; i++) if (open[i].t < open[bi].t) bi = i;
    const s = open.splice(bi, 1)[0];
    const key = s.node + '|' + s.prev;
    if (best[key] != null && best[key] <= s.t) continue;
    best[key] = s.t;
    if (s.node[0] === 'X' && s.prev) {
      const id = s.node.slice(1) as CrossingId;
      if (rightWay(dest, s.prev, s.node) && !to[id]) to[id] = { id, time: s.t, ctrl: s.ctrl, ctrlMax: s.max, dist: s.d, path: s.path };
    }
    if (s.t > 900) continue; // nobody detours 15 minutes for a crossing
    for (const m of ADJ[s.node] || []) {
      if (m === s.prev) continue; // no U-turns
      const L = dist(N[s.node], N[m]), c = nodeCost(s.prev, s.node, m);
      open.push({ node: m, prev: s.node, t: s.t + c.t + L / CRUISE[segT(s.node, m)], d: s.d + L, ctrl: s.ctrl + c.ctrl, max: s.max + c.max, path: [...s.path, m] });
    }
  }

  // A route that is far longer than going straight there means the avenue is behind you.
  const reachable = (id: CrossingId) => {
    const r = to[id]; if (!r) return false;
    const c = CROSSINGS.find((x) => x.id === id)!, straight = dist(q, P(c.lat, c.lon));
    return r.dist <= Math.max(straight * 2.2, straight + 700);
  };
  return { onNetwork, to, reachable, where };
}

/** Direction of travel between two fixes, as a unit vector (east, north), or null if you barely moved. */
export function headingOf(a: LatLon, b: LatLon, minMetres = 4): Pt | null {
  const A = P(a.lat, a.lon), B = P(b.lat, b.lon), d = dist(A, B);
  return d < minMetres ? null : { x: (B.x - A.x) / d, y: (B.y - A.y) / d };
}
