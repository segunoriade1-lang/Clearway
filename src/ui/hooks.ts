import { useEffect, useState, useSyncExternalStore } from 'react';
import { agent, chat, session, speechLog } from '../app/session';
import { drive } from '../sim/drive';

export const useAgent = () => useSyncExternalStore((f) => agent.subscribe(f), agent.snapshot, agent.snapshot);
export const useTrip = () => { useSyncExternalStore(session.pulse.subscribe, session.pulse.get, session.pulse.get); return session.trip; };
export const useDrive = () => { useSyncExternalStore(drive.pulse.subscribe, drive.pulse.get, drive.pulse.get); return drive; };
export const useSpeechLog = () => { useSyncExternalStore(speechLog.pulse.subscribe, speechLog.pulse.get, speechLog.pulse.get); return speechLog.entries; };

export const useChat = () => { useSyncExternalStore(chat.pulse.subscribe, chat.pulse.get, chat.pulse.get); return chat.lines; };

/** Mic level, sampled every animation frame while mounted. */
export function useLevel() {
  const [l, setL] = useState(0);
  useEffect(() => { let r = 0; const f = () => { setL(agent.level); r = requestAnimationFrame(f); }; r = requestAnimationFrame(f); return () => cancelAnimationFrame(r); }, []);
  return l;
}

/* copy to clipboard, falling back to a modal with selectable text */
let showText: (t: string) => void = () => {};
export const setCopyFallback = (f: (t: string) => void) => { showText = f; };
export function copyOut(text: string, btn?: HTMLButtonElement | null) {
  const ok = () => { if (!btn) return; const o = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => (btn.textContent = o), 1800); };
  try { navigator.clipboard.writeText(text).then(ok, () => showText(text)); } catch { showText(text); }
}
