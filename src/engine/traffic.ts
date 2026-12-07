import { CROSSINGS, type CrossingId, type LatLon } from './core';

export interface LiveTraffic { d: Partial<Record<CrossingId, number>>; at: number; road: Partial<Record<CrossingId, number>> }
export let trafficStatus: { ok: boolean | null; err: string } = { ok: null, err: '' };

/** Mapbox driving-traffic durations (seconds) from p to each crossing. */
export async function matrix(p: LatLon, token: string): Promise<Partial<Record<CrossingId, number>> | null> {
  if (!token) { trafficStatus = { ok: false, err: 'Add your Mapbox token first' }; return null; }
  const coords = [p.lon + ',' + p.lat].concat(CROSSINGS.map((c) => c.lon + ',' + c.lat)).join(';');
  const url = 'https://api.mapbox.com/directions-matrix/v1/mapbox/driving-traffic/' + coords + '?sources=0&annotations=duration&access_token=' + encodeURIComponent(token);
  try {
    const r = await fetch(url);
    if (!r.ok) { trafficStatus = { ok: false, err: 'Traffic data error ' + r.status }; return null; }
    const j = await r.json();
    if (!j.durations?.[0]) { trafficStatus = { ok: false, err: 'No traffic data' }; return null; }
    trafficStatus = { ok: true, err: '' };
    const o: Partial<Record<CrossingId, number>> = {};
    CROSSINGS.forEach((c, i) => { const d = j.durations[0][i + 1]; if (d != null) o[c.id] = d; });
    return o;
  } catch { trafficStatus = { ok: false, err: 'Traffic data offline' }; return null; }
}
