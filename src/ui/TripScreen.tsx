import { session } from '../app/session';
import { ChatBox, ConversationPanel, FloorBadge } from './Conversation';
import { useTrip } from './hooks';
import { prefsStore, useStore } from '../store/store';

/** The real-GPS trip. Typed (for now): a compact call card above the conversation.
    Voice: one big card with the call, tap anywhere to talk. */
export function TripScreen({ onEnd }: { onEnd: () => void }) {
  const t = useTrip();
  const prefs = useStore(prefsStore);
  const a = t?.advice;
  const typed = prefs.textMode;
  const cls = 'scr' + (a ? (a.ok ? ' go' : ' stop') : '') + (typed ? ' typed' : '');
  const where = t?.to ? (t.to === 'home' ? 'Heading home' : 'Heading to work') : ' ';
  const acc = t?.acc != null ? ' · GPS ±' + Math.round(t.acc) + ' m' + (t.acc > 50 ? ' (rough)' : '') : '';
  const gps = (t?.pos ? (t.v != null ? Math.round(t.v * 3.6) + ' km/h' : 'GPS on') : 'Waiting for GPS') + acc;
  if (typed) return (
    <section id="tScreen" className={cls}>
      <header className="tHead">
        <div className="tCall glass" data-v={a ? (a.ok ? 'clear' : 'train') : 'none'}>
          <span className="eyebrow">{where} · {gps}</span>
          <div className="tCallRow"><b>{a ? a.id : '··'}</b><span>{a ? (a.ok ? 'CLEAR' : 'TRAIN') : t?.active ? 'WHERE TO?' : 'READY'}</span></div>
          {a?.sub && <small>{a.sub}</small>}
        </div>
      </header>
      <FloorBadge />
      {t?.active && <ChatBox />}
      <button className="link" onClick={() => { session.endTrip(); onEnd(); }}>End trip</button>
      {prefs.sdbg && t?.active && <ConversationPanel />}
    </section>
  );
  return (
    <section id="tScreen" className={cls}>
      <p className="eyebrow tWhere">{where}</p>
      <button className="tap glass" onClick={() => session.talk()} aria-label="Tap to talk to Clearway">
        <span className="big">{a ? a.id + ' Ave' : t?.active ? 'Where to?' : '…'}</span>
        <span className="sub">{a?.sub ?? ' '}</span>
      </button>
      <p className="said">{t?.said || ' '}</p>
      <FloorBadge />
      <button className="link" onClick={() => { session.endTrip(); onEnd(); }}>End trip</button>
      {prefs.sdbg && t?.active && <ConversationPanel />}
    </section>
  );
}
