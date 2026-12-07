import { tokens } from './text';

/**
 * Tells the driver's words apart from Clearway hearing itself through the speakers.
 *
 * A recognised segment can only be echo if it STARTED while Clearway was talking (or within a short tail
 * after, to cover recogniser lag). For those segments we strip the longest leading run of words that
 * also appears, in order, in what Clearway said. Whatever is left is the driver; nothing left means echo.
 * This replaces the old hard-coded list of phrases, and keeps real answers that overlap the question
 * ("home or work" + "work" -> "work").
 */
export class EchoFilter {
  private recent: { words: string[]; start: number; end: number | null }[] = [];
  /**
   * @param tailMs   how long after Clearway stops a new segment can still be its echo (recogniser lag)
   * @param msPerWord rough speaking pace, so a word Clearway has not reached yet is never counted as echo
   */
  constructor(private tailMs = 900, private keepMs = 6000, private msPerWord = 300) {}

  spoke(text: string, at: number) {
    this.recent.push({ words: tokens(text), start: at, end: null });
    this.prune(at);
  }
  /** Words of an utterance Clearway had (probably) already said by time `at`. */
  private saidBy(r: { words: string[]; start: number; end: number | null }, at: number) {
    if (r.end != null && at >= r.end) return r.words;
    const n = Math.ceil((at - r.start) / this.msPerWord) + 2;
    return r.words.slice(0, Math.max(0, n));
  }
  ended(at: number) {
    for (const r of this.recent) if (r.end == null) r.end = at;
  }
  /** Is Clearway talking, or did it just stop (within the echo tail)? */
  live(at: number) {
    return this.recent.some((r) => r.start <= at && (r.end == null || at - r.end <= this.tailMs));
  }
  /**
   * @param heard   recognised text of one segment
   * @param startedAt when this segment first appeared
   * @param now       when this version of the text arrived (bounds which words Clearway had said yet)
   * @returns the driver's part of the text ('' if it was all echo)
   */
  clean(heard: string, startedAt: number, now = startedAt): string {
    const h = tokens(heard);
    if (!h.length || !this.live(startedAt)) return h.join(' ');
    const said = this.recent.filter((r) => r.start <= startedAt + 50 && (r.end == null || startedAt - r.end <= this.tailMs)).flatMap((r) => this.saidBy(r, now));
    if (!said.length) return h.join(' ');
    // longest prefix of `h` that is a contiguous run somewhere in `said` (tolerating one recogniser slip)
    let best = 0;
    for (let s = 0; s < said.length; s++) {
      let i = 0, j = s, slips = 0;
      while (i < h.length && j < said.length) {
        if (h[i] === said[j]) { i++; j++; continue; }
        // one misheard word inside a longer echo, only if the echo carries on right after it
        if (slips < 1 && i > 1 && h[i + 1] != null && h[i + 1] === said[j + 1]) { slips++; i++; j++; continue; }
        break;
      }
      best = Math.max(best, i);
      if (best === h.length) break;
    }
    // After Clearway has stopped, echo comes back as a run of its words, not one stray word.
    // A lone word that starts after the end ("…home or work?" / "work") is the driver answering.
    const speakingAtStart = this.recent.some((r) => r.start <= startedAt && (r.end == null || startedAt <= r.end));
    if (!speakingAtStart && best < 2) return h.join(' ');
    return h.slice(best).join(' ');
  }
  private prune(at: number) {
    this.recent = this.recent.filter((r) => r.end == null || at - r.end < this.keepMs);
  }
}
