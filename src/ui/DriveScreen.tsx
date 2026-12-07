import { useEffect, useRef, useState } from 'react';
import { fmt } from '../engine/core';
import { session } from '../app/session';
import { destFor, drive, parseHM } from '../sim/drive';
import { Painter } from '../sim/render';
import { prefsStore, useStore } from '../store/store';
import { ChatBox, ConversationPanel, FloorBadge } from './Conversation';
import { copyOut, useDrive, useTrip } from './hooks';

const Seg = ({ vals, cur, set, fmtV }: { vals: number[]; cur: number; set: (v: number) => void; fmtV?: (v: number) => string }) => (
  <div className="segc">{vals.map((v) => <button key={v} className={v === cur ? 'on' : ''} onClick={() => set(v)}>{fmtV ? fmtV(v) : v}</button>)}</div>
);

export function DriveScreen({ live, onBack }: { live: boolean; onBack: () => void }) {
  const d = useDrive();
  const t = useTrip();
  const prefs = useStore(prefsStore);
  const cv = useRef<HTMLCanvasElement>(null);
  const call = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const res = useRef<HTMLElement>(null);
  const scr = useRef<HTMLElement>(null);
  const [time, setTime] = useState('16:30');
  const [msg, setMsg] = useState('After 4 PM: starts at work, heading home.');
  const [follow, setFollow] = useState(drive.follow);

  useEffect(() => {
    document.body.classList.add('driving');
    const p = new Painter(cv.current!); p.fit();
    drive.onFrame = () => {
      const c = cv.current; if (!c) return;
      const W = c.clientWidth, H = c.clientHeight, narrow = W < 760;
      let top = 0, bottom = 0;
      const cr = c.getBoundingClientRect(), dr = dock.current?.getBoundingClientRect();
      if (drive.live && !narrow) { top = 60; bottom = dr ? Math.max(0, cr.bottom - dr.top + 8) : 0; }
      if (narrow && !drive.live && call.current && dr) { top = call.current.getBoundingClientRect().bottom; bottom = H - dr.top + (res.current?.offsetHeight ? res.current.offsetHeight + 8 : 0); }
      if (scr.current && dock.current) scr.current.style.setProperty('--dockH', dock.current.offsetHeight + 8 + 'px');
      const tr = session.trip; const ok = tr?.lastState?.best?.ok;
      const halo = tr?.choice ? ((tr.final || (ok ? 'clear' : 'train')) as 'clear' | 'train' | 'tight') : 'none';
      p.draw(drive.w, drive.trail, { follow: drive.follow, insetTop: top, insetBottom: bottom, halo });
    };
    if (live) drive.startLive(); else drive.preview(time);
    drive.run();
    return () => { drive.onFrame = null; drive.stop(); drive.halt(); document.body.classList.remove('driving'); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  const running = d.on && d.phase !== 'done';
  const done = !d.live && d.phase === 'done' && d.results.length > 0;
  const arrived = d.live && d.phase === 'arrived';
  const ch = t?.choice;
  const ok = t?.lastState?.best?.ok;
  const verdict = ch ? (t?.final ? (t.final === 'clear' ? 'CLEAR' : 'TRAIN') : ok == null ? '…' : ok ? 'CLEAR' : 'TRAIN') : 'READY';
  const dataV = ch ? (t?.final || (ok ? 'clear' : 'train')) : 'none';
  const me = d.w.me;
  const why = !me ? 'Parked' : me.hold ? (d.live && t?.planned && !t.driverPick ? 'Waiting for your choice' : 'Waiting for Clearway') : me.block === 'gate' && me.v < 0.5 ? 'Stopped: train' : me.block === 'light' && me.v < 0.5 ? 'Stopped: red light' : me.block === 'stop' && me.v < 0.5 ? 'Stop sign' : me.block === 'traffic' && me.v < 1 ? 'In traffic' : 'Driving';
  const loopLabel = d.live ? (d.dest ? (d.dest === 'work' ? 'Live trip · to work' : 'Live trip · heading home') : 'Live trip · where to?') : running && d.cur ? 'Loop ' + (d.i + 1) + ' of ' + d.loops + ' · ' + (d.dest === 'work' ? 'to work' : 'home') : 'Ready';
  const scored = d.results.filter((c) => c.res && c.res.right != null), right = scored.filter((c) => c.res!.right).length;

  const go = () => { const err = drive.start(time); if (err) setMsg(err); else setMsg(''); };
  const toggleFollow = () => { drive.follow = !drive.follow; setFollow(drive.follow); };

  return (
    <section ref={scr} id="dScreen" className={'scr drive' + (live ? ' live' : '') + (done ? ' done' : '') + (arrived ? ' arrived' : '') + (live && prefs.textMode ? ' typed' : '')}>
      <canvas id="dMap" ref={cv} />
      <header className="dTop">
        <button className="icon glass" onClick={onBack} aria-label="Back"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>
        <div className="dClockBox glass"><span className="eyebrow">{loopLabel}</span><b>{d.on && (!d.live || d.dest) ? fmt(d.w.t, true) : d.live ? '— : —' : 'Not running'}</b></div>
      </header>
      <div className="dCall glass" ref={call} data-v={dataV}>
        <span className="eyebrow">Clearway</span>
        <div className="dCallRow"><span className="dX">{ch || '··'}</span><span className="dV">{verdict}</span></div>
        <p className="dSaid">{t?.said ? '“' + t.said + '”' : live ? '' : 'Pick a time, then run the loops.'}</p>
        <div className="dGauge"><div><b>{me ? Math.round(me.v * 3.6) : 0}</b><small>km/h</small></div><span>{why}</span></div>
        {live && <FloorBadge />}
        {live && !arrived && prefs.textMode && <ChatBox />}
        {live && !arrived && !prefs.textMode && (
          <button className="primary lTalk" style={{ display: 'flex' }} onClick={() => session.talk()}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>Talk to Clearway
          </button>
        )}
        {arrived && (
          <div className="lDone" style={{ display: 'flex' }}>
            <button className="primary" onClick={() => { drive.stop(); drive.startLive(); }}>Drive again</button>
            <button className="ghostBtn" onClick={(e) => copyOut(drive.exportText(), e.currentTarget)}>Copy this trip</button>
          </div>
        )}
      </div>
      {!live && (
        <aside className="dResBox glass" ref={res}>
          <div className="dScoreRow"><div className="dScore"><b>{right}</b><span>/{scored.length}</span></div><span id="dScoreCap">{scored.length ? 'calls right' : 'no loops yet'}</span></div>
          <div className="dRes">
            {d.results.length ? d.results.map((c) => { const s = c.res!; return (
              <div key={c.i} className={'lp ' + (s.right == null ? '' : s.right ? 'ok' : 'bad')}>
                <div className="lpTop"><span className="lpN">{c.i + 1}</span><span className="lpT">{fmt(c.t0)}</span><span className="lpX">{s.x ? s.x + ' Ave' : '—'}</span><span className="lpV">{s.right == null ? 'no call' : s.right ? 'Right' : 'Wrong'}</span></div>
                <div className="lpSub">Said {s.said || 'nothing'} · {s.gateWait >= 3 ? 'gate stopped us ' + s.gateWait + ' s' : 'no train wait'}{s.red >= 3 ? ' · red lights ' + s.red + ' s' : ''}</div>
              </div>); }) : <p className="lpEmpty">Each loop leaves at a random time within 10 minutes of the time you pick.</p>}
          </div>
          {d.results.length > 0 && <button className="ghostBtn dExport" onClick={(e) => copyOut(drive.exportText(), e.currentTarget)}>Export all loops</button>}
        </aside>
      )}
      <div className="dDock glass" ref={dock}>
        {!live && !running && (
          <div id="dSetup">
            <div className="dField"><label htmlFor="dTime" className="eyebrow">Time of day</label>
              <input type="time" id="dTime" value={time} onChange={(e) => { setTime(e.target.value); const tt = parseHM(e.target.value), dd = tt == null ? null : destFor(tt); setMsg(dd ? (dd === 'work' ? 'Morning: starts on Macleod, 30 m before 50 Ave, heading to work.' : 'After 4 PM: starts at work, heading home.') : 'Pick a morning time, or a time after 4 PM.'); }} /></div>
            <div className="dField"><span className="eyebrow">Loops</span><Seg vals={[3, 5, 8]} cur={d.loops} set={(v) => drive.setLoops(v)} /></div>
            <button className="primary" onClick={go}>{d.results.length ? 'Run again' : 'Run loops'}</button>
            <p className="dMsg">{msg}</p>
          </div>
        )}
        {(live || running) && (
          <div id="dRun">
            <button className="ghostBtn" onClick={() => { drive.paused = !drive.paused; drive.pulse.bump(); }}>{d.paused ? 'Resume' : 'Pause'}</button>
            <Seg vals={[1, 2, 4, 8]} cur={d.speed} set={(v) => drive.setSpeed(v)} fmtV={(v) => v + '×'} />
            <button className="ghostBtn" onClick={toggleFollow}>{follow ? 'Overview' : 'Follow car'}</button>
            <button className="ghostBtn" onClick={() => drive.setVoice(!d.voiceOn)}>{d.voiceOn ? 'Voice on' : 'Voice off'}</button>
            <button className="ghostBtn danger" onClick={() => (live ? onBack() : drive.stop())}>Stop</button>
          </div>
        )}
      </div>
      {prefs.sdbg && live && <ConversationPanel />}
    </section>
  );
}
