import type { Recognizer, RecognizerHandlers, Speaker, SpeechHandle, Vad } from './ports';
import { audio, splitSentences, voicePack } from './voicePack';

/* ======================= Speaker: natural-voice pack, else the system voice ======================= */

export function englishVoices(): SpeechSynthesisVoice[] {
  const rank = (v: SpeechSynthesisVoice) => {
    const s = (v.name + ' ' + v.voiceURI).toLowerCase();
    let r = s.includes('premium') ? 30 : s.includes('enhanced') ? 20 : s.includes('siri') ? 15 : s.includes('natural') || s.includes('neural') ? 12 : 0;
    if (/en[-_](ca|us)/i.test(v.lang)) r += 3;
    if (v.localService) r += 1;
    return r;
  };
  try { return speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang)).sort((a, b) => rank(b) - rank(a)); } catch { return []; }
}

export class BrowserSpeaker implements Speaker {
  private stopCurrent: (() => void) | null = null;
  constructor(private opts: { voiceURI: () => string; usePack: () => boolean }) {}

  speak(text: string): SpeechHandle {
    this.cancel();
    let settle!: (v: 'ended' | 'stopped') => void;
    let finished = false;
    const done = new Promise<'ended' | 'stopped'>((r) => (settle = r));
    const finish = (how: 'ended' | 'stopped') => { if (finished) return; finished = true; clearTimeout(guard); if (this.stopCurrent === stop) this.stopCurrent = null; settle(how); };
    const parts = splitSentences(text);
    // Browsers sometimes never fire `end`; never let a lost event hold the floor forever.
    const guard = setTimeout(() => finish('ended'), Math.max(4000, text.split(/\s+/).length * 650));
    let stopImpl = () => {};
    const stop = () => { stopImpl(); finish('stopped'); };
    this.stopCurrent = stop;

    if (this.opts.usePack() && voicePack.has(parts)) {
      let cancelled = false, src: AudioBufferSourceNode | null = null;
      stopImpl = () => { cancelled = true; try { src?.stop(); } catch { /* ignore */ } };
      voicePack.decode(parts).then((ok) => {
        const c = audio();
        if (cancelled) return;
        if (!ok || !c) return this.system(text, finish, (s) => (stopImpl = s));
        let i = 0;
        const next = () => {
          if (cancelled) return;
          if (i >= parts.length) return finish('ended');
          src = c.createBufferSource(); src.buffer = voicePack.decoded[parts[i++]]; src.connect(c.destination);
          src.onended = () => setTimeout(next, 110); src.start(0);
        };
        next();
      });
    } else this.system(text, finish, (s) => (stopImpl = s));
    return { done, stop };
  }

  private system(text: string, finish: (h: 'ended' | 'stopped') => void, setStop: (f: () => void) => void) {
    try {
      speechSynthesis.cancel();
      const v = englishVoices().find((x) => x.voiceURI === this.opts.voiceURI()) || englishVoices()[0];
      // one utterance per sentence: Chrome cuts long utterances off after ~15 s
      const parts = splitSentences(text);
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(p);
        if (v) { u.voice = v; u.lang = v.lang; }
        u.rate = 1;
        if (i === parts.length - 1) { u.onend = () => finish('ended'); u.onerror = () => finish('ended'); }
        speechSynthesis.speak(u);
      });
      setStop(() => { try { speechSynthesis.cancel(); } catch { /* ignore */ } });
    } catch { finish('ended'); }
  }

  cancel() { this.stopCurrent?.(); try { speechSynthesis.cancel(); } catch { /* ignore */ } }
}

/* ======================= Recognizer: Web Speech API, continuous with auto-restart ======================= */

const SR: any = typeof window !== 'undefined' ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : null;

export class WebSpeechRecognizer implements Recognizer {
  readonly available = !!SR;
  open = false;
  private r: any = null;
  private h: RecognizerHandlers | null = null;
  private want = false;
  private session = 0;
  private fails = 0;
  private restartT: ReturnType<typeof setTimeout> | undefined;

  start(h: RecognizerHandlers) { this.h = h; this.want = true; this.spawn(); }
  stop() {
    this.want = false; clearTimeout(this.restartT);
    const r = this.r; this.r = null;
    if (r) { r.onend = null; r.onresult = null; r.onerror = null; try { r.abort(); } catch { /* ignore */ } }
    this.setOpen(false);
  }
  private setOpen(o: boolean) { if (this.open !== o) { this.open = o; this.h?.onOpen?.(o); } }
  private spawn() {
    if (!this.want || this.r || !SR) return;
    const r = new SR();
    const sid = ++this.session;
    r.lang = 'en-US'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 3;
    r.onstart = () => this.setOpen(true);
    r.onresult = (e: any) => {
      this.fails = 0;
      for (let k = e.resultIndex; k < e.results.length; k++) {
        const res = e.results[k]; if (!res || !res[0]) continue;
        const alts: string[] = []; for (let i = 0; i < res.length; i++) alts.push(res[i].transcript);
        this.h?.onSegment({ id: sid + ':' + k, text: res[0].transcript, alts, isFinal: !!res.isFinal, confidence: res[0].confidence || undefined });
      }
    };
    r.onerror = (e: any) => {
      this.h?.onError(e.error);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.want = false;
      else if (e.error !== 'no-speech' && e.error !== 'aborted') this.fails++;
    };
    r.onend = () => {
      if (this.r === r) this.r = null;
      this.setOpen(false);
      if (this.want) this.restartT = setTimeout(() => this.spawn(), Math.min(3000, 120 * 2 ** Math.min(this.fails, 5)));
    };
    this.r = r;
    try { r.start(); } catch { this.r = null; this.fails++; this.restartT = setTimeout(() => this.spawn(), 500); }
  }
}

/* ======================= VAD: mic level with an adaptive noise floor ======================= */

export class EnergyVad implements Vad {
  level = 0;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private iv: ReturnType<typeof setInterval> | undefined;

  async start(onChange: (speaking: boolean) => void): Promise<boolean> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch { return false; }
    const ctx = (this.ctx = new AudioContext());
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(this.stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let floor = 0.01, speaking = false, above = 0, below = 0;
    // 30 ms frames. Onset: 3 loud frames (~90 ms). Offset: 12 quiet frames (~360 ms hangover).
    this.iv = setInterval(() => {
      if (ctx.state === 'suspended') void ctx.resume();
      an.getFloatTimeDomainData(buf);
      let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      const rms = Math.sqrt(s / buf.length);
      this.level = Math.min(1, rms * 10);
      const loud = rms > Math.max(floor * 3.2, 0.012);
      if (!speaking) floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.995 + rms * 0.005;
      if (loud) { above++; below = 0; } else { below++; above = 0; }
      if (!speaking && above >= 3) { speaking = true; onChange(true); }
      else if (speaking && below >= 12) { speaking = false; onChange(false); }
    }, 30);
    return true;
  }
  stop() {
    clearInterval(this.iv); this.level = 0;
    this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null;
    void this.ctx?.close(); this.ctx = null;
  }
}
