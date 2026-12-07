import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { placesStore, prefsStore, useStore, type Place } from '../store/store';

const label = (p?: Place | null) => (p ? p.label || p.lat.toFixed(5) + ', ' + p.lon.toFixed(5) : 'Not set');

export function PlacesScreen({ onBack, onEdit, msg }: { onBack: () => void; onEdit: (k: 'home' | 'work') => void; msg?: string }) {
  const places = useStore(placesStore);
  return (
    <section className="scr">
      <header className="top"><button className="link back" onClick={onBack}>‹ Back</button><span className="mark">PLACES</span><span /></header>
      <div className="list">
        <button className="row glass place" onClick={() => onEdit('home')}><em>Home</em><b>{label(places.home)}</b><span>Change</span></button>
        <button className="row glass place" onClick={() => onEdit('work')}><em>Work</em><b>{label(places.work)}</b><span>Change</span></button>
        <p className="hint">{msg || 'Search an address or drop a pin. You can set both from anywhere.'}</p>
      </div>
    </section>
  );
}

async function geocode(q: string, token: string): Promise<{ lat: number; lon: number; label: string }[] | null> {
  try {
    if (token) {
      const r = await fetch('https://api.mapbox.com/geocoding/v5/mapbox.places/' + encodeURIComponent(q) + '.json?access_token=' + token + '&proximity=-114.07,51.0&country=ca&limit=5');
      const j = await r.json();
      return (j.features || []).map((f: any) => ({ lat: f.center[1], lon: f.center[0], label: f.place_name.replace(/, Canada$/, '') }));
    }
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=ca&viewbox=-114.32,51.21,-113.86,50.84&q=' + encodeURIComponent(q));
    const j = await r.json();
    return j.map((x: any) => ({ lat: +x.lat, lon: +x.lon, label: x.display_name.split(', ').slice(0, 4).join(', ') }));
  } catch { return null; }
}
async function reverse(lat: number, lon: number) {
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/reverse?format=json&zoom=18&lat=' + lat + '&lon=' + lon);
    const a = (await r.json()).address || {};
    return [[a.house_number, a.road].filter(Boolean).join(' '), a.neighbourhood || a.suburb].filter(Boolean).join(', ') || null;
  } catch { return null; }
}

export function PlaceEditor({ which, onDone }: { which: 'home' | 'work'; onDone: (saved: boolean) => void }) {
  const places = placesStore.get();
  const [cur, setCur] = useState<Place | null>(places[which] ? { ...places[which]! } : null);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ lat: number; lon: number; label: string }[] | string | null>(null);
  const [note, setNote] = useState(cur ? label(cur) : 'Search, drop a pin, or use where you are.');
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pin = useRef<L.Marker | null>(null);
  const curRef = useRef(cur); curRef.current = cur;

  const set = (lat: number, lon: number, lbl: string | null, rev: boolean) => {
    const p = { lat, lon, label: lbl }; setCur(p); setNote(lbl || 'Pinned at ' + lat.toFixed(5) + ', ' + lon.toFixed(5));
    placePin(lat, lon); map.current?.panTo([lat, lon]);
    if (!lbl && rev) reverse(lat, lon).then((n) => { if (n && curRef.current?.lat === lat) { setCur({ lat, lon, label: n }); setNote(n); } });
  };
  const placePin = (lat: number, lon: number) => {
    if (!map.current) return;
    if (!pin.current) {
      pin.current = L.marker([lat, lon], { draggable: true, icon: L.divIcon({ className: 'cwPin', html: '<i></i>', iconSize: [28, 40], iconAnchor: [14, 38] }) }).addTo(map.current);
      pin.current.on('dragend', () => { const ll = pin.current!.getLatLng(); set(ll.lat, ll.lng, null, true); });
    } else pin.current.setLatLng([lat, lon]);
  };
  useEffect(() => {
    const c = cur || places.work || places.home || { lat: 51.0013, lon: -114.0652 };
    const m = L.map(mapEl.current!, { zoomControl: false }).setView([c.lat, c.lon], 16);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', { maxZoom: 19, subdomains: 'abcd', attribution: '© OpenStreetMap contributors © CARTO' }).addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => set(e.latlng.lat, e.latlng.lng, null, true));
    map.current = m;
    if (cur) placePin(cur.lat, cur.lon);
    return () => { m.remove(); map.current = null; pin.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const search = async () => {
    const s = q.trim(); if (!s) return;
    const m = s.match(/(-?\d{2}\.\d+)\s*,\s*(-?\d{2,3}\.\d+)/); if (m) return set(+m[1], +m[2], null, true);
    setResults('Searching…');
    const r = await geocode(/calgary/i.test(s) ? s : s + ', Calgary', prefsStore.get().mbToken);
    setResults(r == null ? 'Search is not reachable right now. Drop a pin instead.' : !r.length ? 'No match. Try the street and number, or drop a pin.' : r);
  };
  const here = () => {
    setNote('Finding you…');
    try { navigator.geolocation.getCurrentPosition((p) => set(p.coords.latitude, p.coords.longitude, null, true), () => setNote('Location is blocked for this site.'), { enableHighAccuracy: true, timeout: 15000 }); }
    catch { setNote('No location on this device.'); }
  };
  const save = () => { if (!cur) return setNote('Pick a spot first.'); placesStore.set({ [which]: cur }); onDone(true); };

  return (
    <section className="scr">
      <header className="top"><button className="link back" onClick={() => onDone(false)}>‹ Places</button><span className="mark">{which.toUpperCase()}</span><span /></header>
      <form className="peSearch glass" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input type="search" placeholder="Search an address" autoComplete="street-address" enterKeyHint="search" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit">Search</button>
      </form>
      <div className="peRes">
        {typeof results === 'string' ? <p className="hint">{results}</p> : results?.map((x) => (
          <button key={x.lat + ',' + x.lon} className="resRow" onClick={() => { setResults(null); set(x.lat, x.lon, x.label, false); }}>{x.label}</button>
        ))}
      </div>
      <div className="peMapWrap glass"><div id="peMap" ref={mapEl} /><p className="peTip">Drag the pin, or tap the map to move it.</p></div>
      <p className="hint">{note}</p>
      <div className="peBtns"><button className="ghostBtn" onClick={here}>Use where I am now</button><button className="primary" onClick={save}>Save</button></div>
    </section>
  );
}
