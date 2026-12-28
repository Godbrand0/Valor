'use client';
/**
 * The map: a minimap in the top-left corner of the HUD and a full-screen map behind
 * it (Tab, or tap the minimap).
 *
 * - The minimap turns with you (or stays north-up), shows the land round you (fields,
 *   roads, streets, buildings, containers, trees), you, the objective, your pins, any
 *   armor plates lying close by, and enemies that are awake and near.
 * - It's EDITABLE: the ✎ button puts it in edit mode. Drag it anywhere, pull the
 *   corner to resize it, zoom in and out, switch north-up / heading-up. All of that
 *   is saved on this device.
 * - On the full map, tap (click) anywhere to drop a waypoint pin, tap a pin to lift
 *   it; drag to pan, scroll or pinch to zoom. Pins show on the minimap and stand in
 *   the world as beams of light (scene: PinBeacons).
 *
 * The game and the map talk through a plain mutable `MapBus` (no React state per
 * frame): the scene writes where you are each frame, the map reads it on its own
 * animation frame, and pins go the other way.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CoverBox } from '../fps/FpsSim';
import { planOf, structureFootprint, type StructureSpec } from '../fps/structures';
import type { TownLayout, Rect } from '../fps/town';
import type { FarmLayout } from '../fps/farm';
import type { PortLayout } from '../fps/port';

export interface MapPin { id: number; x: number; z: number }
export interface MapBus {
  x: number; z: number;
  /** View yaw (radians): forward is (−sin yaw, −cos yaw). */
  yaw: number;
  /** Enemies the map may show (awake and near): written by the scene. */
  enemies: { x: number; z: number }[];
  mates: { x: number; z: number }[];
  objective: [number, number] | null;
  plates: { x: number; z: number }[];
  pins: MapPin[];
}
export const newMapBus = (): MapBus => ({ x: 0, z: 0, yaw: 0, enemies: [], mates: [], objective: null, plates: [], pins: [] });
export const MAX_PINS = 5;

export interface MapSource {
  bounds: Rect;
  field?: { path: readonly [number, number][]; road?: { z: number; width: number; toX?: number }; sea?: 'east' };
  structures?: readonly StructureSpec[];
  cover: readonly CoverBox[];
  town?: TownLayout;
  farm?: FarmLayout;
  port?: PortLayout;
}

interface Settings { x: number; y: number; size: number; zoom: number; rotate: boolean }
const KEY = 'valor_minimap_v1';
const defaults = (touch: boolean): Settings => (touch
  ? { x: 58, y: 8, size: 104, zoom: 55, rotate: true }
  : { x: 78, y: 14, size: 172, zoom: 60, rotate: true });
const ZOOMS = [30, 45, 60, 90, 130];
function loadSettings(touch: boolean): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults(touch), ...JSON.parse(raw) };
  } catch { /* private mode: defaults */ }
  return defaults(touch);
}
function saveSettings(s: Settings) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } }

// ── The background: the whole map painted once onto a canvas ──
const PX = 2;          // canvas pixels per metre
const MARGIN = 36;     // metres painted past the map's edge (the hills / the sea)
interface MapImage { canvas: HTMLCanvasElement; minX: number; minZ: number; labels: { text: string; x: number; z: number }[] }

const TREE = new Set(['tree', 'planter']);
function paintMap(src: MapSource): MapImage {
  const b = src.bounds;
  const minX = b.minX - MARGIN, minZ = b.minZ - MARGIN;
  const W = Math.ceil((b.maxX - b.minX + MARGIN * 2) * PX), H = Math.ceil((b.maxZ - b.minZ + MARGIN * 2) * PX);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d')!;
  const X = (x: number) => (x - minX) * PX, Z = (z: number) => (z - minZ) * PX;
  const rect = (r: Rect, fill: string) => { g.fillStyle = fill; g.fillRect(X(r.minX), Z(r.minZ), (r.maxX - r.minX) * PX, (r.maxZ - r.minZ) * PX); };
  const box = (c: { x: number; z: number; w: number; d: number }, fill: string, grow = 0) => {
    g.fillStyle = fill;
    g.fillRect(X(c.x - c.w / 2 - grow), Z(c.z - c.d / 2 - grow), (c.w + grow * 2) * PX, (c.d + grow * 2) * PX);
  };
  // Hills round the edge, grass inside, sea past a coast.
  g.fillStyle = '#3f5a30'; g.fillRect(0, 0, W, H);
  rect(b, '#6a8a43');
  // A little texture so the grass isn't one flat colour.
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < (W * H) / 900; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgba(40,70,20,.10)' : 'rgba(170,190,90,.08)';
    const r = 4 + rnd() * 14;
    g.beginPath(); g.arc(rnd() * W, rnd() * H, r, 0, Math.PI * 2); g.fill();
  }
  if (src.field?.sea === 'east') { g.fillStyle = '#2b5a6e'; g.fillRect(X(b.maxX), 0, W - X(b.maxX), H); }
  const f = src.field;
  if (f?.path.length) {
    g.strokeStyle = '#a3845a'; g.lineWidth = 2.2 * PX; g.lineJoin = g.lineCap = 'round';
    g.beginPath(); f.path.forEach(([x, z], i) => (i ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z)))); g.stroke();
  }
  if (f?.road) {
    const x1 = f.road.toX ?? b.maxX + MARGIN;
    rect({ minX: b.minX - MARGIN, maxX: x1, minZ: f.road.z - f.road.width / 2, maxZ: f.road.z + f.road.width / 2 }, '#3b3d40');
    g.strokeStyle = '#c9a63a'; g.lineWidth = 1; g.setLineDash([6, 6]);
    g.beginPath(); g.moveTo(X(b.minX - MARGIN), Z(f.road.z)); g.lineTo(X(x1), Z(f.road.z)); g.stroke(); g.setLineDash([]);
  }
  if (src.farm) {
    const fm = src.farm;
    rect(fm.yard, '#8a6c4a');
    for (const fl of fm.fields) {
      rect(fl.rect, fl.crop === 'wheat' ? '#c7ab5a' : fl.crop === 'stubble' ? '#b29f68' : '#5d8a40');
      g.fillStyle = 'rgba(60,40,20,.18)';
      const r = fl.rect;
      if (fl.alongX) for (let z = r.minZ; z < r.maxZ; z += 1.2) g.fillRect(X(r.minX), Z(z), (r.maxX - r.minX) * PX, 1);
      else for (let x = r.minX; x < r.maxX; x += 1.4) g.fillRect(X(x), Z(r.minZ), 1, (r.maxZ - r.minZ) * PX);
    }
    for (const t of fm.tracks) rect(t, '#9b9485');
  }
  if (src.town) {
    for (const r of src.town.sidewalks) rect(r, '#aaa69d');
    for (const l of src.town.lots) rect(l.rect, '#46484b');
    for (const r of src.town.streets) rect(r, '#706b64');
  }
  if (src.port) {
    rect(src.port.apron, '#a9a69f');
    rect(src.port.lane, '#5a5d61');
  }
  // Solid things, from the colliders: trees as canopies, the rest as footprints.
  const paint = src.port ? new Map(src.port.stacks.map((s) => [`${s.x},${s.z}`, s])) : null;
  const CPAINT = ['#9b3a2b', '#2c5d8a', '#3e7046', '#c2722c', '#7b7f84', '#d8d4c8', '#1f7f86'];
  for (const c of src.cover) {
    if ((c.y0 ?? 0) > 1.2) continue;
    const k = c.kind;
    if (!k || k === 'house' || k === 'cabin') continue;
    if (TREE.has(k)) {
      g.fillStyle = k === 'planter' ? 'rgba(52,96,44,.9)' : 'rgba(38,74,34,.88)';
      g.beginPath(); g.arc(X(c.x), Z(c.z), (k === 'planter' ? 1.6 : 2.2) * PX, 0, Math.PI * 2); g.fill();
    } else if (k === 'container') {
      const st = paint?.get(`${c.x},${c.z}`);
      box(c, st ? CPAINT[st.paint[st.paint.length - 1]] : '#7b7f84');
      g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 1;
      g.strokeRect(X(c.x - c.w / 2), Z(c.z - c.d / 2), c.w * PX, c.d * PX);
    } else if (k === 'silo') {
      g.fillStyle = '#c2c6c9'; g.beginPath(); g.arc(X(c.x), Z(c.z), 2.4 * PX, 0, Math.PI * 2); g.fill();
    } else if (k === 'rock') box(c, '#8d8c86');
    else if (k === 'log') box(c, '#6e5236');
    else if (k === 'car' || k === 'truck' || k === 'tractor' || k === 'forklift') box(c, '#d6d0c0');
    else if (k === 'fence') box(c, '#5e4630', 0.2);
    else if (k === 'bale') box(c, '#d2b566');
    else if (k === 'stair') box(c, '#e0b020');
    else box(c, '#5d6063');
  }
  // Buildings: the roof colour, outlined.
  for (const s of src.structures ?? []) {
    const fp = structureFootprint(s);
    const look = planOf(s).look;
    rect(fp, look?.roof ?? '#8c4a33');
    g.strokeStyle = 'rgba(20,16,12,.7)'; g.lineWidth = 1.5;
    g.strokeRect(X(fp.minX), Z(fp.minZ), (fp.maxX - fp.minX) * PX, (fp.maxZ - fp.minZ) * PX);
  }
  // The map's edge.
  g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 2; g.setLineDash([8, 6]);
  g.strokeRect(X(b.minX), Z(b.minZ), (b.maxX - b.minX) * PX, (b.maxZ - b.minZ) * PX); g.setLineDash([]);

  const mid = (r: Rect): [number, number] => [(r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2];
  const labels: MapImage['labels'] = [];
  if (src.town) { const [x, z] = mid(src.town.area); labels.push({ text: 'TOWN', x, z }); }
  if (src.farm) { const [x, z] = mid(src.farm.area); labels.push({ text: 'FARM', x, z }); }
  if (src.port) labels.push({ text: 'PORT', x: mid(src.port.area)[0], z: src.port.area.minZ + 10 });
  if (f?.sea) labels.push({ text: 'SEA', x: b.maxX + 20, z: (b.minZ + b.maxZ) / 2 });
  return { canvas, minX, minZ, labels };
}

// ── Markers ──
function arrow(g: CanvasRenderingContext2D, x: number, y: number, ang: number, s: number, fill: string) {
  g.save(); g.translate(x, y); g.rotate(ang);
  g.beginPath(); g.moveTo(0, -s); g.lineTo(s * 0.7, s * 0.75); g.lineTo(0, s * 0.35); g.lineTo(-s * 0.7, s * 0.75); g.closePath();
  g.fillStyle = fill; g.fill(); g.lineWidth = 1.5; g.strokeStyle = 'rgba(0,0,0,.8)'; g.stroke();
  g.restore();
}
function pinMark(g: CanvasRenderingContext2D, x: number, y: number, n: number, s: number) {
  g.save(); g.translate(x, y);
  g.beginPath(); g.moveTo(0, -s); g.lineTo(s * 0.75, 0); g.lineTo(0, s); g.lineTo(-s * 0.75, 0); g.closePath();
  g.fillStyle = '#f5c542'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = 'rgba(0,0,0,.85)'; g.stroke();
  g.fillStyle = '#1b1406'; g.font = `800 ${Math.round(s * 1.05)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(n), 0, 0.5);
  g.restore();
}

export function Minimap({ source, bus, isTouch, visible, open, setOpen, onPinsChange }: {
  source: MapSource;
  bus: React.MutableRefObject<MapBus>;
  isTouch: boolean;
  /** Hidden under menus. */
  visible: boolean;
  open: boolean;
  setOpen: (v: boolean) => void;
  onPinsChange?: () => void;
}) {
  const img = useMemo(() => (typeof document === 'undefined' ? null : paintMap(source)), [source]);
  const [st, setSt] = useState<Settings>(() => (typeof window === 'undefined' ? defaults(isTouch) : loadSettings(isTouch)));
  const [editing, setEditing] = useState(false);
  const update = useCallback((patch: Partial<Settings>) => setSt((s) => { const n = { ...s, ...patch }; saveSettings(n); return n; }), []);
  const mini = useRef<HTMLCanvasElement | null>(null);
  const big = useRef<HTMLCanvasElement | null>(null);
  const view = useRef({ scale: 1, cx: 0, cz: 0, fitted: false });
  const nextPin = useRef(1);

  // ── Draw loop (both canvases), ~30 fps ──
  useEffect(() => {
    if (!img) return;
    let raf = 0, last = 0;
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < 33) return;
      last = t;
      const B = bus.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      // Minimap.
      const c = mini.current;
      if (c && visible && !open) {
        const S = st.size;
        if (c.width !== Math.round(S * dpr)) { c.width = Math.round(S * dpr); c.height = Math.round(S * dpr); }
        const g = c.getContext('2d')!;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, S, S);
        g.save();
        g.beginPath(); g.roundRect(0, 0, S, S, 12); g.clip();
        g.fillStyle = '#25331f'; g.fillRect(0, 0, S, S);
        const k = S / (2 * st.zoom);                        // px per metre
        const rot = st.rotate ? B.yaw : 0;
        g.save();
        g.translate(S / 2, S / 2); g.rotate(rot); g.scale(k / PX, k / PX);
        g.translate(-(B.x - img.minX) * PX, -(B.z - img.minZ) * PX);
        g.imageSmoothingEnabled = true;
        g.drawImage(img.canvas, 0, 0);
        g.restore();
        const cs = Math.cos(rot), sn = Math.sin(rot);
        const to = (x: number, z: number) => { const dx = (x - B.x) * k, dz = (z - B.z) * k; return [S / 2 + dx * cs - dz * sn, S / 2 + dx * sn + dz * cs] as const; };
        const edge = (p: readonly [number, number], m = 9) => [Math.max(m, Math.min(S - m, p[0])), Math.max(m, Math.min(S - m, p[1]))] as const;
        // Plates close by (blue), enemies awake (red), mates (blue arrows).
        for (const p of B.plates) { const [x, y] = to(p.x, p.z); if (x > 0 && x < S && y > 0 && y < S) { g.fillStyle = '#5fb4ff'; g.strokeStyle = '#06121f'; g.lineWidth = 1; g.beginPath(); g.roundRect(x - 3, y - 3.5, 6, 7, 1.5); g.fill(); g.stroke(); } }
        for (const e of B.enemies) { const [x, y] = to(e.x, e.z); if (x > 2 && x < S - 2 && y > 2 && y < S - 2) { g.fillStyle = '#ff4a3a'; g.beginPath(); g.arc(x, y, 3.4, 0, Math.PI * 2); g.fill(); g.strokeStyle = 'rgba(0,0,0,.7)'; g.stroke(); } }
        for (const m of B.mates) { const [x, y] = to(m.x, m.z); g.fillStyle = '#58b7ff'; g.beginPath(); g.arc(x, y, 3.4, 0, Math.PI * 2); g.fill(); }
        if (B.objective) { const [x, y] = edge(to(B.objective[0], B.objective[1])); g.fillStyle = '#37d0e0'; g.strokeStyle = '#04161a'; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, 5, 0, Math.PI * 2); g.fill(); g.stroke(); }
        B.pins.forEach((p, i) => { const [x, y] = edge(to(p.x, p.z)); pinMark(g, x, y, i + 1, 7); });
        // You.
        arrow(g, S / 2, S / 2, st.rotate ? 0 : -B.yaw, 7, '#ffffff');
        // North on the rim when the map turns.
        if (st.rotate) {
          // World north (0, −1) after the map's turn.
          const r = S / 2 - 9, px = S / 2 + Math.sin(rot) * r, py = S / 2 - Math.cos(rot) * r;
          g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.arc(px, py, 7, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#ffd35c'; g.font = '800 9px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('N', px, py + 0.5);
        }
        g.restore();
        g.strokeStyle = editing ? '#f5c542' : 'rgba(255,255,255,.28)'; g.lineWidth = editing ? 2 : 1;
        if (editing) g.setLineDash([5, 4]);
        g.beginPath(); g.roundRect(0.5, 0.5, S - 1, S - 1, 12); g.stroke(); g.setLineDash([]);
      }
      // Full map.
      const bc = big.current;
      if (bc && open) {
        const Wc = bc.clientWidth, Hc = bc.clientHeight;
        if (bc.width !== Math.round(Wc * dpr) || bc.height !== Math.round(Hc * dpr)) { bc.width = Math.round(Wc * dpr); bc.height = Math.round(Hc * dpr); }
        const g = bc.getContext('2d')!;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#0c1214'; g.fillRect(0, 0, Wc, Hc);
        const v = view.current;
        const fit = Math.min(Wc / (img.canvas.width / PX), Hc / (img.canvas.height / PX));
        if (!v.fitted) { v.scale = 1; v.cx = B.x; v.cz = B.z; v.fitted = true; }
        const k = fit * v.scale;
        g.save();
        g.translate(Wc / 2, Hc / 2); g.scale(k / PX, k / PX);
        g.translate(-(v.cx - img.minX) * PX, -(v.cz - img.minZ) * PX);
        g.drawImage(img.canvas, 0, 0);
        g.restore();
        const to = (x: number, z: number) => [Wc / 2 + (x - v.cx) * k, Hc / 2 + (z - v.cz) * k] as const;
        g.font = '800 13px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        for (const l of img.labels) { const [x, y] = to(l.x, l.z); g.fillStyle = 'rgba(0,0,0,.55)'; g.fillText(l.text, x + 1, y + 1); g.fillStyle = 'rgba(255,255,255,.85)'; g.fillText(l.text, x, y); }
        for (const p of B.plates) { const [x, y] = to(p.x, p.z); g.fillStyle = '#5fb4ff'; g.beginPath(); g.roundRect(x - 3.5, y - 4, 7, 8, 1.5); g.fill(); }
        for (const e of B.enemies) { const [x, y] = to(e.x, e.z); g.fillStyle = '#ff4a3a'; g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill(); }
        if (B.objective) { const [x, y] = to(B.objective[0], B.objective[1]); g.fillStyle = '#37d0e0'; g.strokeStyle = '#04161a'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill(); g.stroke(); }
        B.pins.forEach((p, i) => {
          const [x, y] = to(p.x, p.z);
          pinMark(g, x, y, i + 1, 10);
          const d = Math.round(Math.hypot(p.x - B.x, p.z - B.z));
          g.font = '700 11px system-ui, sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'left'; g.fillText(`${d} m`, x + 12, y);
        });
        const [px, py] = to(B.x, B.z);
        arrow(g, px, py, -B.yaw, 10, '#ffffff');
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [img, bus, st, open, visible, editing]);

  useEffect(() => { if (open) view.current.fitted = false; }, [open]);

  // ── Full map input: tap to pin / unpin, drag to pan, wheel or pinch to zoom ──
  const ptrs = useRef(new Map<number, { x: number; y: number; sx: number; sy: number }>());
  const pinch = useRef<{ d: number; scale: number } | null>(null);
  const moved = useRef(false);
  const worldAt = (cx: number, cy: number) => {
    const bc = big.current!, r = bc.getBoundingClientRect(), v = view.current;
    const fit = Math.min(r.width / (img!.canvas.width / PX), r.height / (img!.canvas.height / PX)), k = fit * v.scale;
    return { x: v.cx + (cx - r.left - r.width / 2) / k, z: v.cz + (cy - r.top - r.height / 2) / k, k };
  };
  const togglePin = (cx: number, cy: number) => {
    const B = bus.current, w = worldAt(cx, cy);
    const hit = B.pins.findIndex((p) => Math.hypot(p.x - w.x, p.z - w.z) * w.k < 16);
    if (hit >= 0) B.pins = B.pins.filter((_, i) => i !== hit);
    else {
      const b = source.bounds;
      const x = Math.max(b.minX, Math.min(b.maxX, w.x)), z = Math.max(b.minZ, Math.min(b.maxZ, w.z));
      B.pins = [...(B.pins.length >= MAX_PINS ? B.pins.slice(1) : B.pins), { id: nextPin.current++, x, z }];
    }
    onPinsChange?.();
  };
  const onDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
    moved.current = false;
    if (ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), scale: view.current.scale };
    }
  };
  const onMove = (e: React.PointerEvent) => {
    const p = ptrs.current.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (Math.hypot(p.x - p.sx, p.y - p.sy) > 6) moved.current = true;
    if (ptrs.current.size === 2 && pinch.current) {
      const [a, b] = [...ptrs.current.values()];
      view.current.scale = Math.max(0.6, Math.min(8, pinch.current.scale * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.current.d)));
    } else if (moved.current) {
      const { k } = worldAt(e.clientX, e.clientY);
      view.current.cx -= dx / k; view.current.cz -= dy / k;
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const had = ptrs.current.delete(e.pointerId);
    if (ptrs.current.size < 2) pinch.current = null;
    if (had && !moved.current && ptrs.current.size === 0) togglePin(e.clientX, e.clientY);
  };
  const onWheel = (e: React.WheelEvent) => { view.current.scale = Math.max(0.6, Math.min(8, view.current.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15))); };

  // ── Edit mode: drag to move, corner to resize ──
  const drag = useRef<{ mode: 'move' | 'size'; sx: number; sy: number; s0: Settings } | null>(null);
  const editDown = (mode: 'move' | 'size') => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { mode, sx: e.clientX, sy: e.clientY, s0: st };
  };
  const editMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    const vw = window.innerWidth, vh = window.innerHeight;
    if (d.mode === 'move') update({ x: Math.max(4, Math.min(vw - d.s0.size - 4, d.s0.x + dx)), y: Math.max(4, Math.min(vh - d.s0.size - 40, d.s0.y + dy)) });
    else update({ size: Math.round(Math.max(80, Math.min(Math.min(vw, vh) * 0.6, d.s0.size + Math.max(dx, dy)))) });
  };
  const editUp = () => { drag.current = null; };
  const zoomStep = (dir: 1 | -1) => {
    const i = ZOOMS.findIndex((z) => z >= st.zoom);
    update({ zoom: ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i < 0 ? ZOOMS.length - 1 : i) + dir))] });
  };

  if (!img) return null;
  const btn: React.CSSProperties = {
    minWidth: 30, height: 28, padding: '0 8px', borderRadius: 7, border: '1px solid rgba(255,255,255,.22)',
    background: 'rgba(6,10,16,.82)', color: '#e3edf2', fontSize: 12, fontWeight: 700, cursor: 'pointer', pointerEvents: 'auto',
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, touchAction: 'none',
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <>
      {visible && !open && (
        <div
          onMouseDown={stop} onTouchStart={stop}
          style={{ position: 'absolute', left: st.x, top: st.y, width: st.size, zIndex: 21, pointerEvents: 'auto', touchAction: 'none', userSelect: 'none' }}>
          <canvas
            ref={mini}
            onPointerDown={editing ? editDown('move') : undefined}
            onPointerMove={editing ? editMove : undefined}
            onPointerUp={editing ? editUp : undefined}
            onClick={editing ? undefined : () => setOpen(true)}
            title={editing ? 'Drag to move' : 'Open the map (Tab)'}
            style={{ width: st.size, height: st.size, display: 'block', cursor: editing ? 'move' : 'pointer', borderRadius: 12, boxShadow: '0 2px 10px rgba(0,0,0,.45)' }} />
          {!editing && (
            <button onClick={(e) => { e.stopPropagation(); setEditing(true); }} title="Edit the minimap"
              style={{ ...btn, position: 'absolute', right: 4, bottom: 4, minWidth: 22, height: 22, padding: 0, fontSize: 12, opacity: 0.85 }}>✎</button>
          )}
          {editing && (
            <>
              <div onPointerDown={editDown('size')} onPointerMove={editMove} onPointerUp={editUp}
                style={{ position: 'absolute', right: -7, bottom: -7, width: 22, height: 22, borderRadius: 6, background: '#f5c542', border: '2px solid #1b1406', cursor: 'nwse-resize', touchAction: 'none' }} />
              <div style={{ position: 'absolute', left: 0, top: st.size + 8, display: 'flex', flexWrap: 'wrap', gap: 5, width: Math.max(st.size, 190) }}>
                <button style={btn} onClick={() => zoomStep(-1)} title="Zoom in">＋</button>
                <button style={btn} onClick={() => zoomStep(1)} title="Zoom out">－</button>
                <button style={btn} onClick={() => update({ rotate: !st.rotate })} title="North-up or heading-up">{st.rotate ? 'HEADING' : 'NORTH'}</button>
                <button style={btn} onClick={() => { const d = defaults(isTouch); update(d); }} title="Back to default">RESET</button>
                <button style={{ ...btn, borderColor: '#f5c542', color: '#f5c542' }} onClick={() => setEditing(false)}>DONE</button>
              </div>
            </>
          )}
        </div>
      )}
      {open && (
        <div onMouseDown={stop} onTouchStart={stop} style={{ position: 'absolute', inset: 0, zIndex: 45, background: 'rgba(3,6,10,.86)', pointerEvents: 'auto', touchAction: 'none', userSelect: 'none', fontFamily: 'system-ui, sans-serif' }}>
          <canvas ref={big}
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={onWheel}
            style={{ position: 'absolute', inset: isTouch ? '44px 8px 8px 8px' : '56px 24px 24px 24px', width: isTouch ? 'calc(100% - 16px)' : 'calc(100% - 48px)', height: isTouch ? 'calc(100% - 52px)' : 'calc(100% - 80px)', borderRadius: 10, cursor: 'crosshair' }} />
          <div style={{ position: 'absolute', left: isTouch ? 8 : 24, right: isTouch ? 8 : 24, top: isTouch ? 6 : 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ color: '#e3edf2', fontWeight: 800, letterSpacing: 2, fontSize: isTouch ? 12 : 14, marginRight: 6 }}>MAP</span>
            <span style={{ color: '#9fb1bb', fontSize: isTouch ? 10 : 12, marginRight: 'auto' }}>{isTouch ? 'tap: pin · drag: pan · pinch: zoom' : 'click: drop / lift a pin · drag: pan · wheel: zoom'}</span>
            <button style={btn} onClick={() => { view.current.scale = Math.min(8, view.current.scale * 1.4); }}>＋</button>
            <button style={btn} onClick={() => { view.current.scale = Math.max(0.6, view.current.scale / 1.4); }}>－</button>
            <button style={btn} onClick={() => { const B = bus.current; view.current.cx = B.x; view.current.cz = B.z; }}>ME</button>
            <button style={btn} onClick={() => { bus.current.pins = []; onPinsChange?.(); }}>CLEAR PINS</button>
            <button style={btn} onClick={() => { setOpen(false); setEditing(true); }}>EDIT MINIMAP</button>
            <button style={{ ...btn, borderColor: '#37d0e0', color: '#37d0e0' }} onClick={() => setOpen(false)}>{isTouch ? 'CLOSE' : 'CLOSE (TAB)'}</button>
          </div>
        </div>
      )}
    </>
  );
}
