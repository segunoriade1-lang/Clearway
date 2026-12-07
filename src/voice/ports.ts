/* The hardware edges of the voice agent. Browser implementations live next door; tests use fakes. */

export interface SpeechHandle {
  /** Resolves when the audio ends, or when stop() is called. */
  done: Promise<'ended' | 'stopped'>;
  stop(): void;
}
export interface Speaker {
  speak(text: string): SpeechHandle;
  /** Stop everything immediately. */
  cancel(): void;
}

export interface RecSegment {
  /** Stable id for one recogniser result; its text may grow until isFinal. */
  id: string;
  text: string;
  alts: string[];
  isFinal: boolean;
  confidence?: number;
}
export interface RecognizerHandlers {
  onSegment(s: RecSegment): void;
  onError(code: string): void;
  onOpen?(open: boolean): void;
}
export interface Recognizer {
  readonly available: boolean;
  /** Keep listening (restarting as needed) until stop(). */
  start(h: RecognizerHandlers): void;
  stop(): void;
  readonly open: boolean;
}

export interface Vad {
  /** Resolves false if the mic level cannot be read (no permission, unsupported). */
  start(onChange: (speaking: boolean) => void): Promise<boolean>;
  stop(): void;
  /** 0..1, for the waveform */
  readonly level: number;
}

export interface Timers {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(h: unknown): void;
}
export const realTimers: Timers = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};
