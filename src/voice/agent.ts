import { EchoFilter } from './echo';
import { DEFAULT_EOT, EndOfTurn, type EotConfig } from './endOfTurn';
import type { Recognizer, RecSegment, Speaker, SpeechHandle, Timers, Vad } from './ports';
import { realTimers } from './ports';
import { normalize, splitWake } from './text';

/**
 * Who has the floor.
 *   off        no trip; mic closed
 *   idle       nobody's turn; mic open only for the wake word
 *   speaking   Clearway is talking (the driver may barge in)
 *   listening  the driver's turn: Clearway asked something or opened the floor, no speech yet
 *   userTurn   the driver is talking; the end-of-turn detector decides when they are done
 */
export type Floor = 'off' | 'idle' | 'speaking' | 'listening' | 'userTurn';
export type Priority = 'normal' | 'urgent';
export type LogKind = 'mic' | 'partial' | 'final' | 'action' | 'ask' | 'intent' | 'error' | 'turn' | 'said';

export interface AgentOptions {
  wake: boolean;
  bargeIn: boolean;
  useVad: boolean;
  eot?: Partial<EotConfig>;
  /** Is this a whole command (outside a question)? Used to end turns quickly. */
  isComplete?: (text: string) => boolean;
  /** After Clearway answers you, how long you can follow up without the wake word. */
  followUpMs?: number;
  /** How long an urgent call waits for you to finish talking before it talks over you. */
  urgentGraceMs?: number;
  /** Everything heard is meant for Clearway (typed input): no wake word needed. */
  alwaysAddressed?: boolean;
}

interface Ask { question: string; accepts: (t: string) => boolean; timeoutMs: number; resolve: (t: string | null) => void; settled: boolean }
interface Utterance { text: string; priority: Priority; reply?: boolean; key?: string; ask?: Ask; windowAfter?: number; resolve: () => void; queuedAt: number }
interface Seg { raw: string; text: string; final: boolean }

export interface AgentSnapshot { floor: Floor; heard: string; asking: boolean; windowOpen: boolean; micOpen: boolean; level: number; micBlocked: boolean }

export class VoiceAgent {
  floor: Floor = 'off';
  heard = '';
  micBlocked = false;
  onCommand: (text: string) => void = () => {};
  /** The driver's finished turn, as Clearway understood it. */
  onUserTurn: (text: string) => void = () => {};
  onLog: (kind: LogKind, text: string) => void = () => {};

  private opts: Required<Omit<AgentOptions, 'eot'>> & { eot: EotConfig };
  private queue: Utterance[] = [];
  private current: { u: Utterance; h: SpeechHandle } | null = null;
  private pending: Ask | null = null;
  private windowUntil = 0;
  private followUpPending = false;
  private turnSegs = new Map<string, Seg>();
  private turnStartedAt = 0;
  private turnViaWake = false;
  private consumed = new Map<string, string>();
  private segStart = new Map<string, number>();
  private ignored = new Set<string>();
  private pendingWhileSpeaking = new Map<string, Seg>();
  /** What you said during Clearway's speech that did not interrupt it: handled once it finishes. */
  private heldWhileSpeaking: RecSegment[] = [];
  private echo = new EchoFilter();
  private eot: EndOfTurn;
  private tEot: unknown = null;
  private tNoSpeech: unknown = null;
  private tUrgent: unknown = null;
  private recOn = false;
  private vadOn = false;
  private vadSpeaking = false;
  private subs = new Set<() => void>();
  private snap: AgentSnapshot;

  constructor(private speaker: Speaker, private rec: Recognizer, private vad: Vad | null, opts: AgentOptions, private timers: Timers = realTimers) {
    this.opts = {
      wake: opts.wake, bargeIn: opts.bargeIn, useVad: opts.useVad,
      isComplete: opts.isComplete ?? (() => false),
      followUpMs: opts.followUpMs ?? 5000,
      urgentGraceMs: opts.urgentGraceMs ?? 1500,
      alwaysAddressed: opts.alwaysAddressed ?? false,
      eot: { ...DEFAULT_EOT, ...(opts.eot || {}) },
    };
    this.eot = new EndOfTurn(this.opts.eot);
    this.snap = this.makeSnap();
  }

  /* ------------------------------------------------------------------ public API */

  configure(o: Partial<Pick<AgentOptions, 'wake' | 'bargeIn' | 'useVad' | 'alwaysAddressed'>>) {
    const switched = o.alwaysAddressed != null && o.alwaysAddressed !== this.opts.alwaysAddressed;
    Object.assign(this.opts, o);
    if (switched) {
      // input changed (typing <-> mic): reopen it on the new source
      this.micBlocked = false;
      if (this.recOn) { this.recOn = false; this.rec.stop(); }
      if (this.vad && this.floor !== 'off') {
        if (this.vadOn) { this.vad.stop(); this.vadOn = false; }
        if (this.opts.useVad) this.vad.start((sp) => this.onVad(sp)).then((ok) => { this.vadOn = ok; });
      }
    }
    this.syncMic();
    this.emit();
  }
  get canListen() { return this.rec.available && !this.micBlocked; }

  start() {
    if (this.floor !== 'off') return;
    this.setFloor('idle');
    if (this.opts.useVad && this.vad) {
      this.vad.start((sp) => this.onVad(sp)).then((ok) => { this.vadOn = ok; if (!ok) this.log('mic', 'Mic level not available; using the recogniser alone to find the end of your turn'); });
    }
  }

  stop() {
    this.clearTimers();
    for (const u of this.queue) { u.ask && this.settle(u.ask, null); u.resolve(); }
    this.queue = [];
    if (this.current) { const c = this.current; this.current = null; c.h.stop(); c.u.resolve(); }
    this.speaker.cancel();
    if (this.pending) this.settle(this.pending, null);
    this.pending = null; this.windowUntil = 0; this.turnSegs.clear(); this.heard = ''; this.heldWhileSpeaking = [];
    if (this.vadOn && this.vad) this.vad.stop();
    this.vadOn = false;
    this.setFloor('off');
  }

  /**
   * Say something. Normal speech waits its turn: it never starts while you are talking or while Clearway
   * is waiting for your answer. Urgent speech (a crossing call that changed) cuts in front, and talks over
   * you only after a short grace period. A `key` replaces an older queued utterance about the same thing.
   */
  say(text: string, o: { priority?: Priority; key?: string; windowAfter?: number } = {}): Promise<void> {
    if (this.floor === 'off') return Promise.resolve();
    return new Promise((resolve) => this.enqueue({ text, priority: o.priority ?? 'normal', key: o.key, windowAfter: o.windowAfter, reply: this.replying, resolve, queuedAt: this.timers.now() }));
  }

  /** Ask a question and wait for the answer. Resolves null if nobody answers. */
  ask(question: string, o: { accepts: (t: string) => boolean; timeoutMs?: number }): Promise<string | null> {
    if (this.floor === 'off') return Promise.resolve(null);
    if (this.pending) this.settle(this.pending, null);
    for (const u of this.queue) if (u.ask && !u.ask.settled) this.settle(u.ask, null);
    return new Promise((resolveAns) => {
      const a: Ask = { question, accepts: o.accepts, // typing takes longer than speaking: read the question, then type
        timeoutMs: (o.timeoutMs ?? 7000) * (this.opts.alwaysAddressed ? 2 : 1), resolve: resolveAns, settled: false };
      this.log('ask', '"' + question.split(/(?<=[.?!])\s+/).pop() + '"');
      this.enqueue({ text: question, priority: 'normal', ask: a, resolve: () => {}, queuedAt: this.timers.now() });
    });
  }

  /** Give the floor to the driver for a while: no wake word needed. */
  openWindow(ms: number) {
    if (this.floor === 'off') return;
    this.windowUntil = Math.max(this.windowUntil, this.timers.now() + ms);
    if (this.floor === 'idle') { this.setFloor('listening'); this.armNoSpeech(ms); }
  }

  /** The driver tapped Talk: stop talking and listen. */
  interrupt() {
    if (this.floor === 'off') return;
    this.log('action', 'You tapped Talk, so I stopped and am listening');
    if (this.current) { const c = this.current; this.current = null; c.h.stop(); this.echo.ended(this.timers.now()); c.u.resolve(); }
    this.windowUntil = this.timers.now() + 7000;
    if (this.floor !== 'userTurn') { this.setFloor('listening'); this.armNoSpeech(7000); }
  }

  subscribe(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f); }; }
  snapshot = () => this.snap;
  get level() { return this.vad?.level ?? 0; }

  /* ------------------------------------------------------------------ speaking */

  private enqueue(u: Utterance) {
    if (u.key) this.queue = this.queue.filter((q) => { if (q.key === u.key) { q.resolve(); return false; } return true; });
    if (u.priority === 'urgent') {
      const i = this.queue.findIndex((q) => q.priority !== 'urgent');
      this.queue.splice(i < 0 ? this.queue.length : i, 0, u);
      // an urgent call cuts off chatter, but not another urgent call
      if (this.current && this.current.u.priority !== 'urgent') {
        const c = this.current;
        this.log('action', 'Cut myself off for a more urgent call');
        if (c.u.ask && !c.u.ask.settled) this.queue.splice(this.queue.indexOf(u) + 1, 0, c.u); // ask again afterwards
        this.current = null; c.h.stop(); this.echo.ended(this.timers.now());
        if (!c.u.ask) c.u.resolve();
        this.setFloor(this.restingFloor());
      }
    } else this.queue.push(u);
    this.pump();
  }

  private pump() {
    if (this.floor === 'off' || this.current || !this.queue.length) return;
    const next = this.queue[0];
    // Turn-taking: do not talk over the driver.
    if (this.floor === 'userTurn') {
      if (next.priority === 'urgent') this.armUrgent(next);
      return;
    }
    // Waiting for an answer: only urgent calls may speak.
    if (this.floor === 'listening' && this.pending && !this.pending.settled && next.priority !== 'urgent' && !next.reply) return;
    this.queue.shift();
    this.speak(next);
  }

  private armUrgent(u: Utterance) {
    if (this.tUrgent) return;
    const wait = Math.max(0, u.queuedAt + this.opts.urgentGraceMs - this.timers.now());
    this.tUrgent = this.timers.set(() => {
      this.tUrgent = null;
      if (this.floor === 'userTurn' && this.queue[0]?.priority === 'urgent') {
        this.log('turn', 'You were still talking, but this call cannot wait');
        this.finishTurn('cut short for an urgent call');
      }
    }, wait);
  }

  private speak(u: Utterance) {
    const at = this.timers.now();
    if (u.ask) this.pending = u.ask;
    this.echo.spoke(u.text, at);
    const h = this.speaker.speak(u.text);
    this.current = { u, h };
    this.log('said', u.text);
    this.setFloor('speaking');
    h.done.then(() => {
      if (this.current?.h !== h) return; // already handled (barge-in, urgent, stop)
      this.current = null;
      const held = this.heldWhileSpeaking; this.heldWhileSpeaking = [];
      this.echo.ended(this.timers.now());
      u.resolve();
      if (u.ask && !u.ask.settled) {
        this.log('ask', 'Finished asking; your turn');
        this.setFloor('listening');
        this.armNoSpeech(u.ask.timeoutMs);
      } else if (u.windowAfter) {
        this.windowUntil = this.timers.now() + u.windowAfter;
        this.setFloor('listening'); this.armNoSpeech(u.windowAfter);
      } else if (!this.queue.length && this.followUpPending) {
        this.followUpPending = false;
        this.windowUntil = this.timers.now() + this.opts.followUpMs;
        this.setFloor('listening'); this.armNoSpeech(this.opts.followUpMs);
      } else {
        const f = this.restingFloor();
        this.setFloor(f);
        if (f === 'listening') this.armNoSpeech(this.pending && !this.pending.settled ? this.pending.timeoutMs : this.windowUntil - this.timers.now());
      }
      if (held.length) { this.log('action', 'Now handling what you said while I was talking'); held.forEach((sg) => this.onSegment(sg)); }
      this.pump();
    });
  }

  private restingFloor(): Floor {
    if (this.pending && !this.pending.settled && !this.queue.some((q) => q.ask === this.pending)) return 'listening';
    if (this.windowUntil > this.timers.now()) return 'listening';
    return 'idle';
  }

  /* ------------------------------------------------------------------ listening */

  private onSegment(seg: RecSegment) {
    if (this.floor === 'off') return;
    const now = this.timers.now();
    if (!this.segStart.has(seg.id)) this.segStart.set(seg.id, now);
    let startedAt = this.segStart.get(seg.id)!;
    // part of this segment was already used for an earlier turn: only the new words count
    let raw = seg.text;
    const used = this.consumed.get(seg.id);
    if (used != null) {
      const n = normalize(raw);
      if (!n.startsWith(used)) return;
      raw = n.slice(used.length).trim();
      if (!raw) return;
      startedAt = Math.max(startedAt, now - 300);
    }
    const text = this.echo.clean(raw, startedAt, now);
    if (!text) {
      if (!this.ignored.has(seg.id)) { this.ignored.add(seg.id); this.log('action', 'Ignored "' + raw + '": that is my own voice'); }
      return;
    }
    this.log(seg.isFinal ? 'final' : 'partial', '"' + text + '"' + (seg.confidence ? ' (' + Math.round(seg.confidence * 100) + '%)' : ''));
    const s: Seg = { raw: normalize(seg.text), text, final: seg.isFinal };

    switch (this.floor) {
      case 'speaking': {
        this.pendingWhileSpeaking.set(seg.id, s);
        if (this.shouldBargeIn(text)) this.bargeIn(now);
        else if (seg.isFinal) this.heldWhileSpeaking.push(seg);
        return;
      }
      case 'idle': {
        if (splitWake(text).wake) { this.log('action', 'Wake word heard'); this.beginTurn(startedAt, true); break; }
        if (this.opts.alwaysAddressed) { this.beginTurn(startedAt, false); break; }
        if (seg.isFinal) this.log('action', 'Ignored: no "Clearway" wake word');
        return;
      }
      case 'listening':
        this.beginTurn(startedAt, false);
        break;
      case 'userTurn':
        break;
    }
    this.turnSegs.set(seg.id, s);
    this.updateTurn(now);
  }

  private shouldBargeIn(text: string): boolean {
    if (!this.opts.bargeIn || !this.current) return false;
    const urgent = this.current.u.priority === 'urgent';
    const { wake, rest } = splitWake(text);
    if (wake) return true;
    if (urgent) return false; // safety calls finish unless you say "Clearway"
    if (this.pending && !this.pending.settled && this.pending.accepts(text)) return true;
    const words = normalize(rest).split(' ').filter(Boolean);
    return words.length >= 2 || (words.length === 1 && this.opts.isComplete(rest));
  }

  private bargeIn(now: number) {
    const c = this.current!;
    this.log('turn', 'You talked over me, so I stopped');
    this.current = null; c.h.stop(); this.echo.ended(now);
    if (!c.u.ask) c.u.resolve();
    const heard = [...this.pendingWhileSpeaking];
    this.pendingWhileSpeaking.clear(); this.heldWhileSpeaking = [];
    this.beginTurn(Math.min(...heard.map(([k]) => this.segStart.get(k) ?? now)), false);
    for (const [id, s] of heard) this.turnSegs.set(id, s);
    this.updateTurn(now);
  }

  private beginTurn(at: number, viaWake: boolean) {
    this.clear('tNoSpeech');
    this.turnSegs.clear();
    this.turnStartedAt = at;
    this.turnViaWake = viaWake;
    this.eot.begin(this.timers.now());
    if (this.vadSpeaking) this.eot.vad(true, this.timers.now());
    this.setFloor('userTurn');
  }

  private turnText() { return [...this.turnSegs.values()].map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim(); }

  private complete(text: string) {
    const { rest } = splitWake(text);
    if (!rest.trim()) return false;
    if (this.pending && !this.pending.settled) return this.pending.accepts(rest) || this.opts.isComplete(rest);
    return this.opts.isComplete(rest);
  }

  private updateTurn(now: number) {
    const t = this.turnText();
    this.heard = t;
    this.eot.update(t, this.complete(t), now);
    this.emit();
    this.scheduleEot();
  }

  private onVad(speaking: boolean) {
    const now = this.timers.now();
    this.vadSpeaking = speaking;
    this.emit();
    if (this.floor === 'userTurn') { this.eot.vad(speaking, now); this.scheduleEot(); }
    else if (this.floor === 'listening' && speaking) this.armNoSpeech(Math.max(this.opts.eot.noWordsMs + 800, 2500));
  }

  private scheduleEot() {
    this.clear('tEot');
    if (this.floor !== 'userTurn') return;
    const d = this.eot.due(this.timers.now());
    if (d <= 0) return this.finishTurn(this.eot.reason);
    this.tEot = this.timers.set(() => { this.tEot = null; this.scheduleEot(); }, d);
  }

  private finishTurn(reason: string) {
    this.clear('tEot'); this.clear('tUrgent');
    const text = this.turnText();
    for (const [id, s] of this.turnSegs) this.consumed.set(id, s.raw);
    this.turnSegs.clear(); this.heard = '';
    const took = Math.round(this.timers.now() - this.turnStartedAt);
    this.log('turn', 'Your turn ended (' + reason + ', ' + (took / 1000).toFixed(1) + ' s): "' + text + '"');
    if (text) this.onUserTurn(text);
    const { wake, rest } = splitWake(text);
    const ask = this.pending && !this.pending.settled ? this.pending : null;

    if (ask) {
      const ans = (wake ? rest : text).trim();
      if (ans && !ask.accepts(ans) && (wake || this.opts.isComplete(ans))) {
        // "is 58 clear?" while I wait for "which one?": answer it, then keep waiting
        this.log('action', 'That was a question or command, not an answer. Still waiting for your answer');
        this.setFloor('listening'); this.armNoSpeech(ask.timeoutMs);
        this.command(ans);
      } else {
        if (!ans) { this.setFloor('listening'); this.armNoSpeech(ask.timeoutMs); }
        else {
          this.log('action', 'Taken as your answer');
          this.pending = null;
          // a short window after answering lets you correct yourself ("no, work") without the wake word
          this.windowUntil = this.timers.now() + this.opts.followUpMs;
          this.setFloor('idle');
          this.settle(ask, ans);
        }
      }
    } else if (this.turnViaWake && !rest.trim().replace(/^(hey|ok|okay)$/i, '')) {
      this.setFloor('idle');
      this.say('Yes?', { windowAfter: 7000 });
    } else {
      const cmd = (wake ? rest : text).trim();
      this.windowUntil = 0;
      this.setFloor('idle');
      if (cmd) { this.followUpPending = true; this.command(cmd); }
    }
    if (this.floor === 'idle' && this.windowUntil > this.timers.now() && !this.current && !this.queue.length) {
      this.setFloor('listening'); this.armNoSpeech(this.windowUntil - this.timers.now());
    }
    this.pump();
    if (this.floor === 'idle' && this.followUpPending && !this.current && !this.queue.length) {
      // the command produced no speech (e.g. went quiet): nothing to follow up on
      this.followUpPending = false;
    }
  }

  private noSpeechSince = 0;
  /** Run a command; whatever Clearway says in reply may speak even while a question is open. */
  private replying = false;
  private command(text: string) {
    this.replying = true;
    try { this.onCommand(text); } finally { this.replying = false; }
    this.pump();
  }

  private armNoSpeech(ms: number, extending = false) {
    this.clear('tNoSpeech');
    if (!extending) this.noSpeechSince = this.timers.now();
    this.tNoSpeech = this.timers.set(() => {
      this.tNoSpeech = null;
      if (this.floor !== 'listening') return;
      if (this.vadSpeaking && this.timers.now() - this.noSpeechSince < 15000) return this.armNoSpeech(1000, true); // someone is talking; give the recogniser time
      const a = this.pending && !this.pending.settled ? this.pending : null;
      this.windowUntil = 0;
      if (a) { this.log('ask', 'No answer'); this.pending = null; this.setFloor('idle'); this.settle(a, null); }
      else { this.log('mic', this.opts.alwaysAddressed ? 'Floor closed; anything you send now is a new request' : 'Floor closed; say "Clearway" to talk'); this.setFloor('idle'); }
      this.pump();
    }, ms);
  }

  private settle(a: Ask, v: string | null) { if (a.settled) return; a.settled = true; a.resolve(v); }

  /* ------------------------------------------------------------------ plumbing */

  private setFloor(f: Floor) {
    if (this.floor !== f) {
      this.floor = f;
      if (f !== 'userTurn') this.heard = '';
      if (f !== 'speaking') this.pendingWhileSpeaking.clear();
    }
    this.syncMic();
    this.emit();
  }

  private wantMic() {
    if (this.floor === 'off' || !this.canListen) return false;
    if (this.floor === 'speaking') return this.opts.bargeIn;
    if (this.floor === 'idle') return this.opts.wake || this.opts.alwaysAddressed || this.windowUntil > this.timers.now();
    return true;
  }
  private syncMic() {
    const want = this.wantMic();
    if (want && !this.recOn) {
      this.recOn = true;
      this.rec.start({
        onSegment: (s) => this.onSegment(s),
        onError: (e) => this.onRecError(e),
        onOpen: (o) => { this.log('mic', o ? 'Mic open' : 'Mic closed'); this.emit(); },
      });
    } else if (!want && this.recOn) {
      this.recOn = false;
      this.rec.stop();
    }
  }
  private onRecError(code: string) {
    if (code === 'no-speech' || code === 'aborted') return;
    this.log('error', code);
    if (code === 'not-allowed' || code === 'service-not-allowed') { this.micBlocked = true; this.recOn = false; this.emit(); }
    if (code === 'audio-capture' && this.vadOn && this.vad) { this.vad.stop(); this.vadOn = false; this.log('mic', 'Turned off mic-level detection: it was fighting the recogniser for the mic'); }
  }

  private clear(k: 'tEot' | 'tNoSpeech' | 'tUrgent') { if (this[k]) { this.timers.clear(this[k]); this[k] = null; } }
  private clearTimers() { this.clear('tEot'); this.clear('tNoSpeech'); this.clear('tUrgent'); }
  private log(kind: LogKind, text: string) { this.onLog(kind, text); }
  private makeSnap(): AgentSnapshot {
    return { floor: this.floor, heard: this.heard, asking: !!(this.pending && !this.pending.settled), windowOpen: this.windowUntil > this.timers.now(), micOpen: this.recOn && this.rec.open, level: this.level, micBlocked: this.micBlocked };
  }
  private emit() { this.snap = this.makeSnap(); this.subs.forEach((f) => f()); }
}
