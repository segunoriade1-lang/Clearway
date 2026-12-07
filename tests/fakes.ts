import type { Recognizer, RecognizerHandlers, Speaker, SpeechHandle, Timers, Vad } from '../src/voice/ports';

export const fakeTimers: Timers = { now: () => Date.now(), set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as any) };

/** Speaks at ~300 ms a word, on fake timers. */
export class FakeSpeaker implements Speaker {
  said: string[] = [];
  stopped: string[] = [];
  speaking: string | null = null;
  private h: { stop(): void } | null = null;
  constructor(public msPerWord = 300) {}
  speak(text: string): SpeechHandle {
    this.said.push(text);
    this.speaking = text;
    let done!: (v: 'ended' | 'stopped') => void;
    const p = new Promise<'ended' | 'stopped'>((r) => (done = r));
    const t = setTimeout(() => { this.speaking = null; done('ended'); }, text.split(/\s+/).length * this.msPerWord);
    const h = { done: p, stop: () => { clearTimeout(t); if (this.speaking === text) { this.stopped.push(text); this.speaking = null; } done('stopped'); } };
    this.h = h;
    return h;
  }
  cancel() { this.h?.stop(); }
}

export class FakeRecognizer implements Recognizer {
  available = true;
  open = false;
  private h: RecognizerHandlers | null = null;
  private n = 0;
  starts = 0;
  start(h: RecognizerHandlers) { this.h = h; this.open = true; this.starts++; }
  stop() { this.open = false; this.h = null; }
  /** Emit a segment (only reaches the agent if the mic is open, like a real recogniser). */
  emit(text: string, isFinal: boolean, id?: string) {
    const sid = id ?? 's' + this.n;
    if (this.h) this.h.onSegment({ id: sid, text, alts: [text], isFinal });
    return sid;
  }
  /** A new utterance id. */
  next() { return 's' + ++this.n; }
}

export class FakeVad implements Vad {
  level = 0;
  private cb: ((s: boolean) => void) | null = null;
  async start(cb: (s: boolean) => void) { this.cb = cb; return true; }
  stop() { this.cb = null; }
  set(speaking: boolean) { this.cb?.(speaking); }
}
