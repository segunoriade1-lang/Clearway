import { useEffect, useRef, useState } from 'react';
import { speechLog, textIO } from '../app/session';
import { unlockAudio } from '../voice/voicePack';
import { prefsStore, useStore } from '../store/store';
import type { Floor } from '../voice/agent';
import { copyOut, useAgent, useChat, useLevel, useSpeechLog } from './hooks';

/** One line that always says whose turn it is. */
export function FloorBadge() {
  const a = useAgent();
  const lvl = useLevel();
  const prefs = useStore(prefsStore);
  let text: React.ReactNode;
  const typed = prefs.textMode;
  if (a.micBlocked && !typed) text = 'Microphone blocked. Allow it for this site, then tap Talk.';
  else if (typed) switch (a.floor) {
    case 'off': text = 'Typing mode · start a trip'; break;
    case 'speaking': text = prefs.bargeIn ? 'Clearway is talking · type to cut in' : 'Clearway is talking'; break;
    case 'listening': text = a.asking ? 'Your turn · type your answer' : 'Your turn · go ahead'; break;
    case 'userTurn': text = a.heard ? <>Got: <q>{a.heard}</q> · deciding if you are done</> : 'You are typing…'; break;
    case 'idle': text = 'Type to Clearway any time'; break;
  }
  else switch (a.floor) {
    case 'off': text = 'Voice off'; break;
    case 'speaking': text = prefs.bargeIn ? 'Clearway is talking · you can cut in' : 'Clearway is talking'; break;
    case 'listening': text = a.asking ? 'Your turn · listening for your answer' : 'Your turn · go ahead'; break;
    case 'userTurn': text = a.heard ? <>Hearing you: <q>{a.heard}</q></> : 'Hearing you…'; break;
    case 'idle': text = prefs.wake ? 'Say “Clearway” to ask, or tap Talk' : 'Tap Talk to speak'; break;
  }
  const bars = [0.55, 0.85, 1, 0.75, 0.5].map((k, i) => <i key={i} style={{ height: 4 + Math.min(14, lvl * 40 * k) + 'px' }} />);
  return (
    <div className="floor" data-f={a.floor} role="status" aria-live="polite">
      <span className="dot" />
      <span className="txt">{text}</span>
      {(a.floor === 'listening' || a.floor === 'userTurn') && <span className="lvl" aria-hidden="true">{bars}</span>}
    </div>
  );
}

const FLOORS: [Floor, string][] = [['idle', 'idle'], ['speaking', 'Clearway'], ['listening', 'your turn'], ['userTurn', 'hearing you']];

/** The speech log, now with the turn-taking decisions in it. */
export function ConversationPanel() {
  const entries = useSpeechLog();
  const a = useAgent();
  const [min, setMin] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [entries.length, min]);
  return (
    <div className={'sDbg' + (a.micOpen ? ' live' : '') + (min ? ' min' : '')}>
      <div className="sHead">
        <span className="sDot" /><b>Conversation</b><span id="sState">{a.micOpen ? 'mic open' : 'mic closed'}</span>
        <button onClick={(e) => copyOut('CLEARWAY SPEECH LOG\n' + speechLog.text(), e.currentTarget)}>Copy</button>
        <button onClick={() => speechLog.clear()}>Clear</button>
        <button onClick={() => setMin(!min)} aria-label={min ? 'Expand' : 'Collapse'}>{min ? '+' : '–'}</button>
      </div>
      <div className="sFloor">{FLOORS.map(([f, l]) => <span key={f} className={a.floor === f ? 'on' : ''}>{l}</span>)}</div>
      <div className="sLog" ref={box}>
        {entries.slice(-60).map((e, i) => (
          <div key={i} className={'sl sl-' + e.kind}><i>{e.ts}</i><b>{e.kind}</b><span>{e.text}</span></div>
        ))}
      </div>
    </div>
  );
}

const QUICK = ['Home', 'Work', '58', '61', 'Is 58 clear?', 'Why?', 'Repeat', 'Um…'];

/** Typing mode: the transcript plus a box to type what you would say. */
export function ChatBox() {
  const lines = useChat();
  const a = useAgent();
  const [v, setV] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines.length, a.heard]);
  const send = (t: string) => { unlockAudio(); textIO.vad.idle(); textIO.rec.submit(t.replace(/…$/, '')); setV(''); };
  const ph = a.floor === 'speaking' ? 'Type to cut in…' : a.asking ? 'Type your answer…' : 'Type what you would say…';
  return (
    <div className="chat">
      <div className="chatLog" ref={box}>
        {lines.map((l, i) => <p key={i} className={'msg ' + l.who + (l.cut ? ' cut' : '')}>{l.text}</p>)}
        {a.floor === 'userTurn' && a.heard && <p className="msg you pending">{a.heard}</p>}
      </div>
      <div className="quick">{QUICK.map((q) => <button key={q} type="button" onClick={() => send(q)}>{q}</button>)}</div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(v); }}>
        <input value={v} placeholder={ph} aria-label="Message to Clearway" autoComplete="off" enterKeyHint="send"
          onChange={(e) => { setV(e.target.value); if (e.target.value) textIO.vad.typing(); else textIO.vad.idle(); }} />
        <button type="submit" disabled={!v.trim()}>Send</button>
      </form>
    </div>
  );
}
