import { CROSSINGS, M_LAT, M_LON, type CrossingId } from '../engine/core';
import { TRAIN_TRIPS } from '../data/schedule';

/* A top-down, real-time model of Macleod Trail around the three crossings: signals, stop signs,
   rail gates, CTrains running a little late or early, and background traffic (IDM car following).
   Geometry traced from Google Maps (1 px = 1.79 m), anchored on the 58 Ave crossing. */

export interface Pt { x: number; y: number }
export const LAT0 = 51.001335244539284, LON0 = -114.0712;
export const P = (lat: number, lon: number): Pt => ({ x: (lon - LON0) * M_LON, y: (lat - LAT0) * M_LAT });
export const LL = (x: number, y: number) => ({ lat: LAT0 + y / M_LAT, lon: LON0 + x / M_LON });
const yA = {} as Record<CrossingId, number>;
CROSSINGS.forEach((c) => (yA[c.id] = (c.lat - LAT0) * M_LAT));
const G = (px: number, py: number): Pt => ({ x: 418.6 + (px - 578) * 1.79, y: (505 - py) * 1.79 });

export const N: Record<string, Pt> = {
  MN: G(497, -10), M50: G(475, 45), MK1: G(400, 240), MK2: G(345, 395), MK3: G(334, 450), M58: G(333, 505), M61: G(333, 733), MS: G(333, 860),
  T50: G(900, 45), E50e: G(1046, 45), N3: G(900, -10),
  C58: G(635, 505), S2_58: G(787, 505), T58: G(900, 505), E58e: G(1046, 505),
  C61: G(635, 733), S2_61: G(788, 733),
  C62: G(635, 800), S2_62: G(788, 800), W: G(812, 800), T62: G(900, 800), Cs: G(635, 860),
};
['M50', 'T50', 'E50e'].forEach((k) => (N[k].y = yA['50']));
['M58', 'C58', 'S2_58', 'T58', 'E58e'].forEach((k) => (N[k].y = yA['58']));
['M61', 'C61', 'S2_61'].forEach((k) => (N[k].y = yA['61']));
CROSSINGS.forEach((c) => (N['X' + c.id] = { x: P(c.lat, c.lon).x, y: yA[c.id] }));
{ const a = N.M50, b = N.MN, L = Math.hypot(b.x - a.x, b.y - a.y); N.S0 = { x: a.x + ((b.x - a.x) * 30) / L, y: a.y + ((b.y - a.y) * 30) / L }; }

export type Axis = 'NS' | 'EW';
export const SIG: Record<string, { cyc: number; NS: [number, number]; EW: [number, number] }> = {
  M50: { cyc: 86, NS: [0, 52], EW: [58, 80] }, M58: { cyc: 86, NS: [0, 50], EW: [56, 80] }, M61: { cyc: 86, NS: [0, 48], EW: [54, 80] },
  C58: { cyc: 70, NS: [0, 26], EW: [32, 64] }, C61: { cyc: 64, NS: [0, 26], EW: [32, 58] }, T58: { cyc: 64, NS: [0, 24], EW: [30, 58] },
};
export const STOP: Record<string, Axis> = { T50: 'NS', S2_58: 'NS', S2_61: 'EW', S2_62: 'EW', T62: 'NS' };
const GATE: Record<string, CrossingId> = { X50: '50', X58: '58', X61: '61' };
export type RoadType = 'mac' | 'ave' | 'loc';
export const ROADS: { t: RoadType; n: string[] }[] = [
  { t: 'mac', n: ['MN', 'S0', 'M50', 'MK1', 'MK2', 'MK3', 'M58', 'M61', 'MS'] },
  { t: 'ave', n: ['M50', 'X50', 'T50', 'E50e'] }, { t: 'ave', n: ['M58', 'X58', 'C58', 'S2_58', 'T58', 'E58e'] }, { t: 'ave', n: ['M61', 'X61', 'C61', 'S2_61'] },
  { t: 'ave', n: ['C58', 'C61', 'C62', 'Cs'] }, { t: 'loc', n: ['C62', 'S2_62', 'W', 'T62'] }, { t: 'loc', n: ['S2_58', 'S2_61', 'S2_62'] }, { t: 'loc', n: ['N3', 'T50', 'T58', 'T62'] },
];
export const ADJ: Record<string, Set<string>> = {};
const STYPE: Record<string, RoadType> = {};
ROADS.forEach((r) => r.n.forEach((k, i) => {
  ADJ[k] = ADJ[k] || new Set();
  if (i > 0) { ADJ[k].add(r.n[i - 1]); STYPE[k + '|' + r.n[i - 1]] = STYPE[r.n[i - 1] + '|' + k] = r.t; }
  if (i < r.n.length - 1) ADJ[k].add(r.n[i + 1]);
}));
export const segT = (a: string, b: string): RoadType => STYPE[a + '|' + b] || 'ave';
const MAC_N = ['MN', 'M50', 'MK1', 'MK2', 'MK3', 'M58', 'M61', 'MS'], MAC_S = MAC_N.slice().reverse();
const ROUTES: [string[], number][] = [[MAC_N, 0.2], [MAC_S, 0.2],
  [['MN', 'M50', 'X50', 'T50', 'E50e'], 0.025], [['E50e', 'T50', 'X50', 'M50', 'MN'], 0.02], [['E50e', 'T50', 'X50', 'M50', 'MK1', 'MK2', 'MK3', 'M58', 'M61', 'MS'], 0.015],
  [['MS', 'M61', 'M58', 'X58', 'C58', 'S2_58', 'T58', 'E58e'], 0.03], [['E58e', 'T58', 'S2_58', 'C58', 'X58', 'M58', 'MK3', 'MK2', 'MK1', 'M50', 'MN'], 0.03],
  [['MS', 'M61', 'X61', 'C61', 'C62', 'Cs'], 0.025], [['Cs', 'C62', 'C61', 'X61', 'M61', 'MS'], 0.025],
  [['Cs', 'C62', 'C61', 'C58', 'X58', 'M58', 'MK3', 'MK2', 'MK1', 'M50', 'MN'], 0.015],
  [['N3', 'T50', 'T58', 'T62', 'S2_62', 'C62', 'Cs'], 0.015], [['Cs', 'C62', 'S2_62', 'T62', 'T58', 'T50', 'N3'], 0.015]];

export function seeded(s: number) {
  return () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const axisOf = (a: Pt, b: Pt): Axis => (Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? 'EW' : 'NS');
const limitOf = (a: string, b: string) => { const t = segT(a, b); return t === 'mac' ? 16.7 : t === 'ave' ? 13.9 : 11.1; };

export interface Train { dir: 'N' | 'S'; t: Record<CrossingId, number>; late: number }
export interface Vehicle {
  id: number; nodes: string[]; pts: Pt[]; cum: number[]; L: number; s: number; v: number; len: number;
  cleared: Record<number, 1>; stopT: number; hold?: boolean; ours?: boolean; drv?: number; hue?: number;
  block?: string | null; blockNode?: string | null; done?: boolean;
}

/* the rails, extended past 50 and 61 Ave */
export const TRK = (() => {
  const a = N.X50, b = N.X58, c = N.X61; const kN = (a.x - b.x) / (a.y - b.y), kS = (c.x - b.x) / (c.y - b.y);
  return { n: { x: a.x + kN * (1010 - a.y), y: 1010 }, a, b, c, s: { x: c.x + kS * (-720 - c.y), y: -720 } };
})();

export class World {
  t = 0;
  wd = 'Thu';
  trains: Train[] = [];
  V: Vehicle[] = [];
  me: Vehicle | null = null;
  off: Record<string, number> = {};
  dens = 1;
  rnd: () => number = Math.random;
  private vid = 0;

  reset(rnd: () => number) {
    this.rnd = rnd;
    this.off = {}; for (const k in SIG) this.off[k] = Math.floor(rnd() * SIG[k].cyc);
    this.trains = TRAIN_TRIPS.map((r) => { const u = rnd(); const late = u < 0.62 ? rnd() * 12 - 6 : u < 0.9 ? 8 + rnd() * 18 : 22 + rnd() * 30; return { dir: r[0], t: { '50': r[1], '58': r[2], '61': r[3] }, late: Math.round(late) }; });
  }
  sigState(n: string, ax: Axis, t = this.t): 'G' | 'A' | 'R' {
    const s = SIG[n], ph = (((t + (this.off[n] || 0)) % s.cyc) + s.cyc) % s.cyc, [a, b] = s[ax];
    if (ph >= a && ph < b) return 'G'; if (ph >= b && ph < b + 4) return 'A'; return 'R';
  }
  gateDown(id: CrossingId, t = this.t) { for (const tr of this.trains) { const s = tr.t[id] + tr.late; if (t >= s - 35 && t <= s + 30) return tr; } return null; }
  trainPos(tr: Train, t: number): Pt {
    const ids: CrossingId[] = ['50', '58', '61'], pts = [TRK.a, TRK.b, TRK.c], ts = ids.map((i) => tr.t[i] + tr.late);
    const seg = (i: number, j: number) => { const f = (t - ts[i]) / (ts[j] - ts[i]); return { x: pts[i].x + (pts[j].x - pts[i].x) * f, y: pts[i].y + (pts[j].y - pts[i].y) * f }; };
    if (tr.dir === 'N') { if (t < ts[1]) return seg(2, 1); return seg(1, 0); }
    if (t < ts[1]) return seg(0, 1); return seg(1, 2);
  }

  /* ---------- vehicles ---------- */
  build(v: Vehicle) { v.pts = v.nodes.map((k) => N[k]); v.cum = [0]; for (let i = 1; i < v.pts.length; i++) v.cum.push(v.cum[i - 1] + Math.hypot(v.pts[i].x - v.pts[i - 1].x, v.pts[i].y - v.pts[i - 1].y)); v.L = v.cum[v.cum.length - 1]; }
  mk(nodes: string[], o: Partial<Vehicle> = {}): Vehicle { const v = { id: this.vid++, nodes: nodes.slice(), s: 0, v: 0, len: 4.6, cleared: {}, stopT: 0, pts: [], cum: [], L: 0, ...o } as Vehicle; this.build(v); return v; }
  segAt(v: Vehicle, s: number) { let i = 1; while (i < v.cum.length - 1 && v.cum[i] < s) i++; return i; }
  pose(v: Vehicle, s: number) {
    s = Math.max(0, Math.min(v.L, s)); const i = this.segAt(v, s), a = v.pts[i - 1], b = v.pts[i], L = v.cum[i] - v.cum[i - 1] || 1, f = (s - v.cum[i - 1]) / L;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, hx: (b.x - a.x) / L, hy: (b.y - a.y) / L, i };
  }
  laneOf(v: Vehicle, i: number) { return segT(v.nodes[i - 1], v.nodes[i]) === 'mac' ? 7 : 3.2; }
  private idm(v: number, v0: number, gap: number | null, dv: number) {
    const a = 1.5, b = 2.4, s0 = 2.2, T = 1.3; let acc = a * (1 - Math.pow(v / Math.max(v0, 0.1), 4));
    if (gap != null) { const ss = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(a * b))); acc -= a * Math.pow(ss / Math.max(gap, 0.1), 2); }
    return Math.max(acc, -7.5);
  }
  private controlGap(v: Vehicle, t: number, dt: number) {
    for (let k = 1; k < v.nodes.length - 1; k++) {
      const n = v.nodes[k], sN = v.cum[k]; if (sN < v.s - 1) continue; if (sN - v.s > 140) break;
      const ax = axisOf(v.pts[k - 1], v.pts[k]); const off = n[0] === 'M' && ax === 'EW' ? 20 : n[0] === 'M' ? 12 : 9; const dist = sN - off - v.s; if (dist < -0.5) continue;
      let stop = false, why: string | null = null;
      if (SIG[n]) { const st = this.sigState(n, ax, t); if (st === 'R') stop = true; else if (st === 'A' && dist > (v.v * v.v) / (2 * 3.2) + 1) stop = true; why = stop ? 'light' : null; }
      else if (STOP[n] === ax && !v.cleared[k]) { stop = true; why = 'stop'; if (dist < 2.6 && v.v < 0.3) { v.stopT += dt; if (v.stopT > 1.6) { v.cleared[k] = 1; v.stopT = 0; stop = false; } } }
      else if (GATE[n]) { const g = this.gateDown(GATE[n], t); if (g && !(dist < (v.v * v.v) / (2 * 6))) { stop = true; why = 'gate'; } }
      if (stop) return { gap: dist, why, node: n };
    }
    return null;
  }
  private turnCap(v: Vehicle) {
    for (let k = 1; k < v.nodes.length - 1; k++) {
      const d = v.cum[k] - v.s; if (d < -6) continue; if (d > 40) break;
      const a = v.pts[k - 1], b = v.pts[k], c = v.pts[k + 1];
      const h1x = b.x - a.x, h1y = b.y - a.y, h2x = c.x - b.x, h2y = c.y - b.y;
      const cos = (h1x * h2x + h1y * h2y) / (Math.hypot(h1x, h1y) * Math.hypot(h2x, h2y));
      if (cos < 0.8) return 5.5 + 0.3 * Math.max(0, d);
    }
    return 99;
  }
  step(dt: number) {
    const t = this.t, V = this.V;
    const ps = V.map((v) => { const p = this.pose(v, v.s), ln = this.laneOf(v, p.i); return { x: p.x + p.hy * ln, y: p.y - p.hx * ln, hx: p.hx, hy: p.hy }; });
    V.forEach((v, ix) => {
      if (v.hold) { v.v = 0; return; }
      const p = ps[ix]; let lead: number | null = null, ldv = 0;
      for (let j = 0; j < V.length; j++) {
        if (j === ix) continue; const q = ps[j]; if (p.hx * q.hx + p.hy * q.hy < 0.55) continue;
        const dx = q.x - p.x, dy = q.y - p.y, al = dx * p.hx + dy * p.hy; if (al <= 0 || al > 80) continue; if (Math.abs(dx * p.hy - dy * p.hx) > 2.4) continue;
        const g = al - V[j].len; if (lead == null || g < lead) { lead = g; ldv = v.v - V[j].v; }
      }
      const c = this.controlGap(v, t, dt); v.block = c ? c.why : null; v.blockNode = c ? c.node : null;
      let gap = lead, dv = ldv; if (c && (gap == null || c.gap < gap)) { gap = c.gap; dv = v.v; }
      if (lead != null && (c == null || lead <= c.gap)) v.block = v.block || 'traffic';
      const i = this.segAt(v, v.s), v0 = Math.min(limitOf(v.nodes[i - 1], v.nodes[i]) * (v.drv || 1), this.turnCap(v));
      const acc = this.idm(v.v, v0, gap, dv); v.v = Math.max(0, v.v + acc * dt); v.s += v.v * dt;
    });
    for (let i = V.length - 1; i >= 0; i--) if (V[i] !== this.me && V[i].s >= V[i].L) V.splice(i, 1);
    for (const [nodes, rate] of ROUTES) {
      if (this.rnd() > rate * this.dens * dt) continue; const a = N[nodes[0]];
      if (V.some((v) => { const p = this.pose(v, v.s); return Math.hypot(p.x - a.x, p.y - a.y) < 22; })) continue;
      V.push(this.mk(nodes, { v: 9, drv: 0.88 + this.rnd() * 0.22, hue: Math.floor(this.rnd() * 4) }));
    }
    this.t += dt;
  }
  warm(sec: number) { const me = this.me; this.me = null; const end = this.t + sec; while (this.t < end) this.step(0.25); this.me = me; }
}
