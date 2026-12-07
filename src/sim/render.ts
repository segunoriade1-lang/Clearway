import { CROSSINGS } from '../engine/core';
import { ADJ, N, ROADS, SIG, STOP, TRK, axisOf, segT, type RoadType, type World, type Pt } from './world';

/* Canvas drawing for the drive simulator. Pure: give it the world and a view, it paints. */

export interface View { follow: boolean; insetTop: number; insetBottom: number; halo: 'clear' | 'train' | 'tight' | 'none' }
const C = { road: '#FFFFFF', roadEdge: '#C3CAD2', lane: 'rgba(7,9,12,.16)', med: '#9AA3AD', amber: '#07090C', go: '#00C853', stop: '#FF2E12', ink: '#07090C', mute: '#6E7884', train: '#E1251B' };

export class Painter {
  private cx: CanvasRenderingContext2D;
  private W = 0; private H = 0; private sc = 1; private ox = 0; private oy = 0; private camX = 0; private camY = 0;
  constructor(private cv: HTMLCanvasElement) { this.cx = cv.getContext('2d')!; }

  fit() {
    const r = this.cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = r.width; this.H = r.height; this.cv.width = this.W * dpr; this.cv.height = this.H * dpr; this.cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  private view(w: World, v: View) {
    if (Math.abs(this.cv.clientWidth - this.W) > 1 || Math.abs(this.cv.clientHeight - this.H) > 1) this.fit();
    const narrow = this.W < 760;
    const bh = Math.max(120, this.H - v.insetTop - v.insetBottom), cy = v.insetTop + bh / 2;
    const bx = [-100, 1280], by = [-680, 990];
    let s = Math.min(this.W / (bx[1] - bx[0]), bh / (by[1] - by[0])) * 0.94; let mx = (bx[0] + bx[1]) / 2, my = (by[0] + by[1]) / 2;
    if (v.follow && w.me) { const p = w.pose(w.me, w.me.s); s *= narrow ? 3 : 4.5; this.camX += (p.x - this.camX) * 0.08; this.camY += (p.y - this.camY) * 0.08; mx = this.camX; my = this.camY; }
    else { this.camX = mx; this.camY = my; }
    this.sc = s; this.ox = this.W / 2 - mx * s; this.oy = cy + my * s;
  }
  private SX = (x: number) => this.ox + x * this.sc;
  private SY = (y: number) => this.oy - y * this.sc;

  draw(w: World, trail: Pt[], v: View) {
    this.view(w, v);
    const g = this.cx, SX = this.SX, SY = this.SY, sc = this.sc, W = this.W, H = this.H;
    g.clearRect(0, 0, W, H);
    // grid
    g.strokeStyle = 'rgba(7,9,12,.045)'; g.lineWidth = 1; const st = 100 * sc;
    if (st > 14) {
      for (let x = ((this.ox % st) + st) % st; x < W; x += st) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
      for (let y = ((this.oy % st) + st) % st; y < H; y += st) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    }
    // roads
    const rw = (n: RoadType | '') => (n === 'mac' ? Math.max(24, 30 * sc) : n === 'loc' ? Math.max(10, 10 * sc) : Math.max(13, 14 * sc));
    ROADS.forEach((rd) => {
      const mac = rd.t === 'mac'; g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath(); rd.n.forEach((k, i) => { const p = N[k]; i ? g.lineTo(SX(p.x), SY(p.y)) : g.moveTo(SX(p.x), SY(p.y)); });
      g.strokeStyle = C.roadEdge; g.lineWidth = rw(rd.t) + 3; g.stroke(); g.strokeStyle = C.road; g.lineWidth = rw(rd.t); g.stroke();
      g.setLineDash(mac ? [] : [6, 8]); g.strokeStyle = mac ? C.med : C.lane; g.lineWidth = mac ? 1.6 : 1; g.stroke(); g.setLineDash([]);
    });
    // tracks
    {
      const pts = [TRK.n, TRK.a, TRK.b, TRK.c, TRK.s];
      const path = () => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(SX(p.x), SY(p.y)) : g.moveTo(SX(p.x), SY(p.y)))); };
      const bw = Math.max(16, 10 * sc); path(); g.strokeStyle = '#C9C2B8'; g.lineWidth = bw; g.stroke();
      g.setLineDash([1.6, 5]); path(); g.strokeStyle = 'rgba(90,80,70,.4)'; g.lineWidth = bw * 0.62; g.stroke(); g.setLineDash([]);
      const ux = pts[0].x - pts[4].x, uy = pts[0].y - pts[4].y, L = Math.hypot(ux, uy), nx = uy / L, ny = -ux / L, o = bw * 0.2;
      [-1, 1].forEach((k) => { g.beginPath(); pts.forEach((p, i) => { const x = SX(p.x) + k * o * nx, y = SY(p.y) - k * o * ny; i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.strokeStyle = '#4E473F'; g.lineWidth = 1.4; g.stroke(); });
    }
    // crossings + gates
    const t = w.t;
    CROSSINGS.forEach((c) => {
      const p = N['X' + c.id], down = w.gateDown(c.id, t); const x = SX(p.x), y = SY(p.y), h = rw('') / 2 + 5;
      g.fillStyle = 'rgba(7,9,12,.06)'; g.fillRect(x - 9, y - h, 18, h * 2);
      ([[-1, 1], [1, -1]] as const).forEach(([sx, sy]) => {
        const gx = x + sx * 13, gy = y + sy * (h + 2); g.strokeStyle = down ? C.stop : 'rgba(7,9,12,.4)'; g.lineWidth = 2.4; g.beginPath(); g.moveTo(gx, gy);
        if (down) g.lineTo(gx, gy - sy * (h + 2)); else g.lineTo(gx + sx * 10, gy + sy * 6); g.stroke();
        if (down && Math.floor(performance.now() / 350) % 2 === (sx > 0 ? 0 : 1)) { g.save(); g.shadowColor = C.stop; g.shadowBlur = 14; g.fillStyle = C.stop; g.beginPath(); g.arc(gx, gy, 3.2, 0, 7); g.fill(); g.restore(); }
        else { g.fillStyle = '#E2CFCB'; g.beginPath(); g.arc(gx, gy, 2.6, 0, 7); g.fill(); }
      });
    });
    // signals and stop signs
    const col = { G: C.go, A: C.amber, R: C.stop };
    const ctl = (n: string, fn: (ax: 'NS' | 'EW', x: number, y: number) => void) => {
      const p = N[n];
      ADJ[n].forEach((m) => {
        const q = N[m], L = Math.hypot(p.x - q.x, p.y - q.y), hx = (p.x - q.x) / L, hy = -(p.y - q.y) / L, ax = axisOf(q, p);
        const half = n[0] === 'M' && ax === 'EW' ? rw('mac') / 2 : rw('') / 2, side = n[0] === 'M' && ax === 'NS' ? rw('mac') / 2 : rw('') / 2;
        fn(ax, SX(p.x) - hx * (half + 5) - hy * (side + 5), SY(p.y) - hy * (half + 5) + hx * (side + 5));
      });
    };
    for (const n in SIG) ctl(n, (ax, x, y) => { const s = w.sigState(n, ax, t); g.fillStyle = '#07090C'; g.beginPath(); g.arc(x, y, 4.8, 0, 7); g.fill(); g.save(); g.shadowColor = col[s]; g.shadowBlur = 8; g.fillStyle = col[s]; g.beginPath(); g.arc(x, y, 3.1, 0, 7); g.fill(); g.restore(); });
    for (const n in STOP) ctl(n, (ax, x, y) => { if (ax === STOP[n]) oct(g, x, y, 4.6); });
    // trains
    w.trains.forEach((tr) => {
      const ts = tr.t['58'] + tr.late; if (Math.abs(t - ts) > 150) return;
      const a = w.trainPos(tr, t), b = w.trainPos(tr, t - 5.5);
      const L = Math.hypot(a.x - b.x, a.y - b.y) || 1, ux = (a.x - b.x) / L, uy = (a.y - b.y) / L, len = Math.max(75, 46 / sc);
      const off = ((tr.dir === 'N' ? 1 : -1) * Math.max(2.2, 1.6 * sc)) / sc;
      const hx = a.x + uy * off, hy = a.y - ux * off, tx = hx - ux * len, ty = hy - uy * len;
      if (Math.max(hy, ty) > TRK.n.y + 5 || Math.min(hy, ty) < TRK.s.y - 5) return; g.lineCap = 'round';
      g.save(); g.shadowColor = 'rgba(225,37,27,.35)'; g.shadowBlur = 10; g.strokeStyle = C.train; g.lineWidth = Math.max(9, 3.2 * sc); g.beginPath(); g.moveTo(SX(tx), SY(ty)); g.lineTo(SX(hx), SY(hy)); g.stroke(); g.restore();
      g.setLineDash([Math.max(8, 22 * sc), 2.5]); g.strokeStyle = 'rgba(255,244,230,.85)'; g.lineWidth = 2; g.beginPath(); g.moveTo(SX(tx), SY(ty)); g.lineTo(SX(hx), SY(hy)); g.stroke(); g.setLineDash([]);
      g.fillStyle = '#07090C'; g.beginPath(); g.arc(SX(hx), SY(hy), 2.2, 0, 7); g.fill();
    });
    // trail
    if (w.me) { g.lineCap = 'round'; for (let i = 1; i < trail.length; i++) { const a = trail[i - 1], b = trail[i]; g.strokeStyle = 'rgba(7,9,12,' + (i / trail.length) * 0.45 + ')'; g.lineWidth = 3; g.beginPath(); g.moveTo(SX(a.x), SY(a.y)); g.lineTo(SX(b.x), SY(b.y)); g.stroke(); } }
    // vehicles
    const hues = ['#9AA4B0', '#7D8794', '#B3BBC4', '#5F6975'];
    w.V.forEach((veh) => {
      const p = w.pose(veh, veh.s), st_ = segT(veh.nodes[p.i - 1], veh.nodes[p.i]), ln = Math.max(w.laneOf(veh, p.i), rw(st_) / 4 / sc);
      const x = SX(p.x + p.hy * ln), y = SY(p.y - p.hx * ln), ang = Math.atan2(-p.hy, p.hx); const l = Math.max(11, veh.len * sc * 1.1), wd = Math.max(5.6, 2 * sc * 1.1);
      g.save(); g.translate(x, y); g.rotate(ang);
      if (veh === w.me) {
        const hc = v.halo === 'clear' ? C.go : v.halo === 'train' || v.halo === 'tight' ? C.stop : '#07090C'; const pul = 0.5 + 0.5 * Math.sin(performance.now() / 260);
        g.globalAlpha = 0.14 + 0.12 * pul; g.fillStyle = hc; g.beginPath(); g.arc(0, 0, l * (1.5 + 0.25 * pul), 0, 7); g.fill(); g.globalAlpha = 1;
        g.strokeStyle = hc; g.lineWidth = 1.5; g.beginPath(); g.arc(0, 0, l * 1.15, 0, 7); g.stroke();
        g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 6; g.fillStyle = '#07090C'; rr(g, -l * 0.8, -wd * 0.8, l * 1.6, wd * 1.6, 3.5); g.fill(); g.shadowBlur = 0;
        g.fillStyle = '#FFFFFF'; g.fillRect(l * 0.2, -wd * 0.5, l * 0.3, wd);
      } else {
        g.fillStyle = hues[veh.hue || 0]; rr(g, -l / 2, -wd / 2, l, wd, 2); g.fill();
        if (veh.v < 0.5 && veh.block) { g.fillStyle = '#FF2E12'; g.fillRect(-l / 2, -wd / 2 + 0.6, 1.4, 1.4); g.fillRect(-l / 2, wd / 2 - 2, 1.4, 1.4); }
      }
      g.restore();
    });
    // Chinook station platforms
    { const y1 = -440, y2 = -525, k = (TRK.s.x - TRK.c.x) / (TRK.s.y - TRK.c.y), xa = TRK.c.x + k * (y1 - TRK.c.y), xb = TRK.c.x + k * (y2 - TRK.c.y); g.strokeStyle = 'rgba(7,9,12,.22)'; g.lineWidth = 4; g.lineCap = 'butt';
      [-1, 1].forEach((o) => { const d = Math.max(14, 11 * sc) * o; g.beginPath(); g.moveTo(SX(xa) + d, SY(y1)); g.lineTo(SX(xb) + d, SY(y2)); g.stroke(); }); }
    // labels
    g.fillStyle = C.mute; g.font = '500 10px "JetBrains Mono",ui-monospace,monospace'; g.textAlign = 'right';
    [['50', 'M50'], ['58', 'M58'], ['61', 'M61']].forEach(([a, n]) => g.fillText(a + ' AVE', SX(N[n].x) - rw('mac') / 2 - 8, SY(N[n].y) + 3.5));
    g.textAlign = 'left'; g.fillText('62 AVE SE', SX(N.C62.x) + rw('ave') / 2 + 6, SY(N.C62.y) - 9);
    const vlab = (s: string, x: number, y: number) => { g.save(); g.translate(SX(x), SY(y)); g.rotate(-Math.PI / 2); g.fillText(s, 0, 0); g.restore(); };
    vlab('CENTRE ST S', N.C61.x - rw('ave') / 2 / sc - 5 / sc, -330); vlab('2 ST SE', N.S2_58.x - rw('loc') / 2 / sc - 5 / sc, -330); vlab('3 ST SE', N.T58.x - rw('loc') / 2 / sc - 5 / sc, 150);
    { const a = N.M50, b = N.MK2, ang = Math.atan2(-(b.y - a.y), b.x - a.x); g.save(); g.translate(SX((a.x + b.x) / 2) - rw('mac') / 2 - 6, SY((a.y + b.y) / 2)); g.rotate(ang + Math.PI); g.textAlign = 'center'; g.fillText('MACLEOD TRAIL', 0, 0); g.restore(); }
    g.textAlign = 'left'; g.fillText('CHINOOK STN', SX(TRK.c.x) + Math.max(22, 14 * sc), SY(-482) + 3);
    g.textAlign = 'center'; g.fillStyle = C.ink; g.fillText('▲ DOWNTOWN / HOME', SX(N.MN.x), SY(N.MN.y) - 14);
    const wp = N.W; g.save(); g.fillStyle = C.ink; g.beginPath(); g.moveTo(SX(wp.x), SY(wp.y) - 4); g.arc(SX(wp.x), SY(wp.y) - 13, 6, Math.PI * 0.75, Math.PI * 2.25); g.closePath(); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(SX(wp.x), SY(wp.y) - 13, 2.4, 0, 7); g.fill(); g.restore();
    g.fillStyle = C.ink; g.textAlign = 'left'; g.fillText('WORK', SX(wp.x) + 9, SY(wp.y) - 10);
    g.fillStyle = C.mute; g.fillText('CTRAIN · RED LINE', SX(TRK.n.x) + 12, SY(940));
  }
}
function rr(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function oct(g: CanvasRenderingContext2D, x: number, y: number, r: number) { g.beginPath(); for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + (i * Math.PI) / 4; g.lineTo(x + r * Math.cos(a), y + r * Math.sin(a)); } g.closePath(); g.fillStyle = '#D8303F'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke(); }
