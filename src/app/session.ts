import { relearn } from '../engine/learn';
import { isCompleteCommand } from '../engine/intents';
import { Trip, type TripHost } from '../engine/trip';
import { createPulse, placesStore, prefsStore } from '../store/store';
import { VoiceAgent, type LogKind } from '../voice/agent';
import { BrowserSpeaker, EnergyVad, WebSpeechRecognizer } from '../voice/browser';
import type { Recognizer, RecognizerHandlers, Speaker, Vad } from '../voice/ports';
import { TextRecognizer, TextSpeaker, TypingVad } from '../voice/textIO';
import { unlockAudio, voicePack } from '../voice/voicePack';

/* Wires the voice agent, the trip engine and the UI together. One agent for the app's lifetime. */

export interface LogEntry { ts: string; kind: LogKind | string; text: string }
export const speechLog = {
  entries: [] as LogEntry[],
  pulse: createPulse(),
  add(kind: string, text: string) {
    const d = new Date();
    const ts = d.toLocaleTimeString('en-CA', { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0');
    this.entries.push({ ts, kind, text });
    if (this.entries.length > 300) this.entries.shift();
    if (session.trip?.active) (session.trip.journal.speech ??= []).push(ts + ' ' + kind + ' ' + text);
    this.pulse.bump();
  },
  clear() { this.entries = []; this.pulse.bump(); },
  text() { return this.entries.map((x) => x.ts + '  ' + String(x.kind).toUpperCase() + '  ' + x.text).join('\n'); },
};

/* The agent's ears, mouth and mic level switch between the real thing and typing mode. */
const voiceIO = { speaker: new BrowserSpeaker({ voiceURI: () => prefsStore.get().voice, usePack: () => prefsStore.get().packOn }), rec: new WebSpeechRecognizer(), vad: new EnergyVad() };
export const textIO = { speaker: new TextSpeaker(), rec: new TextRecognizer(), vad: new TypingVad() };
const typing = () => prefsStore.get().textMode;
const speaker: Speaker = {
  speak: (t) => (typing() && !prefsStore.get().textSpeak ? textIO.speaker : voiceIO.speaker).speak(t),
  cancel: () => { voiceIO.speaker.cancel(); textIO.speaker.cancel(); },
};
const rec = new (class implements Recognizer {
  private cur: Recognizer | null = null;
  get available() { return typing() || voiceIO.rec.available; }
  get open() { return this.cur?.open ?? false; }
  start(h: RecognizerHandlers) { this.cur = typing() ? textIO.rec : voiceIO.rec; this.cur.start(h); }
  stop() { this.cur?.stop(); this.cur = null; }
})();
const vad = new (class implements Vad {
  private cur: Vad | null = null;
  get level() { return this.cur?.level ?? 0; }
  start(cb: (s: boolean) => void) { this.cur = typing() ? textIO.vad : voiceIO.vad; return this.cur.start(cb); }
  stop() { this.cur?.stop(); this.cur = null; }
})();

const p = prefsStore.get();
// In typing mode the mic-level port is the typing indicator, so it is always on.
const vadOn = (q: typeof p) => q.vad || q.textMode;
export const agent = new VoiceAgent(speaker, rec, vad, { wake: p.wake, bargeIn: p.bargeIn, useVad: vadOn(p), alwaysAddressed: p.textMode, isComplete: isCompleteCommand });
agent.onLog = (k, t) => { speechLog.add(k, t); if (k === 'said') chat.add('clearway', t); if (k === 'turn' && t.startsWith('You talked over me')) chat.cutOff(); };
agent.onUserTurn = (t) => chat.add('you', t);
prefsStore.subscribe(() => { const q = prefsStore.get(); agent.configure({ wake: q.wake, bargeIn: q.bargeIn, useVad: vadOn(q), alwaysAddressed: q.textMode }); });

/** The conversation as a transcript (shown in typing mode). */
export interface ChatLine { who: 'you' | 'clearway'; text: string; cut?: boolean }
export const chat = {
  lines: [] as ChatLine[],
  pulse: createPulse(),
  add(who: ChatLine['who'], text: string) { this.lines = [...this.lines, { who, text }].slice(-40); this.pulse.bump(); },
  cutOff() { const l = [...this.lines]; for (let i = l.length - 1; i >= 0; i--) if (l[i].who === 'clearway') { l[i] = { ...l[i], cut: true }; break; } this.lines = l; this.pulse.bump(); },
  clear() { this.lines = []; this.pulse.bump(); },
};
void voicePack.load();

export const session = {
  trip: null as Trip | null,
  pulse: createPulse(),
  /** Start a trip. `extra` lets the simulator plug in its own places, reachability and destination hooks. */
  async startTrip(opts: Parameters<Trip['start']>[0] = {}, extra: Partial<TripHost> = {}) {
    unlockAudio();
    this.trip?.active && this.trip.end(true);
    const host: TripHost = {
      agent,
      places: () => placesStore.get(),
      prefs: () => prefsStore.get(),
      simulated: false,
      // a real drive: Clearway recommends and asks, but you choose by driving, so nothing waits on an answer
      driverChooses: true,
      changed: () => this.pulse.bump(),
      log: (k, t) => speechLog.add(k, t),
      ...extra,
    };
    chat.clear();
    const t = new Trip(host);
    this.trip = t;
    agent.onCommand = (text) => t.command(text);
    const ok = await t.start(opts);
    this.pulse.bump();
    return ok;
  },
  endTrip() { this.trip?.active && this.trip.end(true); this.pulse.bump(); },
  /** Tap to talk. */
  talk() { unlockAudio(); agent.interrupt(); },
};

// learn how late the real trains run from the trips already saved on this phone
relearn();
