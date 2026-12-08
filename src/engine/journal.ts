import { fmt } from './core';
import { storage } from '../store/store';

export type JournalKind = 'heard' | 'said' | 'think' | 'decide' | 'world' | 'outcome';
export interface Journal {
  id: number; date: string; to: 'home' | 'work' | null; summary: string;
  events: { t: number; kind: JournalKind; text: string }[];
  speech?: string[];
  /** a simulator trip: never used to learn how the real trains run */
  sim?: boolean;
}
export const newJournal = (): Journal => ({
  id: Date.now(), date: new Date().toLocaleString('en-CA', { timeZone: 'America/Edmonton', dateStyle: 'medium', timeStyle: 'short' }), to: null, summary: 'In progress', events: [],
});
export const loadTrips = () => storage.get<Journal[]>('trips', []);
export function saveTrip(j: Journal) {
  const l = loadTrips(); const i = l.findIndex((x) => x.id === j.id);
  if (i >= 0) l[i] = j; else l.unshift(j);
  storage.set('trips', l.slice(0, 100));
}
const LABEL: Record<JournalKind, string> = { heard: 'Heard', said: 'Said', think: 'Worked out', decide: 'Decided', world: 'Noticed', outcome: 'Outcome' };
export function journalText(x: Journal) {
  return 'Trip to ' + (x.to === 'home' ? 'home' : 'work') + ' · ' + x.date + '\n' + x.summary + '\n\n' +
    x.events.map((e) => fmt(e.t, true) + '  ' + (LABEL[e.kind] || e.kind) + ': ' + e.text).join('\n') +
    (x.speech?.length ? '\n\nSpeech log\n' + x.speech.join('\n') : '');
}
