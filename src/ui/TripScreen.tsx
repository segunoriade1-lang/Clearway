import { session } from '../app/session';
import { ChatBox, ConversationPanel, FloorBadge } from './Conversation';
import { useTrip } from './hooks';
import { prefsStore, useStore } from '../store/store';

/** The real-GPS trip: one big card with the call, tap anywhere to talk. */
export function TripScreen({ onEnd }: { onEnd: () => void }) {
  const t = useTrip();
  const prefs = useStore(prefsStore);
  const a = t?.advice;
  const cls = 'scr' + (a ? (a.ok ? ' go' : ' stop') : '');
  return (
    <section id="tScreen" className={cls}>
      <p className="eyebrow tWhere">{t?.to ? (t.to === 'home' ? 'Heading home' : 'Heading to work') : ' '}</p>
      <button className="tap glass" onClick={() => session.talk()} aria-label="Tap to talk to Clearway">
        <span className="big">{a ? a.id + ' Ave' : t?.active ? 'Where to?' : '…'}</span>
        <span className="sub">{a?.sub ?? ' '}</span>
      </button>
      {!prefs.textMode && <p className="said">{t?.said || ' '}</p>}
      <FloorBadge />
      {prefs.textMode && t?.active && <ChatBox />}
      <button className="link" onClick={() => { session.endTrip(); onEnd(); }}>End trip</button>
      {prefs.sdbg && t?.active && <ConversationPanel />}
    </section>
  );
}
