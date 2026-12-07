import type { CrossingId } from './core';
import { afterCorrection, normalize } from '../voice/text';

/* Understanding what the driver said. Every parser looks at the LAST thing said after a self-correction,
   and skips negated mentions, so "58, no, 61" and "not 58" both do the right thing. */

const lastMatch = (text: string, re: RegExp): string | null => {
  let out: string | null = null;
  for (const m of text.matchAll(re)) {
    const before = text.slice(0, m.index).trimEnd();
    if (/\b(not|don't|do not|avoid|skip|never)( want| take| use)?$/.test(before)) continue;
    out = m[1] ?? m[0];
  }
  return out;
};

export type Pick = CrossingId | 'usual' | 'any';
export function pickId(q: string): Pick | null {
  const t = afterCorrection(q);
  const n = lastMatch(t, /\b(50|58|61)\b|\bfifty\b/g);
  if (n) return (n === 'fifty' ? '50' : n) as CrossingId;
  if (/\b(usual|normal|regular|same as always)\b/.test(t)) return 'usual';
  if (/\b(you (pick|choose|decide)|either|any( of them)?|doesn'?t matter|whatever|don'?t care|surprise me)\b/.test(t)) return 'any';
  return null;
}

export type Dest = 'home' | 'work';
export function parseDest(q: string): Dest | null {
  const t = afterCorrection(q);
  const m = lastMatch(t, /\b(home|house|work|office)\b/g);
  if (!m) return null;
  return m === 'home' || m === 'house' ? 'home' : 'work';
}

export type Intent =
  | { kind: 'end' }
  | { kind: 'dest'; to: Dest }
  | { kind: 'why' }
  | { kind: 'switch'; id: CrossingId }
  | { kind: 'quiet' }
  | { kind: 'unmute' }
  | { kind: 'repeat' }
  | { kind: 'help' }
  | { kind: 'ask'; id: CrossingId }
  | { kind: 'best' }
  | { kind: 'eta' }
  | { kind: 'unknown' };

/** One place for intent parsing, used by both the trip engine and the end-of-turn detector. */
export function parseIntent(raw: string, currentDest: Dest | null): Intent {
  const q = normalize(raw);
  const c = afterCorrection(q);
  if (/\b(end|stop|cancel|finish)\b.*\btrip\b|\bwe('re| are) (here|done)\b/.test(q)) return { kind: 'end' };
  const d = parseDest(q);
  if (d && d !== currentDest && /\b(home|house|work|office)\b/.test(c)) return { kind: 'dest', to: d };
  if (/\bwhy\b/.test(c)) return { kind: 'why' };
  if (/\b(unmute|talk again|speak again|resume)\b/.test(c)) return { kind: 'unmute' };
  if (/\b(quiet|mute|silence|stop talking|shut up)\b/.test(c)) return { kind: 'quiet' };
  if (/\b(repeat|again|say that|what did you say)\b/.test(c)) return { kind: 'repeat' };
  if (/\b(help|what can (i|you))\b/.test(c)) return { kind: 'help' };
  const k = pickId(q);
  const asks = /^\s*(and |what about |how about )?(is|are|will|what|how|when|should)\b|\b(clear|status|look like|looking)\s*$/.test(c);
  if (k && k !== 'usual' && k !== 'any') {
    const wants = /\b(take|taking|took|go|going|use|using|do|doing|try|prefer|rather|instead|switch|let'?s|want|pick|choose)\b/.test(c);
    if (!asks && (wants || c.split(' ').length <= 3) && !/^(and |what about |how about )/.test(c)) return { kind: 'switch', id: k };
    return { kind: 'ask', id: k };
  }
  if (/\b(which|best|where|what should|turn|cross|clear|option)\b/.test(c)) return { kind: 'best' };
  if (/\b(how long|when|time|eta|arrive|far)\b/.test(c)) return { kind: 'eta' };
  return { kind: 'unknown' };
}

/** Is this a finished command? Lets the agent end your turn quickly after one. */
export const isCompleteCommand = (t: string) => parseIntent(t, null).kind !== 'unknown';

export function describeIntent(i: Intent): string {
  switch (i.kind) {
    case 'switch': return 'switch to ' + i.id + ' Ave';
    case 'ask': return 'a question about ' + i.id + ' Ave';
    case 'dest': return 'destination ' + i.to;
    case 'end': return 'end the trip';
    case 'quiet': return 'go quiet';
    case 'unknown': return 'something I do not understand';
    default: return i.kind;
  }
}
