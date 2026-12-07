import { useEffect, useState } from 'react';
import { prefsStore, useStore, type Prefs } from '../store/store';
import { englishVoices, BrowserSpeaker } from '../voice/browser';
import { PHRASES, unlockAudio, voicePack } from '../voice/voicePack';
import { copyOut } from './hooks';

const Toggle = ({ k, children, hint }: { k: keyof Prefs; children: React.ReactNode; hint?: string }) => {
  const p = useStore(prefsStore);
  return (
    <label className="row glass static inl">
      <span>{children}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" checked={!!p[k]} onChange={(e) => prefsStore.set({ [k]: e.target.checked } as Partial<Prefs>)} />
    </label>
  );
};

export function SettingsScreen({ onBack }: { onBack: () => void }) {
  const p = useStore(prefsStore);
  const [voices, setVoices] = useState(englishVoices());
  const [packN, setPackN] = useState(voicePack.count());
  const [elKey, setElKey] = useState('');
  const [elVoices, setElVoices] = useState<{ id: string; name: string }[]>([]);
  const [elVoice, setElVoice] = useState('');
  const [replace, setReplace] = useState(false);
  const [gen, setGen] = useState('');
  const [mb, setMb] = useState(p.mbToken ? 'saved' : '');
  const [mbMsg, setMbMsg] = useState('');

  useEffect(() => {
    const f = () => setVoices(englishVoices());
    try { speechSynthesis.addEventListener('voiceschanged', f); } catch { /* ignore */ }
    voicePack.load().then(() => setPackN(voicePack.count()));
    return () => { try { speechSynthesis.removeEventListener('voiceschanged', f); } catch { /* ignore */ } };
  }, []);

  const test = () => { unlockAudio(); new BrowserSpeaker({ voiceURI: () => prefsStore.get().voice, usePack: () => prefsStore.get().packOn }).speak('Hi, this is your Clearway voice. Take 61 Avenue. It should be clear.'); };
  const loadEl = async () => {
    if (!elKey.trim()) return setGen('Paste your ElevenLabs API key first.');
    setGen('Loading your voices…');
    try { const v = await voicePack.elevenVoices(elKey.trim()); setElVoices(v); setElVoice(v[0]?.id || ''); setGen(v.length + ' voices found. Pick one, then create the pack.'); }
    catch (e) { setGen(e instanceof Error ? e.message : 'Could not reach ElevenLabs from this page. Use the import option instead.'); }
  };
  const generate = async () => {
    if (!elKey.trim() || !elVoice) return setGen('Enter your key and pick a voice first.');
    unlockAudio();
    try { await voicePack.generate(elKey.trim(), elVoice, replace, setGen); } catch { setGen('Could not reach ElevenLabs from this page. Use the import option instead.'); }
    setPackN(voicePack.count());
  };
  const saveMb = () => {
    const v = mb.trim();
    if (v === 'saved') return;
    if (v.startsWith('pk.')) { prefsStore.set({ mbToken: v }); setMb('saved'); setMbMsg('Token saved.'); }
    else setMbMsg('That does not look like a public Mapbox token (it should start with pk.).');
  };

  return (
    <section className="scr">
      <header className="top"><button className="link back" onClick={onBack}>‹ Back</button><span className="mark">SETTINGS</span><span /></header>

      <div className="group"><h2>Crossings</h2><div className="list">
        <label className="row glass static">Usual crossing to work
          <select value={p.work} onChange={(e) => prefsStore.set({ work: e.target.value as Prefs['work'] })}><option value="50">50 Ave</option><option value="58">58 Ave</option><option value="61">61 Ave</option></select></label>
        <label className="row glass static">Usual crossing home
          <select value={p.home} onChange={(e) => prefsStore.set({ home: e.target.value as Prefs['home'] })}><option value="58">58 Ave</option><option value="61">61 Ave</option></select></label>
        <label className="row glass static inl">Minutes to the tracks from home<input type="number" min={1} max={60} value={p.minW} onChange={(e) => +e.target.value > 0 && prefsStore.set({ minW: +e.target.value })} /></label>
        <label className="row glass static inl">Minutes to the tracks from work<input type="number" min={1} max={30} value={p.minH} onChange={(e) => +e.target.value > 0 && prefsStore.set({ minH: +e.target.value })} /></label>
      </div></div>

      <div className="group"><h2>Conversation</h2><div className="list">
        <Toggle k="textMode" hint="For testing: type what you would say and read Clearway’s replies. Turn-taking works the same way; a pause in typing counts as a pause in speech.">Type instead of talking</Toggle>
        {p.textMode && <Toggle k="textSpeak" hint="Also speak Clearway’s replies out loud while you type.">Read replies aloud in typing mode</Toggle>}
        <Toggle k="wake" hint="Without it, tap Talk to speak.">Answer to “Clearway” during trips</Toggle>
        <Toggle k="bargeIn" hint="Talk over Clearway to cut it off. Safety calls still finish unless you say “Clearway”. Turn off if it keeps hearing itself through the car speakers.">Let me interrupt Clearway</Toggle>
        <Toggle k="vad" hint="Uses the mic level as well as the words to tell when you have finished. Helps with pauses like “um… fifty-eight”.">Listen for when I stop talking</Toggle>
        <Toggle k="sdbg" hint="Shows whose turn it is and every turn-taking decision.">Show the conversation log during trips</Toggle>
      </div></div>

      <div className="group"><h2>Voice</h2><div className="list">
        <label className="row glass static">System voice
          <select value={p.voice} onChange={(e) => prefsStore.set({ voice: e.target.value })}>
            {voices.length ? voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>) : <option value="">Default voice</option>}
          </select>
          <div className="btnRow"><button className="ghostBtn" onClick={test}>Test voice</button></div>
        </label>
        <Toggle k="packOn" hint={'Natural voice pack: ' + packN + ' of ' + PHRASES.length + ' phrases saved on this device.' + (packN === PHRASES.length ? ' Ready.' : '')}>Use the natural voice pack when available</Toggle>
        <details className="row glass static">
          <summary>Create a natural voice pack (ElevenLabs)</summary>
          <p className="note">Paste your ElevenLabs API key. It is used only to create the clips and is not saved.</p>
          <input className="field" type="password" autoComplete="off" placeholder="ElevenLabs API key" value={elKey} onChange={(e) => setElKey(e.target.value)} />
          <div className="btnRow"><button className="ghostBtn" onClick={loadEl}>Load my voices</button></div>
          {elVoices.length > 0 && <select value={elVoice} onChange={(e) => setElVoice(e.target.value)}>{elVoices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
          <label className="chk"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace clips I already have</label>
          <div className="btnRow"><button className="primary" onClick={generate}>Create voice pack</button></div>
          <p className="note">{gen}</p>
          <p className="note">Backup: import numbered audio files (001.mp3, 002.mp3…) made from the phrase list.</p>
          <div className="btnRow"><button className="ghostBtn" onClick={(e) => copyOut(voicePack.phraseList(), e.currentTarget)}>Copy numbered phrase list</button></div>
          <input type="file" accept="audio/*" multiple style={{ marginTop: 10 }} onChange={async (e) => { const n = await voicePack.importFiles([...(e.target.files || [])]); setGen('Imported ' + n + ' files.'); setPackN(voicePack.count()); }} />
        </details>
      </div></div>

      <div className="group"><h2>Live traffic</h2><div className="list">
        <label className="row glass static">Mapbox token
          <small>Your public token (starts with pk.). Saved on this device only. Used for live traffic and address search.</small>
          <input className="field" type="password" autoComplete="off" placeholder="pk.…" value={mb} onChange={(e) => setMb(e.target.value)} onFocus={() => mb === 'saved' && setMb('')} />
          <div className="btnRow"><button className="ghostBtn" onClick={saveMb}>Save token</button></div>
          {mbMsg && <p className="note">{mbMsg}</p>}
        </label>
      </div></div>
      <p className="hint" style={{ marginTop: 22 }}>Calgary Transit weekday schedule (valid to Dec 18). Gate windows are estimates. Freight trains are not predicted. Always obey the gates and signals.</p>
    </section>
  );
}
