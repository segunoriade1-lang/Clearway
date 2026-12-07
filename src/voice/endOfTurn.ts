import { trailing } from './text';

/**
 * Decides when the driver has finished their turn.
 *
 * Browser recognisers end a "result" whenever they like, which is why the old flow either cut people off
 * mid-thought ("um… fifty-eight" became "um") or waited a fixed 8 s. Here the turn ends after a silence
 * whose length depends on what has been said so far:
 *   - a complete answer to the question (or a complete command): short silence, so replies feel snappy
 *   - a trailing "um", "and", "take…", "is it…": long silence, they are still thinking
 *   - "fifty…" / "sixty…": wait to hear whether it becomes 58 or 61
 *   - anything else: a normal pause
 * Silence is measured from the last sign of speech: a changed transcript OR the mic level (VAD).
 * While the VAD says someone is talking, the turn never ends (up to a hard cap).
 */
export interface EotConfig {
  completeMs: number;
  plainMs: number;
  hedgeMs: number;
  numberPrefixMs: number;
  /** speech heard (VAD) but no words yet from the recogniser */
  noWordsMs: number;
  maxTurnMs: number;
}
export const DEFAULT_EOT: EotConfig = { completeMs: 550, plainMs: 1100, hedgeMs: 2200, numberPrefixMs: 1300, noWordsMs: 1800, maxTurnMs: 12000 };

export class EndOfTurn {
  private startedAt = 0;
  private lastActivity = 0;
  private text = '';
  private complete = false;
  private vadSpeaking = false;
  reason = '';
  constructor(private cfg: EotConfig = DEFAULT_EOT) {}

  begin(now: number) { this.startedAt = now; this.lastActivity = now; this.text = ''; this.complete = false; this.vadSpeaking = false; this.reason = ''; }
  /** New or changed transcript for this turn. */
  update(text: string, complete: boolean, now: number) {
    if (text !== this.text) this.lastActivity = now;
    this.text = text; this.complete = complete;
  }
  vad(speaking: boolean, now: number) { this.vadSpeaking = speaking; this.lastActivity = now; }

  /** Silence needed, given what has been said. */
  threshold(): { ms: number; why: string } {
    const c = this.cfg;
    if (!this.text.trim()) return { ms: c.noWordsMs, why: 'heard speech, waiting for words' };
    const tail = trailing(this.text);
    if (tail === 'number-prefix') return { ms: c.numberPrefixMs, why: 'could still become 58 or 61' };
    if (tail === 'hedge' || tail === 'filler') return { ms: c.hedgeMs, why: 'trailing "' + this.text.trim().split(/\s+/).pop() + '", still thinking' };
    if (this.complete) return { ms: c.completeMs, why: 'complete answer' };
    return { ms: c.plainMs, why: 'normal pause' };
  }
  /** Milliseconds until the turn should end (0 = now). */
  due(now: number): number {
    const hard = this.startedAt + this.cfg.maxTurnMs - now;
    if (hard <= 0) { this.reason = 'turn too long'; return 0; }
    if (this.vadSpeaking) return Math.min(hard, 250); // re-check soon; still talking
    const th = this.threshold();
    const left = th.ms - (now - this.lastActivity);
    this.reason = th.why;
    return Math.max(0, Math.min(left, hard));
  }
  get transcript() { return this.text; }
}
