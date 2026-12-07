import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceAgent, type AgentOptions } from '../src/voice/agent';
import { FakeRecognizer, FakeSpeaker, FakeVad, fakeTimers } from './fakes';

const dest = (t: string) => /\b(home|work)\b/.test(t);
const avenue = (t: string) => /\b(50|58|61)\b/.test(t);
const isCommand = (t: string) => /\b(why|repeat|quiet|50|58|61|home|work)\b/.test(t) && !/\b(and|or|is)$/.test(t.trim());

function setup(o: Partial<AgentOptions> = {}) {
  const sp = new FakeSpeaker();
  const rec = new FakeRecognizer();
  const vad = new FakeVad();
  const a = new VoiceAgent(sp, rec, vad, { wake: true, bargeIn: true, useVad: true, isComplete: isCommand, ...o }, fakeTimers);
  const log: string[] = [];
  const cmds: string[] = [];
  a.onLog = (k, t) => { log.push(k + ': ' + t); if ((globalThis as any).process?.env.DBG) console.log(Date.now(), a.floor, k + ': ' + t); };
  a.onCommand = (t) => cmds.push(t);
  a.start();
  return { a, sp, rec, vad, log, cmds };
}
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => { vi.useRealTimers(); });

describe('answering a question', () => {
  it('waits for the question to finish, then takes a short answer quickly', async () => {
    const { a, rec } = setup();
    let ans: string | null | undefined;
    const t0 = Date.now();
    a.ask('Where are we going? Home or work?', { accepts: dest }).then((v) => (ans = v));
    expect(a.floor).toBe('speaking');
    await tick(2100); // 7 words
    expect(a.floor).toBe('listening');
    await tick(700);
    const id = rec.next();
    rec.emit('work', false, id);
    await tick(150);
    rec.emit('work', true, id);
    await tick(560);
    expect(ans).toBe('work');
    expect(Date.now() - t0).toBeLessThan(2100 + 700 + 150 + 700);
  });

  it('does not cut you off after "um"', async () => {
    const { a, rec } = setup();
    let ans: string | null | undefined;
    a.ask('Home or work?', { accepts: dest }).then((v) => (ans = v));
    await tick(900 + 500);
    const id = rec.next();
    rec.emit('um', true, id);
    await tick(1600); // a pause that would have ended the old fixed turn
    expect(ans).toBeUndefined();
    expect(a.floor).toBe('userTurn');
    rec.emit('work', true, rec.next());
    await tick(600);
    expect(ans).toBe('um work');
  });

  it('waits to hear whether "fifty" becomes 58', async () => {
    const { a, rec } = setup();
    let ans: string | null | undefined;
    a.ask('Which one would you like today?', { accepts: avenue }).then((v) => (ans = v));
    await tick(1800 + 400);
    const id = rec.next();
    rec.emit('fifty', false, id);
    await tick(900);
    expect(ans).toBeUndefined();
    rec.emit('fifty eight', true, id);
    await tick(600);
    expect(ans).toBe('58');
  });

  it('lets you correct yourself inside the same turn', async () => {
    const { a, rec } = setup();
    let ans: string | null | undefined;
    a.ask('Home or work?', { accepts: dest }).then((v) => (ans = v));
    await tick(900 + 300);
    const id = rec.next();
    rec.emit('home', false, id);
    await tick(300);
    rec.emit('home no', false, id);
    await tick(1000); // "no" at the end: still thinking
    expect(ans).toBeUndefined();
    rec.emit('home no work', true, id);
    await tick(600);
    expect(ans).toBe('home no work');
  });

  it('gives up after a silent timeout counted from the END of the question', async () => {
    const { a } = setup();
    let ans: string | null | undefined = undefined;
    a.ask('Where are we going? Home or work?', { accepts: dest, timeoutMs: 7000 }).then((v) => (ans = v));
    await tick(2100 + 6900);
    expect(ans).toBeUndefined();
    await tick(200);
    expect(ans).toBeNull();
    expect(a.floor).toBe('idle');
  });

  it('keeps the turn open while the mic level says you are still talking', async () => {
    const { a, rec, vad } = setup();
    let ans: string | null | undefined;
    a.ask('Home or work?', { accepts: dest }).then((v) => (ans = v));
    await tick(900 + 200);
    vad.set(true);
    rec.emit('work', false, rec.next());
    await tick(3000);
    expect(ans).toBeUndefined();
    vad.set(false);
    await tick(600);
    expect(ans).toBe('work');
  });
});

describe('echo of its own voice', () => {
  it('ignores the question coming back through the speakers', async () => {
    const { a, rec, sp } = setup();
    let ans: string | null | undefined;
    a.ask('Where are we going? Home or work?', { accepts: dest }).then((v) => (ans = v));
    await tick(1300);
    rec.emit('where are we going', false, rec.next());
    expect(sp.stopped).toHaveLength(0); // no false barge-in
    await tick(800);
    expect(a.floor).toBe('listening');
    await tick(2000);
    expect(ans).toBeUndefined();
  });

  it('keeps your answer when the recogniser glues it onto the echo', async () => {
    const { a, rec } = setup();
    let ans: string | null | undefined;
    a.ask('Where are we going? Home or work?', { accepts: dest }).then((v) => (ans = v));
    await tick(1900);
    const id = rec.next();
    rec.emit('home or work', false, id);
    await tick(700);
    rec.emit('home or work work', true, id);
    await tick(600);
    expect(ans).toBe('work');
  });
});

describe('barge-in', () => {
  it('stops talking when you answer over the question', async () => {
    const { a, rec, sp } = setup();
    let ans: string | null | undefined;
    a.ask('All three avenues should be clear when you get there. Which one would you like today? Your usual is 61.', { accepts: avenue }).then((v) => (ans = v));
    await tick(1000);
    rec.emit('fifty eight', true, rec.next());
    expect(sp.stopped).toHaveLength(1);
    expect(a.floor).toBe('userTurn');
    await tick(600);
    expect(ans).toBe('58');
  });

  it('does not let chatter interrupt an urgent safety call, but the wake word does', async () => {
    const { a, rec, sp } = setup();
    a.say('Sorry, the train will beat us at 58 after all. Expect about a minute.', { priority: 'urgent' });
    await tick(600);
    rec.emit('yeah okay sure', true, rec.next());
    expect(sp.stopped).toHaveLength(0);
    rec.emit('clearway why', true, rec.next());
    expect(sp.stopped).toHaveLength(1);
  });

  it('half-duplex mode closes the mic while speaking', async () => {
    const { a, rec } = setup({ bargeIn: false });
    a.say('Heading to work. Your usual, 61, should be clear when you get there.');
    expect(rec.open).toBe(false);
    await tick(4000);
    expect(rec.open).toBe(true);
  });
});

describe('not talking over the driver', () => {
  it('holds normal speech until your turn ends', async () => {
    const { a, rec, sp } = setup();
    a.openWindow(7000);
    const id = rec.next();
    rec.emit('is', false, id);
    await tick(300);
    a.say('Good news. 58 Avenue looks clear now.');
    expect(sp.speaking).toBeNull();
    rec.emit('is 58 clear', true, id);
    await tick(1200);
    expect(sp.said).toContain('Good news. 58 Avenue looks clear now.');
  });

  it('an urgent call waits a grace period, then cuts in', async () => {
    const { a, rec, sp } = setup();
    a.openWindow(7000);
    const id = rec.next();
    rec.emit('so I was thinking', false, id);
    a.say('Sorry, the train will beat us at 61 after all.', { priority: 'urgent' });
    await tick(1000);
    rec.emit('so I was thinking about the', false, id);
    expect(sp.speaking).toBeNull();
    await tick(600);
    expect(sp.speaking).toBe('Sorry, the train will beat us at 61 after all.');
  });

  it('an urgent call cuts off normal chatter and re-asks an interrupted question afterwards', async () => {
    const { a, sp } = setup();
    a.ask('Which one would you like today?', { accepts: avenue });
    await tick(600);
    a.say('Change of plan. 58 Avenue will have a train now, so take 61 instead.', { priority: 'urgent' });
    expect(sp.stopped).toEqual(['Which one would you like today?']);
    expect(sp.speaking).toMatch(/^Change of plan/);
    await tick(4500);
    expect(sp.said.at(-1)).toBe('Which one would you like today?');
  });
});

describe('wake word and follow-ups', () => {
  it('runs a command said with the wake word', async () => {
    const { rec, cmds } = setup();
    rec.emit('clearway is 58 clear', true, rec.next());
    await tick(600);
    expect(cmds).toEqual(['is 58 clear']);
  });

  it('ignores speech without the wake word', async () => {
    const { a, rec, cmds } = setup();
    rec.emit('we should take fifty eight', true, rec.next());
    await tick(3000);
    expect(cmds).toEqual([]);
    expect(a.floor).toBe('idle');
  });

  it('answers "Clearway" alone with "Yes?" and then listens without the wake word', async () => {
    const { a, rec, sp, cmds } = setup();
    rec.emit('clearway', true, rec.next());
    await tick(1200);
    expect(sp.said).toEqual(['Yes?']);
    await tick(400);
    expect(a.floor).toBe('listening');
    rec.emit('why', true, rec.next());
    await tick(600);
    expect(cmds).toEqual(['why']);
  });

  it('opens a short follow-up window after answering you', async () => {
    const { a, rec, cmds } = setup();
    a.onCommand = (t) => { cmds.push(t); a.say('58 Avenue looks clear.'); };
    rec.emit('clearway is 58 clear', true, rec.next());
    await tick(600 + 1300);
    expect(a.floor).toBe('listening');
    rec.emit('what about 61', true, rec.next());
    await tick(600);
    expect(cmds).toEqual(['is 58 clear', 'what about 61']);
    await tick(1300 + 5200);
    expect(a.floor).toBe('idle');
  });
});

describe('questions while Clearway waits for an answer', () => {
  it('answers "is 58 clear?" and keeps waiting for the choice', async () => {
    const { a, rec, sp, cmds } = setup();
    a.onCommand = (t) => { cmds.push(t); a.say('58 Avenue looks clear.'); };
    let ans: string | null | undefined;
    const choice = (t: string) => avenue(t) && !/^is\b/.test(t);
    a.ask('Which one would you like today?', { accepts: choice }).then((v) => (ans = v));
    await tick(1800 + 300);
    rec.emit('is 58 clear', true, rec.next());
    await tick(600);
    expect(cmds).toEqual(['is 58 clear']);
    expect(ans).toBeUndefined();
    expect(sp.speaking).toBe('58 Avenue looks clear.'); // a reply may speak while the question is open
    await tick(1300);
    expect(a.floor).toBe('listening');
    rec.emit('61', true, rec.next());
    await tick(600);
    expect(ans).toBe('61');
  });
});

describe('typing mode (always addressed)', () => {
  it('treats anything typed while idle as a command, no wake word needed', async () => {
    const { a, rec, cmds } = setup({ alwaysAddressed: true });
    expect(a.floor).toBe('idle');
    rec.emit('is 58 clear', true, rec.next());
    await tick(1500);
    expect(cmds).toEqual(['is 58 clear']);
  });

  it('ignores the same words while idle when not always addressed', async () => {
    const { rec, cmds } = setup();
    rec.emit('is 58 clear', true, rec.next());
    await tick(1500);
    expect(cmds).toEqual([]);
  });

  it('holds what you said during an urgent call and handles it afterwards', async () => {
    const { a, rec, cmds } = setup({ alwaysAddressed: true });
    a.say('Sorry, the train will beat us at 58 after all.', { priority: 'urgent' });
    await tick(500);
    expect(a.floor).toBe('speaking');
    rec.emit('why', true, rec.next());
    await tick(200);
    expect(a.floor).toBe('speaking'); // safety call is not cut off by chatter
    expect(cmds).toEqual([]);
    await tick(4000);
    expect(cmds).toEqual(['why']);
  });
});
