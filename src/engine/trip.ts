import { CROSSINGS, ORDER, M_LAT, M_LON, blockAt, crossing, edgeGap, fmt, lateRisk, metres, nextAfter, nowSec, trainName, type Risk, type Block, type Crossing, type CrossingId, type LatLon } from './core';
import { normalize } from '../voice/text';
import { describeIntent, parseDest, parseIntent, pickId, type Dest } from './intents';
import { newJournal, saveTrip, type Journal, type JournalKind } from './journal';
import { matrix, type LiveTraffic } from './traffic';
import { headingOf, routes, type Routes } from './route';
import type { Pt } from './network';
import { inferOffset, relearn } from './learn';
import type { Places, Prefs } from '../store/store';
import type { Priority, VoiceAgent } from '../voice/agent';

/* The trip engine: plans which avenue to cross at, re-checks as you get closer, and talks about it.
   Ported from the original Clearway.html with the same decisions and wording; all talking and
   listening now goes through the VoiceAgent, which owns turn-taking. */

export interface Status { c: Crossing; id: CrossingId; arr: number; b: Block | null; ok: boolean }
type Verdict = 'clear' | 'train' | 'tight';

export interface TripHost {
  agent: VoiceAgent;
  places(): Places;
  prefs(): Prefs;
  /** in the simulator, the car can only reach some avenues from where it is */
  canTake?(id: CrossingId): boolean;
  onDest?(to: Dest): void;
  simulated: boolean;
  onEnded?(): void;
  /** Clearway recommends and asks the driver which avenue they will take (live simulator and real drives). */
  driverChooses?: boolean;
  /** The car cannot move until the driver picks (the live simulator), so keep asking. On a real drive you choose by driving. */
  carWaits?: boolean;
  changed(): void;
  log(kind: string, text: string): void;
}

const YES = /^(yes|yeah|yep|ok|okay|sure|alright|fine|sounds good|go with (that|it)|do that|that one|let'?s do (it|that))/;
const ALLOW: Record<Dest, Record<CrossingId, number>> = { work: { '50': 12, '58': 25, '61': 35 }, home: { '50': 30, '58': 35, '61': 45 } };
const waitTail = (w: number) => (w < 20 ? 'only a few seconds' : w < 45 ? 'about thirty seconds' : w < 75 ? 'about a minute' : 'a little over a minute');
const waitLine = (w: number) => (w < 20 ? 'It should only take a few seconds.' : 'Expect ' + waitTail(w) + '.');
/** Fixes less precise than this are not used for decisions. */
const ROUGH = 50;
const etaP = (s: number) => s < 45 ? 'You get there in about thirty seconds.' : s < 90 ? 'You get there in about a minute.' : s < 150 ? 'You get there in about two minutes.' : s < 210 ? 'You get there in about three minutes.' : s < 420 ? 'You get there in about five minutes.' : 'You get there in more than five minutes.';

export class Trip {
  active = false;
  to: Dest | null = null;
  planned = false; committed = false; crossed = false; arrived = false;
  onAve: CrossingId | null = null;
  choice: CrossingId | null = null; choiceSince = 0; reason = '';
  final: Verdict | null = null; hedged = false; userPick = false; deviated = false; asking = false;
  /** The crossing the driver chose themself. Clearway never fills this in for them. */
  driverPick: CrossingId | null = null;
  voiced: { x: CrossingId; v: Verdict; t?: number } | null = null;
  pos: LatLon | null = null; v: number | null = null; lastFix: number | null = null;
  /** direction of travel (unit vector east, north), kept while stopped */
  heading: Pt | null = null;
  /** the latest routes on the real streets from where you are */
  route: Routes | null = null;
  stopSec = 0; minD = 1e9; reroutes = 0; recheckN = 0; recheckAt: number | null = null;
  badSince: number | null = null; altSince: number | null = null; altId: CrossingId | null = null;
  divN = 0; dprev: Partial<Record<CrossingId, number>> | null = null; allow: Partial<Record<CrossingId, number>> = {};
  /** worst-case delay still ahead (a full red at every light left) */
  allowMax: Partial<Record<CrossingId, number>> = {};
  pastAll = false;
  /** GPS precision of the latest fix (m), and arrival tracking */
  acc: number | null = null; roughNoted = false; parkedFor = 0; arriveDist: number | null = null;
  /** stopped at the gate: how long this stop has lasted, when you got moving again, and what you told us */
  stopRun = 0; stopEndAt: number | null = null; gateAsked = false; gateConfirmed: boolean | null = null; apologised = false;
  /** already said where we are heading (before GPS found you) */
  headed = false;
  muted = false;
  lastCall = '';
  said = '';
  journal: Journal = newJournal();
  lastState: { st: Status[]; best: Status | null; t: number } | null = null;
  live: LiveTraffic | null = null;
  advice: { id: CrossingId; ok: boolean; sub: string } | null = null;
  private watch: number | null = null;
  private liveT: ReturnType<typeof setInterval> | undefined;
  private wake: WakeLockSentinel | null = null;

  constructor(private host: TripHost) {}

  /* ----------------------------------------------------------- speaking + journal */
  private j(kind: JournalKind, text: string) { this.journal.events.push({ t: nowSec(), kind, text }); }
  private say(text: string, o: { call?: boolean; priority?: Priority; windowAfter?: number } = {}): Promise<void> {
    this.j('said', text); this.said = text; if (o.call) this.lastCall = text; this.host.changed();
    if (this.muted && (o.call || this.host.simulated)) return Promise.resolve();
    return this.host.agent.say(text, { priority: o.priority, key: o.call ? 'call' : undefined, windowAfter: o.windowAfter });
  }
  private async ask(question: string, accepts: (t: string) => boolean): Promise<string> {
    this.said = question; this.j('said', question); this.host.changed();
    if (this.muted && this.host.simulated) return ''; // voice off in the simulator: nobody to ask
    const a =await this.host.agent.ask(question, { accepts, timeoutMs: 7000 });
    if (a) this.j('heard', '"' + a + '"');
    return a ?? '';
  }

  /* ----------------------------------------------------------- start / end */
  async start(o: { dest?: Dest; pos?: LatLon; how?: string; muted?: boolean } = {}) {
    this.journal.sim = this.host.simulated;
    const pl = this.host.places();
    if ((!pl.home || !pl.work) && !this.host.simulated) { this.say('Set your home and work in Places first.'); return false; }
    this.active = true; this.muted = !!o.muted;
    this.host.agent.start();
    if (!this.host.simulated) {
      try { if ('wakeLock' in navigator) this.wake = await navigator.wakeLock.request('screen'); } catch { /* ignore */ }
      try {
        if ('geolocation' in navigator) this.watch = navigator.geolocation.watchPosition((p) => this.onPosition({ lat: p.coords.latitude, lon: p.coords.longitude }, p.coords.speed, p.coords.accuracy), () => this.j('world', 'No GPS: using your usual drive time'), { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
      } catch { /* ignore */ }
      this.liveT = setInterval(() => this.refreshLive(), 20000);
    }
    if (o.dest) { if (o.pos) this.pos = o.pos; this.setDest(o.dest, o.how || 'set'); return true; }
    this.askDest(0);
    return true;
  }
  private async askDest(n: number): Promise<void> {
    const ans = await this.ask(n === 0 ? 'Where are we going? Home or work?' : 'Sorry, I did not catch that. Home or work?', (a) => !!parseDest(a));
    if (!this.active || this.to) return;
    const d = parseDest(ans);
    if (d) return this.setDest(d, 'you said');
    if (n === 0) return this.askDest(1);
    const g = this.guessDest();
    this.j('decide', 'No clear answer; assumed ' + g);
    await this.say(g === 'home' ? 'I will assume home. Say Clearway, then work, to change it.' : 'I will assume work. Say Clearway, then home, to change it.');
    if (this.active && !this.to) this.setDest(g, 'assumed');
  }
  private guessDest(): Dest {
    const p = this.pos, pl = this.host.places();
    if (p && pl.work && metres(p, pl.work) < 600) return 'home';
    if (p && pl.home && metres(p, pl.home) < 600) return 'work';
    return new Date().getHours() >= 12 ? 'home' : 'work';
  }
  end(done = true) {
    if (!this.active && !done) return;
    this.active = false;
    this.host.agent.stop();
    try { if (this.watch != null) navigator.geolocation.clearWatch(this.watch); } catch { /* ignore */ }
    clearInterval(this.liveT);
    try { void this.wake?.release(); } catch { /* ignore */ }
    if (this.journal.summary === 'In progress') this.journal.summary = this.choice ? this.choice + ' Ave · ended before the crossing' : 'Ended before planning';
    this.j('world', 'Trip ended');
    saveTrip(this.journal);
    this.host.changed();
    this.host.onEnded?.();
  }
  private async refreshLive() {
    if (!this.active || !this.pos) return;
    const d = await matrix(this.pos, this.host.prefs().mbToken);
    if (!d || !this.pos) return;
    const road: Partial<Record<CrossingId, number>> = {};
    for (const c of CROSSINGS) { const dy = (this.pos.lat - c.lat) * M_LAT, dx = Math.abs(this.pos.lon - c.lon) * M_LON; road[c.id] = this.to === 'work' ? Math.max(dy, 0) + dx : Math.abs(dy) + dx; }
    this.live = { d, at: nowSec(), road };
  }

  setDest(to: Dest, how?: string) {
    this.host.onDest?.(to);
    Object.assign(this, { to, planned: false, committed: false, crossed: false, onAve: null, reroutes: 0, badSince: null, altSince: null });
    this.journal.to = to;
    this.j('decide', 'Destination: ' + to + (how ? ' (' + how + ')' : ''));
    if (this.pos) { this.planned = true; this.plan(true); } else { this.headed = true; this.say((to === 'home' ? 'Heading home.' : 'Heading to work.') + ' I will plan as soon as GPS finds you.'); }
    this.host.changed();
  }

  /* ----------------------------------------------------------- planning */
  private allowedIds(p: LatLon | null): CrossingId[] {
    if (this.to === 'work') return ORDER.slice();
    return p && p.lat > 51.005 ? ORDER.slice() : ['58', '61'];
  }
  private routeAllow(id: CrossingId, road: number) { return (ALLOW[this.to!]?.[id] ?? 0) * Math.min(1, road / 500); }
  etas(p: LatLon | null, v: number | null, ignoreCommit = false): Partial<Record<CrossingId, number>> {
    const out: Partial<Record<CrossingId, number>> = {}; const t = nowSec(); const prefs = this.host.prefs();
    const base = (c: Crossing) => (this.to === 'home' ? prefs.minH : prefs.minW) * 60 + (this.to === 'home' ? 0 : c.off);
    for (const c of CROSSINGS) {
      if (!this.allowedIds(p).includes(c.id)) continue;
      if (this.committed && !ignoreCommit && c.id !== this.choice) continue;
      if (!p) { out[c.id] = t + base(c); continue; }
      // Route on the real streets: the same roads, signals and stop signs the simulator drives on.
      const R = this.route && this.route.at === p ? this.route : (this.route = Object.assign(routes(p, this.heading, this.to!), { at: p }));
      const r = R.to[c.id];
      if (r) {
        const keep = this.committed && c.id === this.choice; // never drop the avenue you are committed to
        if (!R.reachable(c.id) && !keep) continue;
        let eta = !R.onNetwork && r.dist > 4000 ? base(c) : r.time;
        this.allow[c.id] = r.ctrl; this.allowMax[c.id] = r.ctrlMax;
        const L = this.live;
        if (L && t - L.at < 60 && L.d[c.id] != null && (L.road[c.id] ?? 0) > 30) eta = L.d[c.id]! * Math.min(1.5, r.dist / L.road[c.id]!);
        out[c.id] = t + eta;
        continue;
      }
      if (R.onNetwork && !(this.committed && c.id === this.choice)) continue; // no legal way there from here
      const dy = (p.lat - c.lat) * M_LAT, dx = Math.abs(p.lon - c.lon) * M_LON;
      if (this.to === 'work' && dy < -60 && c.id !== this.onAve) continue;
      const road = this.to === 'work' ? Math.max(dy, 0) + dx : Math.abs(dy) + dx;
      let eta: number;
      if (road > 4000) eta = base(c);
      else { const cruise = Math.max(v || 0, road > 800 ? 13 : 11.5); const al = this.onAve === c.id ? 0 : this.routeAllow(c.id, road); this.allow[c.id] = al; eta = road / cruise + al; }
      const L = this.live;
      if (L && t - L.at < 60 && L.d[c.id] != null && (L.road[c.id] ?? 0) > 30) eta = L.d[c.id]! * Math.min(1.5, road / L.road[c.id]!);
      out[c.id] = t + eta;
    }
    return out;
  }
  judge(arr: Partial<Record<CrossingId, number>>, m = 5): Status[] {
    return (Object.keys(arr) as CrossingId[]).map((id) => { const a = arr[id]!; const b = blockAt(id, a, m); return { c: crossing(id), id, arr: a, b, ok: !b }; })
      .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  }
  /** A firm call has to hold from the best case (green all the way) to the worst (a full red at every light left). */
  private verdictBoth(id: CrossingId, arr: number, m: number) {
    const a0 = arr - (this.allow[id] || 0), a1 = a0 + Math.max(this.allow[id] || 0, this.allowMax[id] ?? 0);
    const b0 = blockAt(id, a0, m), bm = blockAt(id, arr, m), b1 = blockAt(id, a1, m);
    const all = [b0, bm, b1];
    const risk = all.every((b) => !b) ? lateRisk(id, a0, a1) : null;
    return { sure: all.every((b) => !!b === !!b0) && !risk, train: all.every((b) => !!b), clear: all.every((b) => !b) && !risk, b: bm || b0 || b1, risk };
  }
  /** The late train (or early one) that could still spoil a "clear" at this arrival, allowing for the lights ahead. */
  private riskFor(s: Status): Risk | null { return s.ok ? lateRisk(s.id, s.arr - (this.allow[s.id] || 0), s.arr + ((this.allowMax[s.id] ?? 0) - (this.allow[s.id] || 0))) : null; }
  /** "It should be clear", said honestly: name the train that could spoil it if it runs off schedule. */
  private clearLine(s: Status) {
    const r = this.riskFor(s);
    return r ? 'It should be clear, unless ' + trainName(r) + ' is running ' + (r.late ? 'late' : 'early') + '.' : 'It should be clear when you get there.';
  }
  private choose(st: Status[]) {
    const P = st.find((s) => s.id === this.usual()); if (P?.ok) return P;
    const clear = st.filter((s) => s.ok).sort((a, b) => a.arr - b.arr); if (clear.length) return clear[0];
    return st.slice().sort((a, b) => a.b!.wait + a.arr - (b.b!.wait + b.arr))[0] || null;
  }
  private why(st: Status[]) {
    return st.map((s) => s.id + ' Ave ~' + fmt(s.arr, true) + ': ' + (s.ok ? 'clear' + (nextAfter(s.id, s.arr) != null ? ' (next train ' + nextAfter(s.id, s.arr) + ' s later)' : '') : 'train (' + (s.b!.d === 'N' ? 'northbound' : 'southbound') + ' ' + fmt(s.b!.s, true) + ', ~' + s.b!.wait + ' s wait)')).join(' · ');
  }
  private usual(): CrossingId { const p = this.host.prefs(); return this.to === 'work' ? p.work : p.home; }
  private setChoice(c: Status, why: string) { this.choice = c.id; this.choiceSince = nowSec(); this.reason = why; this.showAdvice(c); }
  private setLastState(st: Status[], pick: Status | null) { this.lastState = { st, best: pick, t: nowSec() }; }
  private showAdvice(s: Status | null, extra?: string) { this.advice = s ? { id: s.id, ok: s.ok, sub: extra || (s.ok ? 'clear' : 'train · ~' + s.b!.wait + ' s') } : null; this.host.changed(); }

  plan(first = false) {
    const st = this.judge(this.etas(this.pos, this.v)); if (!st.length) return;
    const u = this.usual(), U = st.find((s) => s.id === u), n = st.length;
    const clear = st.filter((s) => s.ok).sort((a, b) => a.arr - b.arr);
    const L = this.headed ? [] : [this.to === 'home' ? 'Heading home.' : 'Heading to work.'];
    let c: Status, ask = false, alt: Status | null = null;
    this.j('think', this.why(st));
    if (n === 1) {
      c = st[0]; L.push('Only ' + c.id + ' Avenue is left on the way.');
      if (c.ok) L.push(this.clearLine(c)); else { L.push('Heads up, a train should be there when you arrive.'); L.push(waitLine(c.b!.wait)); }
      this.reason = c.id + ' is the only one left on the way.';
    } else if (clear.length === n) {
      c = U || clear[0]; ask = true;
      L.push(n === 3 ? 'All three avenues should be clear when you get there.' : 'Both ' + st[0].id + ' and ' + st[1].id + ' should be clear when you get there.');
      L.push('Which one would you like today?'); if (U) L.push('Your usual is ' + u + '.');
      this.reason = 'All of them should be clear, so I went with ' + c.id + '.';
    } else if (U?.ok) {
      c = U; L.push('Your usual, ' + u + ', should be clear when you get there.'); this.reason = u + ' is your usual, and it should be clear.';
    } else if (clear.length) {
      c = clear[0];
      if (U) L.push('Your usual, ' + u + ', will have a train when you get there.');
      if (clear.length === 1) {
        if (n === 3) { L.push('Of all three, only ' + c.id + ' Avenue should be clear by the time you reach it.'); L.push('Take ' + c.id + ' today.'); }
        else L.push(c.id + ' should be clear, so take ' + c.id + ' today.');
      } else { alt = clear[1]; L.push(c.id + ' and ' + alt.id + ' should both be clear.'); L.push(c.id + ' is the quicker one, so take ' + c.id + '.'); L.push('If you would rather take ' + alt.id + ', just say so.'); }
      this.reason = U ? 'Your usual, ' + u + ', will have a train, and ' + c.id + ' should be clear.' : alt ? c.id + ' and ' + alt.id + ' were both clear, and ' + c.id + ' is quicker.' : c.id + ' is the only one that should be clear.';
    } else {
      c = st.slice().sort((a, b) => a.b!.wait + a.arr - (b.b!.wait + b.arr))[0];
      if (n === 3) L.push('All three will have a train when you get there.');
      else if (this.to === 'home') L.push('Your two crossings, ' + st[0].id + ' and ' + st[1].id + ', will both have trains.');
      else L.push('Both ' + st[0].id + ' and ' + st[1].id + ' will have trains when you get there.');
      L.push(c.id + ' will be the ' + (n === 2 ? 'shorter' : 'shortest') + ' wait, ' + waitTail(c.b!.wait) + '.');
      this.reason = 'Every option has a train, and ' + c.id + ' has the shortest wait.';
    }
    this.hedged = !ask && c.arr - nowSec() > 45 && edgeGap(c.id, c.arr) < 20;
    const risk = this.riskFor(c);
    if (risk && c.arr - nowSec() > 30) { this.hedged = true; L.push('That is, unless ' + trainName(risk) + ' is running ' + (risk.late ? 'late' : 'early') + '. I will confirm as we get nearer.'); }
    else if (this.hedged) L.push(c.ok ? 'It is close, so I will confirm as we get nearer.' : 'It might clear before you get there, so I will confirm as we get nearer.');
    if (this.host.driverChooses && !this.driverPick) {
      if (n === 1) this.driverPick = c.id; // nothing to choose
      else if (!ask) {
        ask = true; this.hedged = false;
        for (let i = L.length - 1; i >= 0; i--) if (/^(If you would rather|It is close|It might clear)/.test(L[i])) L.splice(i, 1);
        if (risk) this.hedged = true; // the late-train caveat stays: it matters for the choice
        L.push('Which one will you take?');
      }
    }
    this.setChoice(c, this.reason); this.setLastState(st, c);
    this.j('decide', (this.host.driverChooses && ask ? 'Recommended ' : '') + c.id + ' Ave · ' + (c.ok ? 'clear' : 'train, ~' + c.b!.wait + ' s') + (first ? ' (plan at start)' : ''));
    this.voiced = { x: c.id, v: c.ok ? 'clear' : 'train', t: nowSec() };
    if (ask) { this.askWhich(L.join(' '), st, c, u); return; }
    // offering an alternative gives the floor to the driver for a few seconds
    this.say(L.join(' '), { call: true, windowAfter: alt ? 8000 : undefined });
  }
  private async askWhich(q: string, st: Status[], c: Status, u: CrossingId, tries = 0): Promise<void> {
    this.asking = true; this.host.changed();
    // a question like "is 58 clear?" is not a choice: answer it and keep waiting
    const ans = await this.ask(q, (a) => YES.test(normalize(a)) || (!!pickId(a) && !/^(ask|why|best|eta|help|repeat)$/.test(parseIntent(a, this.to).kind)));
    this.asking = false; this.host.changed();
    if (!this.active || this.driverPick) return;
    const k = pickId(ans);
    if (k && k !== 'usual' && k !== 'any' && st.some((s) => s.id === k)) return this.driverChose(k, 'You picked ' + k + ' Ave');
    if (k === 'usual' || k === 'any' || (ans && YES.test(normalize(ans)))) {
      this.driverChose(c.id, k === 'any' ? 'Left it to me: ' + c.id + ' Ave' : 'Went with my suggestion: ' + c.id + ' Ave');
      return;
    }
    if (this.host.carWaits) {
      const ids = st.map((s) => s.id), list = ids.slice(0, -1).join(', ') + ' or ' + ids[ids.length - 1];
      if (tries < 2) {
        this.j('think', 'No choice heard; asking again. The car waits for you.');
        return this.askWhich('Which avenue will you take, ' + list + '? I suggest ' + c.id + '.', st, c, u, tries + 1);
      }
      this.j('think', 'No choice heard; waiting for the driver.');
      this.say('Okay, I will wait. Tell me ' + list + ' when you are ready.');
      return;
    }
    // a real drive: the driver chooses by driving, and Clearway follows whichever avenue they take
    this.j('think', 'No choice heard; will follow whichever avenue you drive');
    this.say('I did not catch a choice. I suggest ' + c.id + ', but I will follow whichever avenue you take.');
  }
  /** Record the driver's own choice, with a fresh verdict for it. */
  private driverChose(id: CrossingId, note: string) {
    const all = this.judge(this.etas(this.pos, this.v, true), 5), s = all.find((x) => x.id === id);
    if (!s && this.pos && !this.canReach(id)) {
      this.j('decide', note + ', but it is out of reach now');
      this.say(id + ' Avenue is behind us now.' + (this.choice && this.choice !== id ? ' We will stay on ' + this.choice + '.' : ''));
      return;
    }
    Object.assign(this, { driverPick: id, userPick: true, hedged: false, committed: false, recheckN: 0, recheckAt: null, final: null, divN: 0, dprev: null });
    if (s) { this.setChoice(s, 'You chose ' + id + ', so that is where we are headed.'); this.setLastState(all, s); }
    else this.choice = id;
    this.j('decide', note);
    const L = [id + ' it is.'];
    if (s) { if (s.ok) L.push(this.clearLine(s)); else { L.push('Heads up, a train should be there when you arrive.'); L.push(waitLine(s.b!.wait)); } }
    this.voiced = s ? { x: id, v: s.ok ? 'clear' : 'train', t: nowSec() } : null;
    this.say(L.join(' '), { call: true });
  }
  private canReach(id: CrossingId) {
    if (this.host.canTake) return this.host.canTake(id);
    if (!this.pos || !this.to) return true;
    const R = routes(this.pos, this.heading, this.to); return R.reachable(id);
  }

  override(id: CrossingId) {
    const all = this.judge(this.etas(this.pos, this.v, true), 5), s = all.find((x) => x.id === id);
    if (!this.driverPick && s && this.canReach(id)) { this.driverChose(id, 'You picked ' + id + ' Ave'); return; }
    if (id === this.choice) { if (s) this.say(id + ' is already the plan. ' + (s.ok ? this.clearLine(s) : 'Heads up, a train should be there when you arrive.')); return; }
    if (!s || !this.canReach(id)) {
      this.say((this.to === 'home' && !this.allowedIds(this.pos).includes(id) ? id + ' Avenue is not on your way home.' : id + ' Avenue is behind us now.') + (this.choice ? ' We will stay on ' + this.choice + '.' : ''));
      return;
    }
    const old = this.choice;
    Object.assign(this, { userPick: true, hedged: false, committed: false, recheckN: 0, recheckAt: null, final: null, divN: 0, dprev: null });
    this.setChoice(s, 'You asked for ' + id + ', so that is where we are headed.'); this.setLastState(all, s);
    this.j('decide', 'You chose ' + id + ' Ave instead of ' + old + ' Ave');
    const L = ['Okay, ' + id + ' it is.']; if (s.ok) L.push(this.clearLine(s)); else { L.push('Heads up, a train should be there when you arrive.'); L.push(waitLine(s.b!.wait)); }
    this.voiced = { x: id, v: s.ok ? 'clear' : 'train' };
    this.say(L.join(' '), { call: true });
  }

  /* ----------------------------------------------------------- the drive */
  onPosition(p: LatLon, speed: number | null, accuracy?: number | null) {
    if (!this.active) return;
    // A rough fix (the phone waking up, tall buildings) can be 50-100 m off. Note it, but don't act on it.
    if (accuracy != null) {
      this.acc = accuracy;
      if (accuracy > ROUGH) { if (!this.roughNoted) { this.roughNoted = true; this.j('world', 'GPS is rough (±' + Math.round(accuracy) + ' m); waiting for a better fix'); } this.host.changed(); return; }
      if (this.roughNoted) { this.roughNoted = false; this.j('world', 'GPS is precise again (±' + Math.round(accuracy) + ' m)'); }
    }
    const t = nowSec(); const prev = this.pos;
    const dt = this.lastFix != null ? Math.min(10, Math.max(0, t - this.lastFix)) : 0; this.lastFix = t;
    let v = speed;
    if (!(v != null && v >= 0)) v = prev && dt > 0 ? metres(p, prev) / dt : null;
    if (prev) { const h = headingOf(prev, p); if (h) this.heading = h; }
    this.pos = p; this.v = v;
    if (!this.planned) { if (this.to) { this.planned = true; this.plan(true); } return; }
    const pl = this.host.places(); const dest = this.to === 'home' ? pl.home : pl.work;
    // Arrived = stopped at the destination, not just near it: your route can pass within 150 m of it first.
    if (dest && (this.crossed || this.pastAll)) {
      const dd = metres(p, dest), slack = Math.min(40, this.acc ?? 15);
      if (dd < 60 + slack && v != null && v < 1.5) this.parkedFor += dt; else this.parkedFor = 0;
      if ((dd < 60 + slack && this.parkedFor >= 8) || dd < 20) { this.arriveDist = Math.round(dd); return this.arrive(); }
    }
    if (!this.onAve && prev) {
      for (const c of CROSSINGS) { const dy = (p.lat - c.lat) * M_LAT, dx = Math.abs(p.lon - c.lon) * M_LON, pdx = Math.abs(prev.lon - c.lon) * M_LON; if (Math.abs(dy) < 70 && dx < 500 && dx < pdx - 3) { this.onAve = c.id; break; } }
      if (this.onAve) {
        this.j('world', 'On ' + this.onAve + ' Ave');
        if (this.onAve !== this.choice) { this.j('decide', 'You took ' + this.onAve + ' Ave instead of ' + this.choice + ' Ave'); this.choice = this.onAve; this.driverPick = this.onAve; this.deviated = true; this.userPick = true; this.committed = false; }
        this.commit('on the avenue');
      }
    }
    const st = this.judge(this.etas(p, v)); const mine = st.find((s) => s.id === this.choice);
    if (!mine) {
      if (st.length && !this.crossed) {
        // the avenue we were going for is out of reach: you drove a different way. Say so, with the new verdict.
        const old = this.choice, c = st.length === 1 ? st[0] : this.choose(st)!;
        this.choice = c.id; this.choiceSince = t; this.userPick = true; if (st.length === 1) this.driverPick = c.id;
        Object.assign(this, { committed: false, recheckN: 0, recheckAt: null, final: null, divN: 0, dprev: null, hedged: false });
        this.j('decide', 'Moved past ' + old + ' Ave; now ' + c.id + ' Ave');
        this.showAdvice(c); this.setLastState(st, c);
        const v: Verdict = c.ok ? 'clear' : 'train'; this.voiced = { x: c.id, v, t };
        const verdict = c.ok ? this.clearLine(c) : 'Heads up, a train should be there when you arrive. ' + waitLine(c.b!.wait);
        this.say((st.length === 1 ? 'I see you are heading for ' + c.id + ' instead. ' : old + ' Avenue is behind us now, so ' + c.id + ' is next. ') + verdict, { call: true, priority: 'urgent' });
        return;
      }
      if (!st.length) this.pastAll = true;
      this.setLastState(st, null); return;
    }
    this.setLastState(st, mine);
    const d = metres(p, mine.c);
    if (this.committed && !this.crossed) {
      const stoppedNow = d < 120 && v != null && v < 1.5;
      if (stoppedNow) { this.stopSec += dt; this.stopRun += dt; }
      else { if (this.stopRun >= 3) this.stopEndAt = t; this.stopRun = 0; }
      // Stopped just short of the tracks with no light or stop sign in between: the gates are probably down.
      // Ask rather than assume (it could be a queue from the next light), and act on the answer.
      if (!this.gateAsked && stoppedNow && this.stopRun >= 4 && d < 45 && (this.allowMax[mine.id] ?? 0) === 0 && this.final !== 'train') this.askGate(mine.id);
      this.minD = Math.min(this.minD, d);
      if (this.minD < 45 && d > this.minD + 30) { this.crossed = true; this.outcome(); }
    }
    if (this.committed && !this.crossed && this.recheckN < 2 && (!this.recheckAt || t - this.recheckAt > 25) && mine.arr - t < 22 && mine.arr - t > 5) this.recheck(mine, t);
    if (this.committed) return;
    const dOf = (id: CrossingId) => metres(p, crossing(id));
    const others = st.filter((s) => s.id !== this.choice);
    if (this.dprev && v != null && v > 3 && others.length) {
      const ok = dOf(this.choice!) < (this.dprev[this.choice!] ?? 1e9) - 1 && others.every((s) => this.dprev![s.id] != null && dOf(s.id) > this.dprev![s.id]! + 1);
      this.divN = ok ? this.divN + 1 : 0;
    }
    this.dprev = {}; st.forEach((s) => (this.dprev![s.id] = dOf(s.id)));
    if (this.divN >= 2) return this.commit('turned toward it');
    if (mine.arr - t < 45) return this.commit('less than 45 s away');
    // stick with the plan unless it clearly stops working
    if (!mine.ok) this.badSince = this.badSince || t; else this.badSince = null;
    const alt = st.filter((s) => s.id !== this.choice && s.ok).sort((a, b) => a.arr - b.arr)[0];
    if (!this.userPick && !this.asking && this.badSince && t - this.badSince >= 8 && alt && this.canReach(alt.id) && this.reroutes < 2 && t - this.choiceSince >= 30) {
      this.altSince = this.altSince && this.altId === alt.id ? this.altSince : t; this.altId = alt.id;
      if (t - this.altSince >= 8) {
        const old = this.choice!; this.choice = alt.id; this.choiceSince = t; this.reroutes++; this.badSince = null; this.altSince = null;
        this.j('think', this.why(st)); this.j('decide', 'Switched from ' + old + ' Ave to ' + alt.id + ' Ave');
        this.reason = old + ' will have a train now, so I switched you to ' + alt.id + '.'; this.voiced = { x: alt.id, v: 'clear' };
        this.showAdvice(alt);
        this.say('Change of plan. ' + old + ' Avenue will have a train now, so take ' + alt.id + ' instead.', { call: true, priority: 'urgent' });
      }
    } else if (!alt) this.altSince = null;
    this.showAdvice(mine);
  }

  private recheck(mine: Status, t: number) {
    this.recheckN++; this.recheckAt = t;
    const T_ = this.verdictBoth(mine.id, mine.arr, -12), C_ = this.verdictBoth(mine.id, mine.arr, 5);
    // never confirm "clear" while you are sitting at the tracks: that stop is most likely the gate
    const atTracks = this.stopRun >= 2 && !!this.pos && metres(this.pos, mine.c) < 45;
    const nv: Verdict | null = T_.train ? 'train' : C_.clear && !atTracks ? 'clear' : null;
    this.j('think', 'Rechecked close to the crossing. ' + mine.id + ' Ave ~' + fmt(mine.arr, true) + ': ' + (nv || 'too close to call'));
    const owe = this.hedged || this.final === 'tight', was = this.final;
    const urgent = { call: true, priority: 'urgent' as Priority };
    if (nv) {
      this.final = nv; this.hedged = false; this.voiced = { x: mine.id, v: nv, t }; this.showAdvice(mine);
      if (owe) {
        this.j('decide', 'Settled: ' + nv);
        if (nv === 'clear') this.say('Confirmed. ' + mine.id + ' Avenue, you are clear.', urgent);
        else this.say('As expected, the train will get to ' + mine.id + ' first. ' + waitLine(T_.b?.wait ?? 30), urgent);
      } else if (nv !== was) {
        this.j('decide', 'Call changed to ' + nv);
        if (nv === 'train') this.say('Sorry, the train will beat us at ' + mine.id + ' after all. ' + waitLine(T_.b?.wait ?? 30), urgent);
        else this.say('Good news. ' + mine.id + ' Avenue looks clear now.', urgent);
      }
    } else if (!owe && (was === 'clear' || was === 'train')) {
      // we gave a firm call that no longer holds: say so rather than stay quiet
      this.final = 'tight'; this.voiced = { x: mine.id, v: 'tight', t };
      this.j('decide', 'Call changed to too close to call');
      // say why, when we can see it: a held-up car is the usual reason a firm call stops holding
      const held = this.v != null && this.v < 2;
      this.say(was === 'train' ? mine.id + ' might be clear after all. It is too close to call, so be ready to stop.'
        : held ? 'Traffic is holding us up, so ' + mine.id + ' is now too close to call. Be ready to stop.'
        : 'Heads up, ' + mine.id + ' is now too close to call. Be ready to stop.', urgent);
    } else if (owe && mine.arr - t < 12) {
      this.final = 'tight'; this.hedged = false; this.voiced = { x: mine.id, v: 'tight', t };
      if (C_.risk) this.say('Watch the gates at ' + mine.id + '. I cannot tell whether ' + trainName(C_.risk) + ' has gone by yet. Be ready to stop.', urgent);
      else this.say('Still too close to call at ' + mine.id + '. Be ready to stop.', urgent);
    } else if (owe) { this.recheckN = Math.max(0, this.recheckN - 1); this.recheckAt = t - 20; }
  }

  commit(why: string) {
    if (this.committed) return;
    this.committed = true; this.stopSec = 0; this.minD = 1e9;
    const st = this.judge(this.etas(this.pos, this.v), 5); const mine = st.find((s) => s.id === this.choice) || st[0]; if (!mine) return;
    this.j('think', 'Committed to ' + mine.id + ' Ave (' + why + '). ' + this.why(st.filter((s) => s.id === mine.id)));
    this.final = mine.ok ? 'clear' : 'train';
    this.showAdvice(mine);
    const t = nowSec(), urgent = { call: true, priority: 'urgent' as Priority };
    const vb = this.verdictBoth(mine.id, mine.arr, 5);
    // An ETA a few seconds from a gate edge is a coin flip: ETA error and train lateness are bigger than that.
    const nearEdge = edgeGap(mine.id, mine.arr) < 8 + 0.15 * Math.max(0, mine.arr - t);
    if (((!vb.sure && mine.arr - t > 25) || (nearEdge && mine.arr - t > 12)) && !this.deviated) {
      const already = this.hedged && this.voiced?.x === mine.id;
      this.hedged = true; this.final = 'tight'; this.voiced = { x: mine.id, v: 'tight', t };
      if (already) { this.j('think', 'Still too close to call; already said so.'); return; }
      if (vb.risk) this.say(mine.id + ' should be clear, unless ' + trainName(vb.risk) + ' is running ' + (vb.risk.late ? 'late' : 'early') + '. I will confirm as we get nearer.', { call: true });
      else this.say('It is tight at ' + mine.id + ', so I will confirm as we get nearer.', { call: true });
      return;
    }
    const v: Verdict = mine.ok ? 'clear' : 'train';
    const same = this.voiced?.x === mine.id && this.voiced.v === v;
    if (this.deviated) {
      this.deviated = false; this.voiced = { x: mine.id, v };
      this.say('I see you took ' + mine.id + ' instead. ' + (mine.ok ? this.clearLine(mine) : 'Heads up, a train should be there when you arrive. ' + waitLine(mine.b!.wait)), urgent);
      return;
    }
    if (same && (this.userPick || (t - (this.voiced!.t || 0) < 25 && !this.hedged))) { this.j('think', 'Still ' + v + '; no need to repeat it.'); return; }
    const flipped = this.voiced?.x === mine.id && this.voiced.v !== v;
    this.voiced = { x: mine.id, v, t };
    if (flipped) {
      this.hedged = false;
      if (mine.ok) this.say('Good news. ' + mine.id + ' Avenue looks clear now.', urgent);
      else this.say('Sorry, the train will beat us at ' + mine.id + ' after all. ' + waitLine(mine.b!.wait), urgent);
      return;
    }
    if (same && this.hedged) {
      this.hedged = false;
      if (!mine.ok) this.say('As expected, the train will get to ' + mine.id + ' first. ' + waitLine(mine.b!.wait), urgent);
      else this.say('Confirmed. ' + mine.id + ' Avenue, you are clear.', urgent);
      return;
    }
    this.hedged = false;
    if (mine.ok) this.say(mine.id + ' Avenue, you are clear.', { call: true });
    else if (same) this.say('As expected, the train will get to ' + mine.id + ' first. ' + waitLine(mine.b!.wait), { call: true });
    else this.say('Sorry, the train will beat us at ' + mine.id + ' today. ' + waitLine(mine.b!.wait), urgent);
  }

  private async askGate(id: CrossingId) {
    this.gateAsked = true;
    const yn = (x: string) => /\b(yes|yeah|yep|yup|down|they are|it is|train)\b/i.test(x) ? true : /\b(no|nope|nah|not|traffic|light|queue|car)\b/i.test(x) ? false : null;
    const a = await this.ask('Are the gates down at ' + id + '?', (x) => yn(x) != null);
    const v = yn(a);
    this.gateConfirmed = v;
    if (v === false) { this.j('decide', 'You said the gates are up: just traffic'); this.say('Okay, just traffic then.'); return; }
    if (v === true) this.j('decide', 'You confirmed the gates are down');
    if (this.final === 'clear') { this.apologised = true; this.say('Sorry, that one is on me. The train must be running off schedule. I will allow more time for it from now on.', { call: true }); }
    else if (v === true) this.say('Thanks. Hang tight, it should not be long.');
  }
  private outcome() {
    const stopped = this.stopSec >= 3 && this.gateConfirmed !== false; const firm = this.final === 'clear' || this.final === 'train'; const right = (this.final === 'clear') !== stopped;
    this.j('outcome', this.choice + ' Ave: ' + (stopped ? 'stopped about ' + Math.round(this.stopSec) + ' s' : 'went straight through') + ' · ' + (firm ? 'prediction ' + (right ? 'right' : 'wrong') : 'no firm call (too close to call)'));
    this.journal.summary = this.choice + ' Ave · said ' + this.final + ' · ' + (stopped ? 'stopped ' + Math.round(this.stopSec) + ' s' : 'through') + ' · ' + (firm ? (right ? 'right' : 'wrong') : 'no firm call');
    saveTrip(this.journal);
    if (this.advice) this.advice = { ...this.advice, sub: stopped ? 'stopped' : 'through' };
    if (stopped && !this.host.simulated) {
      const gateUp = this.stopEndAt ?? nowSec() - 4;
      this.j('world', 'Moving again at ' + fmt(gateUp, true));
      const off = inferOffset(this.choice!, gateUp);
      if (off != null) this.j('think', 'That train ran about ' + Math.abs(off) + ' s ' + (off >= 0 ? 'late' : 'early') + ' against the timetable. Learning from it.');
      relearn();
      if (firm && !right && !this.apologised) this.say('Sorry, I got ' + this.choice + ' wrong. ' + (off != null && off < 0 ? 'That train must have been running early.' : 'That train must have been running late.') + ' I will allow more time for it from now on.', { call: true });
    } else if (firm && !right && !this.host.simulated) this.say('We made it through after all. That train must have been off schedule.');
    this.host.changed();
  }
  arrive() {
    if (!this.active || this.arrived) return;
    this.arrived = true; this.j('world', 'Arrived (' + (this.arriveDist ?? '?') + ' m from ' + (this.to === 'home' ? 'home' : 'work') + (this.acc != null ? ', GPS ±' + Math.round(this.acc) + ' m' : '') + ')');
    this.say(this.to === 'home' ? 'You are home. Enjoy your evening.' : 'You have arrived at work. Have a good day.').then(() => this.end(true));
  }

  /* ----------------------------------------------------------- what you say to it */
  command(text: string) {
    if (!this.active) return;
    this.j('heard', '"' + text + '"');
    const i = parseIntent(text, this.to);
    this.host.log('intent', 'Understood as: ' + describeIntent(i));
    switch (i.kind) {
      case 'end': this.say('Trip ended.').then(() => this.end(true)); return;
      case 'dest': this.setDest(i.to, 'changed'); return;
      case 'why': this.say(this.reason || 'I have not picked a crossing yet.'); return;
      case 'switch': if (!this.to) { this.say('First, where are we going? Home or work?'); return; } this.override(i.id); return;
      case 'quiet': this.say('Okay, going quiet.'); this.muted = true; return;
      case 'unmute': this.muted = false; this.say('Okay, I will speak the calls again.'); return;
      case 'repeat': this.say(this.lastCall || 'No call yet.'); return;
      case 'help': this.say('You can ask: which avenue, is 58 clear, why, repeat, or quiet.'); return;
      case 'ask': return void this.say(this.lineFor(i.id));
      case 'best': {
        const S = this.stateNow(); const b = S.best;
        this.say(!b ? 'All crossings are behind you.' : b.ok ? 'Best is ' + b.id + ' Avenue. It should be clear.' : 'All crossings are busy. ' + b.id + ' Avenue has the shortest wait. ' + waitLine(b.b!.wait));
        return;
      }
      case 'eta': { const b = this.stateNow().best; this.say(b ? this.lineFor(b.id) : 'No crossings ahead.'); return; }
      default:
        if (this.host.driverChooses && !this.driverPick && this.choice && YES.test(normalize(text))) { this.driverChose(this.choice, 'Went with my suggestion: ' + this.choice + ' Ave'); return; }
        this.say('Sorry, I did not catch that. Try: which avenue, is 58 clear, why, or repeat.');
    }
  }
  private stateNow() {
    if (this.lastState && nowSec() - this.lastState.t < 15) return this.lastState;
    const st = this.judge(this.etas(this.pos, this.v)); const b = st.find((s) => s.id === this.choice) || this.choose(st);
    return { st, best: b, t: nowSec() };
  }
  private lineFor(id: CrossingId): string {
    const S = this.stateNow(); const s = S.st.find((x) => x.id === id);
    if (!s) return this.to === 'home' && id === '50' ? '50 Avenue is not on your way home.' : id + ' Avenue is behind you.';
    const secs = Math.max(0, Math.round(s.arr - S.t));
    const r = this.riskFor(s);
    if (s.ok && r) return s.id + ' Avenue should be clear, unless ' + trainName(r) + ' is running ' + (r.late ? 'late' : 'early') + '. ' + etaP(secs);
    return s.ok ? s.id + ' Avenue looks clear. ' + etaP(secs) : s.id + ' Avenue has a train due when you get there. ' + etaP(secs) + ' ' + waitLine(s.b!.wait);
  }
}
