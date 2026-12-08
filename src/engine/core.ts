import { SCHEDULE } from '../data/schedule';

export type CrossingId = '50' | '58' | '61';
export interface Crossing { id: CrossingId; name: string; lat: number; lon: number; /** seconds earlier than 61 Ave on the way to work */ off: number }
export interface LatLon { lat: number; lon: number }

export const CROSSINGS: Crossing[] = [
  { id: '50', name: '50 Avenue', lat: 51.008718107685766, lon: -114.06416461614306, off: -100 },
  { id: '58', name: '58 Avenue', lat: 51.001335244539284, lon: -114.06522523666436, off: -40 },
  { id: '61', name: '61 Avenue', lat: 50.997701771188254, lon: -114.06580348862182, off: 0 },
];
export const ORDER: CrossingId[] = ['50', '58', '61'];
export const crossing = (id: CrossingId) => CROSSINGS.find((c) => c.id === id)!;

/** Seconds a gate is down before / after the scheduled pass. */
export const PRE = 40, POST = 40;

export const M_LAT = 111320;
export const M_LON = 111320 * Math.cos((51 * Math.PI) / 180);
export const metres = (a: LatLon, b: LatLon) => Math.hypot((a.lat - b.lat) * M_LAT, (a.lon - b.lon) * M_LON);

/* ---------- clock: real Calgary time, or the simulator's ---------- */
let simClock: { t: number; wd: string } | null = null;
export const clock = {
  /** Point the clock at a simulated world (or back to real time with null). */
  useSim(s: { t: number; wd: string } | null) { simClock = s; },
  get simulated() { return simClock != null; },
  now(): { sec: number; wd: string } {
    if (simClock) return { sec: Math.floor(simClock.t), wd: simClock.wd };
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Edmonton', hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date());
    const g = (t: string) => p.find((x) => x.type === t)!.value;
    return { sec: (parseInt(g('hour'), 10) % 24) * 3600 + parseInt(g('minute'), 10) * 60 + parseInt(g('second'), 10), wd: g('weekday') };
  },
};
export const nowSec = () => clock.now().sec;

export function fmt(s: number, withSec = false) {
  s = Math.round(s);
  let h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60), x = s % 60;
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return h + ':' + String(m).padStart(2, '0') + (withSec ? ':' + String(x).padStart(2, '0') : '') + ' ' + ap;
}

/* ---------- schedule queries ---------- */
export interface Block { d: 'N' | 'S'; s: number; wait: number }
/** Is the gate at `id` down at time t (with an extra margin m seconds on both sides)? */
export function blockAt(id: CrossingId, t: number, m = 0): Block | null {
  for (const [d, s] of SCHEDULE[id]) if (t >= s - PRE - m && t <= s + POST + m) return { d, s, wait: Math.max(0, Math.round(s + POST - t)) };
  return null;
}
export function nextAfter(id: CrossingId, t: number): number | null {
  for (const [, s] of SCHEDULE[id]) if (s - PRE > t) return Math.round(s - PRE - t);
  return null;
}
/* Trains don't always keep to the timetable, and Clearway can't see them live (Calgary's live feed has buses only).
   So each crossing has a tolerance: how late (or early) a train may plausibly run. It starts at a sensible default
   and is learned from your own trips (see learn.ts). */
export interface Tolerance { late: number; early: number; n: number }
export const DEFAULT_TOL: Tolerance = { late: 30, early: 10, n: 0 };
let TOL: Partial<Record<CrossingId, Tolerance>> = {};
export const tolerance = (id: CrossingId): Tolerance => TOL[id] ?? DEFAULT_TOL;
export function setTolerances(t: Partial<Record<CrossingId, Tolerance>>) { TOL = t; }
/** A train that is not due at t, but would be if it ran late (gate still down after it) or early (gate already down). */
export interface Risk { d: 'N' | 'S'; s: number; late: boolean }
export function lateRisk(id: CrossingId, a0: number, a1 = a0): Risk | null {
  const tl = tolerance(id);
  for (const [d, s] of SCHEDULE[id]) {
    const up = s + POST, down = s - PRE;
    if (a1 > up && a0 <= up + tl.late) return { d, s, late: true };
    if (a0 < down && a1 >= down - tl.early) return { d, s, late: false };
  }
  return null;
}
export const trainName = (r: Risk) => 'the ' + fmt(r.s) + ' ' + (r.d === 'N' ? 'northbound' : 'southbound') + ' train';
/** Seconds between t and the nearest gate edge: small means "too close to call". */
export function edgeGap(id: CrossingId, t: number) {
  let g = 1e9;
  for (const [, s] of SCHEDULE[id]) g = Math.min(g, Math.abs(t - (s - PRE)), Math.abs(t - (s + POST)));
  return g;
}
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Edmonton' });
