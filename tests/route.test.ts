import { describe, expect, it } from 'vitest';
import { headingOf, routes, signalDelay } from '../src/engine/route';
import { LL, N } from '../src/engine/network';

const at = (k: string) => LL(N[k].x, N[k].y);
const mid = (a: string, b: string, f = 0.5) => LL(N[a].x + (N[b].x - N[a].x) * f, N[a].y + (N[b].y - N[a].y) * f);
const dir = (a: string, b: string) => headingOf(at(a), at(b));

describe('routing on the real streets', () => {
  it('heading to work from Macleod before 50 Ave: all three avenues, in order', () => {
    const r = routes(at('S0'), dir('MN', 'M50'), 'work');
    expect(r.onNetwork).toBe(true);
    expect(['50', '58', '61'].every((id) => r.reachable(id as '50'))).toBe(true);
    expect(r.to['50']!.time).toBeLessThan(r.to['58']!.time);
    expect(r.to['58']!.time).toBeLessThan(r.to['61']!.time);
  });

  it('once past 50 Ave on Macleod, 50 is behind you', () => {
    const r = routes(mid('MK1', 'MK2'), dir('MK1', 'MK2'), 'work');
    expect(r.reachable('50')).toBe(false);
    expect(r.reachable('58')).toBe(true);
    expect(r.reachable('61')).toBe(true);
  });

  it('on 61 Ave heading west to go home, only 61 is still possible', () => {
    const r = routes(mid('C61', 'X61', 0.4), dir('C61', 'X61'), 'home');
    expect(r.reachable('61')).toBe(true);
    expect(r.reachable('58')).toBe(false);
  });

  it('leaving work, both 58 and 61 are reachable, and the routes pay for the lights on the way', () => {
    const r = routes(at('W'), dir('W', 'S2_62'), 'home');
    expect(r.reachable('58')).toBe(true);
    expect(r.reachable('61')).toBe(true);
    expect(r.to['61']!.ctrl).toBeGreaterThan(0); // stop sign leaving work
  });

  it('still downtown (off the map), a work trip joins Macleod from the north', () => {
    const r = routes({ lat: 51.045, lon: -114.063 }, null, 'work');
    expect(r.onNetwork).toBe(false);
    expect(r.to['50']!.time).toBeGreaterThan(300);
    expect(r.reachable('50')).toBe(true);
  });

  it('a long red on a side street costs more than on Macleod', () => {
    expect(signalDelay('M58', 'EW')).toBeGreaterThan(signalDelay('M58', 'NS'));
  });
});
