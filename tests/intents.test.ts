import { describe, expect, it } from 'vitest';
import { parseDest, parseIntent, pickId } from '../src/engine/intents';
import { normalize } from '../src/voice/text';

describe('intents', () => {
  it('reads spoken avenue numbers', () => {
    expect(pickId('fifty-eight')).toBe('58');
    expect(pickId('sixty first please')).toBe('61');
    expect(pickId('the 58th')).toBe('58');
    expect(pickId('fifty')).toBe('50');
    expect(pickId('you pick')).toBe('any');
    expect(pickId('my usual')).toBe('usual');
  });
  it('takes the correction, not the first thing said', () => {
    expect(parseDest('home no wait work')).toBe('work');
    expect(parseDest('um work')).toBe('work');
    expect(pickId('58 no actually 61')).toBe('61');
    expect(pickId('not 58')).toBeNull();
    expect(pickId("I don't want 58 let's do 61")).toBe('61');
  });
  it('tells a switch from a question', () => {
    expect(parseIntent('take 58', 'work')).toEqual({ kind: 'switch', id: '58' });
    expect(parseIntent('58', 'work')).toEqual({ kind: 'switch', id: '58' });
    expect(parseIntent('is 58 clear', 'work')).toEqual({ kind: 'ask', id: '58' });
    expect(parseIntent('what about 61', 'work')).toEqual({ kind: 'ask', id: '61' });
    expect(parseIntent('end the trip', 'work')).toEqual({ kind: 'end' });
    expect(parseIntent('actually going home', 'work')).toEqual({ kind: 'dest', to: 'home' });
    expect(parseIntent('why', 'work').kind).toBe('why');
    expect(parseIntent('tell me a joke', 'work').kind).toBe('unknown');
  });
  it('normalises recogniser spellings', () => {
    expect(normalize('Fifty-Eight Avenue?')).toBe('58 avenue');
  });
});
