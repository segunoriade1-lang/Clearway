import type { Recognizer, RecognizerHandlers, Speaker, SpeechHandle, Vad } from './ports';

/* Typing mode: the same turn-taking agent, with a text box for ears and a transcript for a mouth.
   Useful for testing the conversation without a mic. Typing counts as "talking" (via the VAD port),
   so Clearway holds the floor for you while you type, exactly as it would while you speak. */

export class TextRecognizer implements Recognizer {
  readonly available = true;
  open = false;
  private h: RecognizerHandlers | null = null;
  private n = 0;
  private buffer: string[] = [];
  start(h: RecognizerHandlers) {
    this.h = h; this.open = true; h.onOpen?.(true);
    const b = this.buffer; this.buffer = []; b.forEach((t) => this.submit(t));
  }
  stop() { this.open = false; this.h?.onOpen?.(false); this.h = null; }
  /** Send a typed message. If the "mic" is closed (half-duplex while Clearway talks), it waits. */
  submit(text: string) {
    const t = text.trim(); if (!t) return;
    if (!this.h) { this.buffer.push(t); return; }
    this.h.onSegment({ id: 'typed:' + this.n++, text: t, alts: [t], isFinal: true });
  }
}

export class TypingVad implements Vad {
  level = 0;
  private cb: ((s: boolean) => void) | null = null;
  private on = false;
  private t: ReturnType<typeof setTimeout> | undefined;
  async start(cb: (s: boolean) => void) { this.cb = cb; return true; }
  stop() { clearTimeout(this.t); this.cb = null; this.on = false; this.level = 0; }
  /** Call on every keystroke: you are "talking" until you pause typing for 1.5 s. */
  typing() {
    this.level = 0.25;
    if (!this.on) { this.on = true; this.cb?.(true); }
    clearTimeout(this.t);
    this.t = setTimeout(() => this.idle(), 1500);
  }
  idle() { clearTimeout(this.t); this.level = 0; if (this.on) { this.on = false; this.cb?.(false); } }
}

/** "Speaks" silently, taking about as long as reading the line would, so turn-taking timing still applies. */
export class TextSpeaker implements Speaker {
  private stopCur: (() => void) | null = null;
  constructor(private msPerWord = 220) {}
  speak(text: string): SpeechHandle {
    let settle!: (v: 'ended' | 'stopped') => void;
    const done = new Promise<'ended' | 'stopped'>((r) => (settle = r));
    const t = setTimeout(() => settle('ended'), Math.max(700, text.split(/\s+/).length * this.msPerWord));
    const stop = () => { clearTimeout(t); settle('stopped'); };
    this.stopCur = stop;
    return { done, stop };
  }
  cancel() { this.stopCur?.(); }
}
