import { afterEach, describe, expect, it } from 'vitest';
import { lateRisk, setTolerances, tolerance, trainName } from '../src/engine/core';
import { inferOffset, samplesFrom, tolerancesFrom } from '../src/engine/learn';
import type { Journal } from '../src/engine/journal';

const T = (h: number, m: number, s = 0) => h * 3600 + m * 60 + s;

// The real drive to work on Dec 8, 2026: Clearway said 58 was clear (arrival ~7:06:27) and you were stopped about 65 s.
const dec8: Journal = {
  id: 1, date: 'Dec 8, 2026, 6:57 a.m.', to: 'work', summary: '58 Ave · said clear · stopped 65 s · wrong',
  events: [
    { t: T(7, 5, 52), kind: 'think', text: 'Committed to 58 Ave (on the avenue). 58 Ave ~7:06:27 AM: clear (next train 67 s later)' },
    { t: T(7, 7, 44), kind: 'outcome', text: '58 Ave: stopped about 65 s · prediction wrong' },
  ],
};

afterEach(() => setTolerances({}));

describe('trains that run off the timetable', () => {
  it('reads the Dec 8 stop as the 7:05 northbound running about a minute and a half late', () => {
    const off = inferOffset('58', T(7, 7, 40));
    expect(off).toBeGreaterThan(70);
    expect(off).toBeLessThan(100);
  });

  it('even before learning anything, a 7:06:27 arrival at 58 is flagged: the 7:05 northbound only just cleared', () => {
    const r = lateRisk('58', T(7, 6, 27));
    expect(r?.late).toBe(true);
    expect(trainName(r!)).toBe('the 7:05 AM northbound train');
  });

  it('learns a wider allowance at 58 from that trip', () => {
    const s = samplesFrom([dec8]);
    expect(s).toHaveLength(1);
    setTolerances(tolerancesFrom(s));
    // one late train moves 58 a third of the way from the 30 s default toward ~90 s
    expect(tolerance('58').late).toBeGreaterThan(45);
    expect(tolerance('58').late).toBeLessThan(60);
    expect(tolerance('61').late).toBe(30); // nothing learned there yet
  });

  it('never learns from simulator trips', () => {
    expect(samplesFrom([{ ...dec8, sim: true }])).toHaveLength(0);
    expect(samplesFrom([{ ...dec8, events: [...dec8.events, { t: 0, kind: 'world', text: 'Simulator truth: no train at the gate' }] }])).toHaveLength(0);
  });

  it('an arrival well clear of every train carries no caveat', () => {
    // 58 Ave, 7:02:10: the 7:00 northbound's gate lifted almost a minute ago (more than a late train would need),
    // and the 7:03 southbound's gate is not due down for another 24 s (more than an early one would take)
    expect(lateRisk('58', T(7, 2, 10))).toBeNull();
    // but 7:01:30 is only 16 s after that northbound's gate was due up: a slightly late train still has it down
    expect(lateRisk('58', T(7, 1, 30))?.late).toBe(true);
  });
});
