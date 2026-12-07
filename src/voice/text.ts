/* Text helpers shared by the turn-taking layer and intent parsing. */

const NUM: [RegExp, string][] = [
  [/\bfifty[\s-]?eighth?\b/g, '58'],
  [/\bsixty[\s-]?(one|first)\b/g, '61'],
  [/\bfiftieth\b/g, '50'],
  [/\b(\d+)(st|nd|rd|th)\b/g, '$1'],
];

/** Lowercase, drop punctuation, turn spoken avenue numbers into digits. */
export function normalize(text: string): string {
  let t = (text || '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' -]+/g, ' ');
  for (const [re, to] of NUM) t = t.replace(re, to);
  return t.replace(/\s+/g, ' ').trim();
}
export const tokens = (text: string) => normalize(text).split(' ').filter(Boolean);

/** The wake word, with the spellings recognisers commonly produce for it. */
export const WAKE = /\b(?:hey\s+|ok(?:ay)?\s+)?(?:clear\s?way|clear\s?weigh|clare\s?way|clearwater|clear\s?wave)\b/i;
export function splitWake(text: string): { wake: boolean; rest: string } {
  const m = text.match(WAKE);
  if (!m) return { wake: false, rest: text };
  const rest = text.slice((m.index ?? 0) + m[0].length).replace(/^[\s,.!?]+/, '');
  return { wake: true, rest };
}

/** Words people trail off on: if a turn ends with one of these, they are probably not done. */
const HEDGE_END = /\b(um+|uh+|uhm|er+|erm|hmm+|mm+|and|or|but|so|the|a|an|to|at|on|is|are|it's|like|maybe|actually|wait|well|i|i'm|i mean|i think|let me|let's|go|take|use|try|is it|what|which|how|should|can you|could you|no)$/;
/** "fifty …" or "sixty …" could still become 58 or 61. */
const NUMBER_PREFIX_END = /\b(fifty|sixty)$/;
const FILLER_ONLY = /^(um+|uh+|uhm|er+|erm|hmm+|mm+|oh|ah|so|well|okay|ok)$/;

export type Completeness = 'hedge' | 'number-prefix' | 'filler' | 'plain';
export function trailing(text: string): Completeness {
  const raw = (text || '').toLowerCase().replace(/[^a-z0-9' -]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return 'filler';
  if (FILLER_ONLY.test(raw)) return 'filler';
  if (NUMBER_PREFIX_END.test(raw)) return 'number-prefix';
  if (HEDGE_END.test(raw)) return 'hedge';
  return 'plain';
}

/** Text after a self-correction cue: "home, no wait, work" -> "work". */
export function afterCorrection(text: string): string {
  const parts = normalize(text).split(/\b(?:no wait|no no|no|actually|sorry|i mean|make that|rather|scratch that|instead)\b/);
  for (let i = parts.length - 1; i >= 0; i--) { const p = parts[i].trim(); if (p) return p; }
  return normalize(text);
}
