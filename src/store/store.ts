import { useSyncExternalStore } from 'react';
import type { CrossingId, LatLon } from '../engine/core';

/* Tiny typed localStorage wrapper. Keys match the original Clearway.html so existing data carries over. */
export const storage = {
  get<T>(k: string, d: T): T {
    try { const v = localStorage.getItem(k); return v === null ? d : (JSON.parse(v) as T); } catch { return d; }
  },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private mode */ } },
};

export interface Place extends LatLon { label?: string | null }
export interface Places { home?: Place; work?: Place }
export interface Prefs {
  work: CrossingId; home: CrossingId;
  /** Answer to "Clearway" during trips. */
  wake: boolean;
  /** Let the driver talk over Clearway (barge-in). Off = strict half-duplex. */
  bargeIn: boolean;
  /** Use the mic level (VAD) as well as the recogniser to tell when you have finished talking. */
  vad: boolean;
  sdbg: boolean;
  /** Type to Clearway instead of talking (for testing the conversation). */
  textMode: boolean;
  /** In typing mode, also read Clearway's replies aloud. */
  textSpeak: boolean;
  minW: number; minH: number;
  voice: string; packOn: boolean; mbToken: string;
}
const DEFAULT_PREFS: Prefs = { work: '61', home: '58', wake: true, bargeIn: true, vad: true, sdbg: true, textMode: true, textSpeak: false, minW: 12, minH: 3, voice: '', packOn: true, mbToken: '' };

/** A minimal observable store: no library needed. */
function createStore<T>(key: string, initial: T) {
  // stored values win, but new fields added since they were saved still get their defaults
  let state = { ...initial, ...storage.get<Partial<T>>(key, {}) } as T;
  const subs = new Set<() => void>();
  return {
    get: () => state,
    set(patch: Partial<T> | ((s: T) => T)) {
      state = typeof patch === 'function' ? (patch as (s: T) => T)(state) : { ...state, ...patch };
      storage.set(key, state);
      subs.forEach((f) => f());
    },
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  };
}

const legacy = storage.get<Partial<Prefs>>('prefs', {});
export const prefsStore = createStore<Prefs>('prefs', { ...DEFAULT_PREFS, ...legacy, mbToken: legacy.mbToken ?? storage.get('mbToken', ''), voice: legacy.voice ?? storage.get('voice', '') });
export const placesStore = createStore<Places>('places', {});

/* For now the whole conversation is typed: switch typing mode on once for everyone,
   including people whose settings were saved before it existed. They can turn it off in Settings. */
if (storage.get('prefsRev', 0) < 2) { prefsStore.set({ textMode: true, textSpeak: false }); storage.set('prefsRev', 2); }

export function useStore<T>(s: { get: () => T; subscribe: (f: () => void) => () => void }): T {
  return useSyncExternalStore(s.subscribe, s.get, s.get);
}

/** A generic "something changed" pulse for imperative engines (trip, simulator) so React can re-render. */
export function createPulse() {
  let n = 0;
  const subs = new Set<() => void>();
  return {
    bump() { n++; subs.forEach((f) => f()); },
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
    get: () => n,
  };
}
