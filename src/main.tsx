import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import './ui/styles.css';

// No StrictMode: the trip engine and simulator are long-lived imperative objects that must start once.
createRoot(document.getElementById('root')!).render(<App />);

// Dev-only handle for poking the agent from the console, e.g. __cw.hear('work').
if (import.meta.env.DEV) {
  void Promise.all([import('./app/session'), import('./sim/drive')]).then(([s, d]) => {
    let n = 0;
    (window as any).__cw = {
      ...s, drive: d.drive,
      /** Pretend the recogniser heard this (final result). */
      hear: (text: string) => (s.agent as any).onSegment({ id: 'dev:' + n++, text, alts: [text], isFinal: true }),
    };
  });
}
