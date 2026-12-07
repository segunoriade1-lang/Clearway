import { CROSSINGS, M_LAT, M_LON, type CrossingId } from './core';

/* The streets around the three crossings: Macleod Trail, the avenues, Centre St S, 2 St SE and 3 St SE,
   with their signals and stop signs. Traced from Google Maps (1 px = 1.79 m), anchored on the 58 Ave crossing.
   Shared by the simulator (which drives on it) and the trip engine (which routes on it during a real drive). */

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
export const axisOf = (a: Pt, b: Pt): Axis => (Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? 'EW' : 'NS');
