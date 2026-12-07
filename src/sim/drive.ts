import { clock, fmt, type CrossingId } from '../engine/core';
import type { Dest } from '../engine/intents';
import { journalText, saveTrip, type Journal } from '../engine/journal';
import { session } from '../app/session';
import { createPulse, storage } from '../store/store';
import { LL, N, World, seeded, type Pt } from './world';

/* Runs Clearway's real trip engine inside the simulated world.
   - loops: drive N loops around a chosen time of day, scoring every call against the simulated gates
   - live:  one trip with your real voice, starting with "Where are we going?" */

export interface LoopResult {
  i: number; t0: number; dest: Dest; notes: string[]; gateWait: number; red: number; final?: string | null;
  crossAt?: number; arrivedAt?: number; j?: Journal; [k: string]: unknown;
  res: { x: CrossingId | null; said: string | null; gateWait: number; red: number; right: boolean | null } | null;
}
type Phase = 'idle' | 'ask' | 'run' | 'between' | 'arrived' | 'done';

const HOME_END = LL(N.MN.x, N.MN.y), WORK = LL(N.W.x, N.W.y);
export const parseHM = (s: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? +m[1] * 3600 + +m[2] * 60 : null; };
export const destFor = (t: number): Dest | null => (t < 12 * 3600 ? 'work' : t >= 16 * 3600 ? 'home' : null);
const pickTime = (dest: Dest, r: number) => (dest === 'work' ? Math.round(6.75 * 3600 + r * 2.25 * 3600) : Math.round(15.75 * 3600 + r * 2.5 * 3600));

export class Drive {
  w = new World();
  on = false; live = false; paused = false; phase: Phase = 'idle';
  dest: Dest | null = null; base = 0; loops = storage.get('dLoops', 5); i = 0; times: number[] = [];
  speed = storage.get('dSpeed', 2); voiceOn = true; follow = typeof window !== 'undefined' && window.innerWidth < 760;
  results: LoopResult[] = []; cur: LoopResult | null = null;
  trail: Pt[] = [];
  pulse = createPulse();
  private holdUntil = 0; private lastFix = -9; private betweenUntil = 0;
  private raf = 0; private rafT = 0; private lastBump = 0;
  onFrame: (() => void) | null = null;

  /* ---------- the driver (follows Clearway) ---------- */
  private decide() {
    const me = this.w.me; if (!me || me.done) return;
    // live: you are the driver, so the car goes where you chose. Loops: a scripted test driver follows Clearway.
    const pick = this.live ? session.trip?.driverPick ?? null : session.trip?.choice ?? null;
    const by = this.live ? 'as you chose' : 'as Clearway said';
    const near = (n: string) => { const k = me.nodes.indexOf(n); return k >= 0 && me.cum[k] - me.s < 8; };
    const last = me.nodes[me.nodes.length - 1];
    if (this.dest === 'work') {
      if (last === 'M50' && near('M50')) {
        const c = pick || '58';
        if (c === '50') { me.nodes.push('X50', 'T50', 'T58', 'T62', 'W'); this.note('Took 50 Ave, ' + by); } else me.nodes.push('MK1', 'MK2', 'MK3', 'M58');
        this.w.build(me);
      } else if (last === 'M58' && near('M58')) {
        const c = pick === '61' ? '61' : '58';
        if (c === '58') me.nodes.push('X58', 'C58', 'S2_58', 'T58', 'T62', 'W'); else me.nodes.push('M61', 'X61', 'C61', 'S2_61', 'S2_62', 'W');
        this.w.build(me); this.note('Took ' + c + ' Ave, ' + by);
      }
    } else if (last === 'S2_61' && near('S2_61')) {
      const c = pick === '58' ? '58' : '61'; const up = ['M58', 'MK3', 'MK2', 'MK1', 'M50', 'MN'];
      if (c === '58') me.nodes.push('S2_58', 'C58', 'X58', ...up); else me.nodes.push('C61', 'X61', 'M61', ...up);
      this.w.build(me); this.note('Took ' + c + ' Ave, ' + by);
    }
  }
  canTake = (id: CrossingId) => {
    const me = this.w.me; if (!me) return true; const ns = me.nodes, last = ns[ns.length - 1];
    if (this.dest === 'work') { if (last === 'M50') return true; if (ns.includes('X50')) return id === '50'; if (last === 'M58') return id !== '50'; if (ns.includes('X58')) return id === '58'; if (ns.includes('X61')) return id === '61'; return true; }
    if (last === 'S2_61') return id !== '50'; return ns.includes('X' + id);
  };
  private note(s: string) { this.cur?.notes.push(fmt(this.w.t, true) + '  ' + s); }

  /* ---------- loops ---------- */
  private placeCar(t: number) {
    const w = this.w;
    this.cur = { i: this.i, t0: t, dest: this.dest!, notes: [], gateWait: 0, red: 0, res: null };
    w.t = t - 150; w.V = []; w.me = null; w.warm(150); w.t = t;
    const me = w.mk(this.dest === 'work' ? ['S0', 'M50'] : ['W', 'S2_62', 'S2_61'], { ours: true, v: this.dest === 'work' ? 12 : 0, hold: true });
    if (this.dest === 'work') { const p0 = w.pose(me, 0); w.V = w.V.filter((v) => { const p = w.pose(v, v.s); return !(Math.abs(p.x) < 12 && Math.abs(p.y - p0.y) < 45); }); }
    w.V.push(me); w.me = me; this.trail = []; this.lastFix = -9; this.holdUntil = w.t + 4;
    this.note('Left ' + (this.dest === 'work' ? 'Macleod, 30 m before 50 Ave' : 'work') + ' at ' + fmt(w.t, true));
    return LL(N[me.nodes[0]].x, N[me.nodes[0]].y);
  }
  private host() {
    return { simulated: true, places: () => ({ home: HOME_END, work: WORK }), canTake: this.canTake, driverChooses: this.live, carWaits: this.live, onDest: (to: Dest) => this.onDest(to), onEnded: () => {} };
  }
  private beginLoop() {
    const ll = this.placeCar(this.times[this.i]); this.phase = 'run';
    void session.startTrip({ dest: this.dest!, pos: ll, how: 'time of day', muted: !this.voiceOn }, this.host());
    this.holdUntil = this.w.t + 4;
  }
  private endLoop() {
    const c = this.cur, trip = session.trip; if (!c || c.res) return;
    if (trip) {
      trip.journal.events.push({ t: clock.now().sec, kind: 'world', text: 'Simulator truth: ' + (c.gateWait >= 3 ? 'the gate stopped us ' + Math.round(c.gateWait) + ' s' : 'no train at the gate') + (c.red >= 3 ? ' · red lights ' + Math.round(c.red) + ' s' : '') });
      c.j = trip.journal; saveTrip(trip.journal);
    }
    const said = c.final || trip?.final || null; const stopped = c.gateWait >= 3;
    const right = said === 'clear' || said === 'train' ? (said === 'clear') !== stopped : null;
    c.res = { x: trip?.choice ?? null, said, gateWait: Math.round(c.gateWait), red: Math.round(c.red), right };
    if (trip?.active) trip.end(true);
    this.results.push(c);
    if (this.live) { this.phase = 'arrived'; this.pulse.bump(); return; }
    this.phase = 'between'; this.betweenUntil = performance.now() + 2200; this.pulse.bump();
  }
  private fix() {
    const me = this.w.me!; const p = this.w.pose(me, me.s), ll = LL(p.x, p.y);
    try { session.trip?.onPosition(ll, me.v); } catch (e) { console.error(e); }
  }
  private tick(dt: number) {
    if (this.phase !== 'run') return;
    const w = this.w, me = w.me!, trip = session.trip, c = this.cur!;
    if (me.hold && trip?.planned && w.t >= this.holdUntil && !trip.asking && (!this.live || trip.driverPick)) me.hold = false;
    this.decide(); w.step(dt);
    const k = me.nodes.findIndex((n, i) => n[0] === 'X' && me.cum[i] <= me.s && !c['x' + n]);
    if (k >= 0) { c['x' + me.nodes[k]] = 1; c.crossAt = w.t; }
    if (me.block === 'gate') c.gateWait += dt; else if (me.block === 'light' && me.v < 0.5) c.red += dt;
    if (w.t - this.lastFix >= 1) { this.lastFix = w.t; this.fix(); if (trip?.final && !c.crossAt) c.final = trip.final; }
    if (me.s >= me.L - 1) { if (!c.arrivedAt) { c.arrivedAt = w.t; this.fix(); } if (!trip?.active || w.t - c.arrivedAt > 6) this.endLoop(); }
  }
  private next() { this.i++; if (this.i >= this.loops) { this.phase = 'done'; this.pulse.bump(); return; } this.beginLoop(); }

  /** Batch loops around a time of day. Returns an error message, or null. */
  start(time: string, opts: { seed?: number } = {}): string | null {
    const base = parseHM(time); const dest = base == null ? null : destFor(base);
    if (base == null || !dest) return 'Pick a morning time (heading to work) or a time after 4 PM (heading home).';
    const rnd = opts.seed != null ? seeded(opts.seed) : Math.random;
    this.w.reset(rnd); this.w.dens = dest === 'home' ? 1.15 : 1;
    Object.assign(this, { on: true, live: false, dest, base, i: 0, results: [], paused: false });
    this.times = []; for (let i = 0; i < this.loops; i++) this.times.push(base + Math.round(rnd() * 1200 - 600));
    clock.useSim(this.w);
    this.beginLoop(); this.run(); this.pulse.bump();
    return null;
  }
  /** One trip with your voice. */
  startLive() {
    this.w.reset(Math.random); this.w.dens = 1;
    Object.assign(this, { on: true, live: true, dest: null, loops: 1, i: 0, results: [], paused: false, phase: 'ask' as Phase, cur: null });
    clock.useSim(this.w);
    this.w.t = pickTime(Math.random() < 0.5 ? 'work' : 'home', Math.random()); this.w.V = []; this.w.me = null; this.w.warm(90); this.trail = [];
    void session.startTrip({ muted: !this.voiceOn }, this.host());
    this.run(); this.pulse.bump();
  }
  private onDest(to: Dest) {
    if (!this.on || !this.live) return; if (this.dest === to && this.w.me) return;
    const first = !this.w.me; this.dest = to; this.w.dens = to === 'home' ? 1.15 : 1;
    const t = pickTime(to, Math.random());
    const trip = session.trip;
    if (first && trip) { const sh = t - this.w.t; trip.journal.events.forEach((e) => (e.t += sh)); }
    this.times = [t]; const ll = this.placeCar(t);
    if (trip) { trip.pos = ll; trip.lastFix = null; trip.dprev = null; }
    this.phase = 'run'; this.pulse.bump();
  }
  stop() {
    if (session.trip?.active) session.endTrip();
    this.phase = 'done'; this.on = false; this.live = false; clock.useSim(null);
    try { speechSynthesis.cancel(); } catch { /* ignore */ }
    this.pulse.bump();
  }
  /** Show the world without running (for the setup screen). */
  preview(time: string) {
    if (this.on) return;
    this.w.reset(Math.random); this.w.t = parseHM(time) || 16.5 * 3600; this.w.V = []; this.w.me = null; this.w.warm(120);
    this.run();
  }
  setVoice(on: boolean) { this.voiceOn = on; if (session.trip) session.trip.muted = !on; if (!on) try { speechSynthesis.cancel(); } catch { /* ignore */ } this.pulse.bump(); }
  setSpeed(x: number) { this.speed = x; storage.set('dSpeed', x); this.pulse.bump(); }
  setLoops(n: number) { this.loops = n; storage.set('dLoops', n); this.pulse.bump(); }

  /* ---------- frame loop ---------- */
  run() { if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t)); }
  halt() { cancelAnimationFrame(this.raf); this.raf = 0; this.rafT = 0; }
  private frame(ts: number) {
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = this.rafT ? Math.min(0.1, (ts - this.rafT) / 1000) : 0; this.rafT = ts;
    if (this.on && !this.paused) {
      if (this.phase === 'ask' || this.phase === 'arrived') { const n = Math.round((dt * this.speed) / 0.05); for (let i = 0; i < n; i++) this.w.step(0.05); }
      else if (this.phase === 'run') {
        const n = Math.round((dt * this.speed) / 0.05); for (let i = 0; i < n && this.phase === 'run'; i++) this.tick(0.05);
        const me = this.w.me;
        if (me) { const p = this.w.pose(me, me.s); const tl = this.trail; if (!tl.length || Math.hypot(tl[tl.length - 1].x - p.x, tl[tl.length - 1].y - p.y) > 6) { tl.push({ x: p.x, y: p.y }); if (tl.length > 160) tl.shift(); } }
      } else if (this.phase === 'between' && performance.now() > this.betweenUntil) this.next();
    }
    this.onFrame?.();
    if (ts - this.lastBump > 120) { this.lastBump = ts; this.pulse.bump(); }
  }

  /* ---------- export ---------- */
  exportText() {
    const r = this.results; const n = r.filter((c) => c.res && c.res.right != null), ok = n.filter((c) => c.res!.right).length;
    return 'CLEARWAY DRIVE SIMULATION\n' + new Date().toLocaleString('en-CA', { timeZone: 'America/Edmonton' }) + '\nAround ' + fmt(this.base || r[0]?.t0 || 0) + ' · ' + r.length + ' loops · ' + ok + ' of ' + n.length + ' calls right\n\n' +
      r.map((c) => { const s = c.res!; return '=== LOOP ' + (c.i + 1) + ' · left ' + fmt(c.t0, true) + ' · ' + (c.dest === 'work' ? 'to work' : 'home') + '\nCrossing ' + (s.x || 'none') + ' · Clearway said ' + (s.said || 'nothing') + ' · truth: ' + (s.gateWait >= 3 ? 'gate stopped us ' + s.gateWait + ' s' : 'no train wait') + (s.red >= 3 ? ', red lights ' + s.red + ' s' : '') + ' · ' + (s.right == null ? 'no call' : s.right ? 'RIGHT' : 'WRONG') + '\n' + (c.j ? journalText(c.j).split('\n').slice(3).join('\n') : ''); }).join('\n\n');
  }
}
export const drive = new Drive();
