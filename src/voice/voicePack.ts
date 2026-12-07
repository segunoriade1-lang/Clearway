/* The optional natural-voice pack: pre-rendered ElevenLabs clips for every sentence Clearway can say,
   kept in IndexedDB. Same database and keys as the original app, so existing packs keep working. */

const IDS = ['50', '58', '61'];
const W = ['It should only take a few seconds.', 'Expect about thirty seconds.', 'Expect about a minute.', 'Expect a little over a minute.'];
const TAILS = ['only a few seconds', 'about thirty seconds', 'about a minute', 'a little over a minute'];

export const PHRASES: string[] = (() => {
  const f: string[] = [
    'Where are we going? Home or work?', 'Sorry, I did not catch that. Home or work?', 'First, where are we going? Home or work?',
    'Where are we going?', 'Home or work?', 'I will assume home.', 'Say Clearway, then work, to change it.', 'I will assume work.', 'Say Clearway, then home, to change it.',
    'Heading home.', 'Heading to work.', 'Change of plan.', 'Good news.', 'Confirmed.', 'Be ready to stop.', 'Yes?', 'Trip ended.', 'Okay, going quiet.', 'Okay, I will speak the calls again.',
    'Set your home and work in Places first.', 'You are home.', 'Enjoy your evening.', 'You have arrived at work.', 'Have a good day.', 'I have not picked a crossing yet.',
    'No call yet.', 'All crossings are behind you.', 'No crossings ahead.', 'Sorry, I did not catch that.', 'Try: which avenue, is 58 clear, why, or repeat.',
    'You can ask: which avenue, is 58 clear, why, repeat, or quiet.', 'Hi, this is your Clearway voice.', 'All crossings are busy.',
    'It is close, so I will confirm as we get nearer.', 'It might clear before you get there, so I will confirm as we get nearer.',
    'All three avenues should be clear when you get there.', 'Which one would you like today?', 'It should be clear when you get there.',
    'Heads up, a train should be there when you arrive.', 'All three will have a train when you get there.', 'It should be clear.', 'Voice questions are not available in this browser.',
    'You get there in about thirty seconds.', 'You get there in about a minute.', 'You get there in about two minutes.', 'You get there in about three minutes.', 'You get there in about five minutes.', 'You get there in more than five minutes.',
    ...W,
  ];
  for (const x of IDS) {
    f.push(
      'It is tight at ' + x + ', so I will confirm as we get nearer.', 'Only ' + x + ' Avenue is left on the way.', 'Your usual is ' + x + '.',
      'Your usual, ' + x + ', should be clear when you get there.', 'Your usual, ' + x + ', will have a train when you get there.', 'As expected, the train will get to ' + x + ' first.',
      ...TAILS.flatMap((t) => [x + ' will be the shorter wait, ' + t + '.', x + ' will be the shortest wait, ' + t + '.']),
      'Of all three, only ' + x + ' Avenue should be clear by the time you reach it.', 'Take ' + x + ' today.', x + ' should be clear, so take ' + x + ' today.',
      x + ' is the quicker one, so take ' + x + '.', 'If you would rather take ' + x + ', just say so.', x + ' it is.', 'Your usual, ' + x + ', it is.',
      'I did not catch a choice, so we will take your usual, ' + x + '.', 'I did not catch a choice, so we will take ' + x + '.', 'Okay, ' + x + ' it is.', x + ' is already the plan.',
      x + ' Avenue is not on your way home.', x + ' Avenue is behind us now.', 'We will stay on ' + x + '.', 'I see you took ' + x + ' instead.', x + ' Avenue, you are clear.',
      'Sorry, the train will beat us at ' + x + ' today.', 'Sorry, the train will beat us at ' + x + ' after all.', x + ' Avenue looks clear now.', 'Still too close to call at ' + x + '.',
      x + ' is the only one left on the way.', 'All of them should be clear, so I went with ' + x + '.', x + ' is your usual, and it should be clear.',
      'Every option has a train, and ' + x + ' has the shortest wait.', 'You asked for ' + x + ', so that is where we are headed.', x + ' is the only one that should be clear.',
      x + ' Avenue looks clear.', x + ' Avenue has a train due when you get there.', 'Best is ' + x + ' Avenue.', x + ' Avenue has the shortest wait.', x + ' Avenue is behind you.',
    );
    for (const y of IDS) if (y !== x) f.push(
      'Both ' + x + ' and ' + y + ' should be clear when you get there.', x + ' and ' + y + ' should both be clear.', 'Your two crossings, ' + x + ' and ' + y + ', will both have trains.',
      'Both ' + x + ' and ' + y + ' will have trains when you get there.', x + ' Avenue will have a train now, so take ' + y + ' instead.',
      'Your usual, ' + x + ', will have a train, and ' + y + ' should be clear.', x + ' and ' + y + ' were both clear, and ' + x + ' is quicker.', x + ' will have a train now, so I switched you to ' + y + '.',
    );
  }
  return [...new Set(f)];
})();

export const splitSentences = (t: string) => t.split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean);

/* ---------- audio context (must be unlocked by a tap on iOS) ---------- */
let ac: AudioContext | null = null;
export function audio(): AudioContext | null {
  try {
    if (!ac) ac = new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ac.state === 'suspended') void ac.resume();
    return ac;
  } catch { return null; }
}
export function unlockAudio() {
  const c = audio(); if (!c) return;
  try { const b = c.createBuffer(1, 1, 22050); const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0); } catch { /* ignore */ }
}

/* ---------- storage ---------- */
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => { const r = indexedDB.open('clearway-voice', 1); r.onupgradeneeded = () => r.result.createObjectStore('clips'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function put(k: string, v: ArrayBuffer) {
  const d = await idb();
  return new Promise<void>((res, rej) => { const tx = d.transaction('clips', 'readwrite'); tx.objectStore('clips').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
}
async function all(): Promise<Record<string, ArrayBuffer>> {
  const d = await idb();
  return new Promise((res, rej) => {
    const out: Record<string, ArrayBuffer> = {}; const cur = d.transaction('clips').objectStore('clips').openCursor();
    cur.onsuccess = () => { const c = cur.result; if (c) { out[c.key as string] = c.value; c.continue(); } else res(out); };
    cur.onerror = () => rej(cur.error);
  });
}

class Pack {
  raw: Record<string, ArrayBuffer> = {};
  decoded: Record<string, AudioBuffer> = {};
  async load() { try { this.raw = await all(); } catch { this.raw = {}; } }
  count() { return PHRASES.filter((p) => this.raw[p]).length; }
  has(sentences: string[]) { return sentences.length > 0 && sentences.every((s) => this.raw[s]); }
  async decode(sentences: string[]) {
    const c = audio(); if (!c) return false;
    for (const s of sentences) if (!this.decoded[s] && this.raw[s]) { try { this.decoded[s] = await c.decodeAudioData(this.raw[s].slice(0)); } catch { return false; } }
    return sentences.every((s) => this.decoded[s]);
  }
  async save(phrase: string, ab: ArrayBuffer) { await put(phrase, ab); this.raw[phrase] = ab; delete this.decoded[phrase]; }

  async elevenVoices(key: string): Promise<{ id: string; name: string }[]> {
    const r = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key } });
    if (!r.ok) throw new Error('ElevenLabs said ' + r.status + '. Check the key.');
    const j = await r.json();
    return (j.voices || []).map((v: any) => ({ id: String(v.voice_id), name: String(v.name) + (v.labels?.accent ? ' · ' + v.labels.accent : '') }));
  }
  /** Render every phrase with ElevenLabs. The key is used only for these requests and never stored. */
  async generate(key: string, voiceId: string, replace: boolean, progress: (msg: string) => void) {
    let done = 0;
    for (const ph of PHRASES) {
      if (this.raw[ph] && !replace) { done++; continue; }
      progress('Creating ' + (done + 1) + ' of ' + PHRASES.length + '…');
      const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voiceId), {
        method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({ text: ph, model_id: 'eleven_multilingual_v2' }),
      });
      if (!r.ok) { const m = await r.text(); progress('ElevenLabs said ' + r.status + ': ' + m.slice(0, 140)); if ([401, 402, 403].includes(r.status)) return; continue; }
      await this.save(ph, await r.arrayBuffer()); done++;
    }
    progress('Done. ' + this.count() + ' of ' + PHRASES.length + ' phrases saved.');
  }
  /** Import numbered files (01.mp3, 02.mp3…) made from the phrase list. */
  async importFiles(files: File[]) {
    let n = 0;
    for (const f of files) { const m = f.name.match(/^(\d+)/); const ph = m && PHRASES[parseInt(m[1], 10) - 1]; if (!ph) continue; await this.save(ph, await f.arrayBuffer()); n++; }
    return n;
  }
  phraseList() { return PHRASES.map((p, i) => String(i + 1).padStart(3, '0') + '  ' + p).join('\n'); }
}
export const voicePack = new Pack();
