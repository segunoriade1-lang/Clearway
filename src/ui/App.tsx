import { useEffect, useState } from 'react';
import { session } from '../app/session';
import { journalText, loadTrips, type Journal } from '../engine/journal';
import { placesStore, prefsStore, useStore } from '../store/store';
import { unlockAudio } from '../voice/voicePack';
import { DriveScreen } from './DriveScreen';
import { copyOut, setCopyFallback } from './hooks';
import { PlaceEditor, PlacesScreen } from './Places';
import { SettingsScreen } from './Settings';
import { TripScreen } from './TripScreen';

type Screen = { s: 'home' } | { s: 'menu' } | { s: 'trip' } | { s: 'places'; msg?: string } | { s: 'place'; which: 'home' | 'work' } | { s: 'settings' } | { s: 'trips' } | { s: 'drive'; live: boolean };

const Icon = ({ d }: { d: string }) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d={d} /></svg>;

export function App() {
  const [scr, go] = useState<Screen>({ s: 'home' });
  const [copyText, setCopyText] = useState<string | null>(null);
  const typed = useStore(prefsStore).textMode;
  useEffect(() => setCopyFallback(setCopyText), []);

  const startReal = async () => {
    unlockAudio();
    const pl = placesStore.get();
    if (!pl.home || !pl.work) return go({ s: 'places', msg: 'Set your home and work first, then start the trip.' });
    go({ s: 'trip' });
    await session.startTrip();
  };

  let body: React.ReactNode;
  switch (scr.s) {
    case 'home': body = (
      <section className="scr" id="hScreen">
        <header className="top"><span className="mark"><i />CLEARWAY</span><button className="icon glass" onClick={() => go({ s: 'menu' })} aria-label="Menu"><Icon d="M4 8h16M4 16h10" /></button></header>
        <div className="center">
          <div className="dial">
            <div className="ticks" aria-hidden="true" /><div className="scan" aria-hidden="true" />
            <button className="orb" onClick={() => { unlockAudio(); go({ s: 'drive', live: true }); }}><span className="eyebrow">Simulated drive</span><span className="orbT">Start<br />trip</span></button>
          </div>
          <p className="hint">{typed ? 'Tap, then type “home” or “work”.' : 'Tap, then say “home” or “work”.'}</p>
          <button className="link realLink" onClick={startReal}>Real drive with GPS →</button>
        </div>
      </section>); break;
    case 'menu': body = (
      <section className="scr">
        <header className="top"><span className="mark"><i />MENU</span><button className="icon glass" onClick={() => go({ s: 'home' })} aria-label="Close menu"><Icon d="M6 6l12 12M18 6L6 18" /></button></header>
        <nav className="list">
          <button className="row feature" onClick={() => go({ s: 'drive', live: false })}><em>Simulator</em>Drive simulator<span>Watch Clearway drive real loops with lights, traffic and trains</span></button>
          <button className="row glass" onClick={() => go({ s: 'trips' })}>Trips<span>What Clearway heard, decided and said</span></button>
          <button className="row glass" onClick={() => go({ s: 'places' })}>Places<span>Home and work</span></button>
          <button className="row glass" onClick={() => go({ s: 'settings' })}>Settings<span>Crossings, conversation, voice, live traffic</span></button>
        </nav>
      </section>); break;
    case 'trip': body = <TripScreen onEnd={() => go({ s: 'home' })} />; break;
    case 'places': body = <PlacesScreen msg={scr.msg} onBack={() => go({ s: 'menu' })} onEdit={(w) => go({ s: 'place', which: w })} />; break;
    case 'place': body = <PlaceEditor which={scr.which} onDone={(saved) => go({ s: 'places', msg: saved ? (scr.which === 'home' ? 'Home' : 'Work') + ' saved.' : undefined })} />; break;
    case 'settings': body = <SettingsScreen onBack={() => go({ s: 'menu' })} />; break;
    case 'trips': body = <TripsScreen onBack={() => go({ s: 'menu' })} />; break;
    case 'drive': body = <DriveScreen key={String(scr.live)} live={scr.live} onBack={() => go(scr.live ? { s: 'home' } : { s: 'menu' })} />; break;
  }
  return (
    <div id="app">
      <div className="atmo" aria-hidden="true" />
      {body}
      {copyText != null && (
        <div className="xModal"><div className="xBox glass"><span className="eyebrow">Copy this</span>
          <textarea readOnly value={copyText} ref={(el) => { if (el) setTimeout(() => { el.focus(); el.select(); }, 50); }} />
          <button className="primary" onClick={() => setCopyText(null)}>Done</button></div></div>
      )}
    </div>
  );
}

function TripsScreen({ onBack }: { onBack: () => void }) {
  const [trips] = useState(loadTrips);
  const [open, setOpen] = useState<Journal | null>(null);
  return (
    <section className="scr">
      <header className="top"><button className="link back" onClick={onBack}>‹ Back</button><span className="mark">TRIPS</span><span /></header>
      {!open ? (<>
        <div className="list">
          {trips.length ? trips.map((x) => (
            <button key={x.id} className="row glass" onClick={() => setOpen(x)}>{x.to === 'home' ? 'Home' : 'Work'} · {x.date}<span>{x.summary}</span></button>
          )) : <p className="hint">No trips yet. Every trip is written up here: what Clearway heard, what it worked out, what it said, and what happened.</p>}
        </div>
        {trips.length > 0 && <button className="ghostBtn jAll" onClick={(e) => copyOut('CLEARWAY TRIPS (' + trips.length + ')\n\n' + trips.map(journalText).join('\n\n=====\n\n'), e.currentTarget)}>Copy all trips</button>}
      </>) : (
        <div><pre>{journalText(open)}</pre>
          <div className="peBtns"><button className="ghostBtn" onClick={() => setOpen(null)}>All trips</button><button className="primary" onClick={(e) => copyOut(journalText(open), e.currentTarget)}>Copy this trip</button></div></div>
      )}
    </section>
  );
}
