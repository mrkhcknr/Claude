import type { SideSeats, Column, Opening, Project, RoomElement, Table, Wall, Zone } from './types';

export type Pt = { x: number; y: number };

/** Distance from table edge to chair centre, and chair "depth" incl. someone sitting. */
export const CHAIR_OFFSET = 1.1;
export const CHAIR_R = 0.75;
export const CHAIR_DEPTH = 1.9;

const rad = (deg: number) => (deg * Math.PI) / 180;

export function rotate(p: Pt, deg: number): Pt {
  const r = rad(deg),
    c = Math.cos(r),
    s = Math.sin(r);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

export const toWorld = (t: { x: number; y: number; rotation: number }, p: Pt): Pt => {
  const r = rotate(p, t.rotation);
  return { x: r.x + t.x, y: r.y + t.y };
};

export const isCircular = (t: Table) => t.shape !== 'head';

/** How seats split across the sides of a rectangular table. */
export function rectSides(t: Table): SideSeats {
  if (t.shape === 'head') return { top: t.seats, right: 0, bottom: 0, left: 0 };
  if (t.sideSeats && hasSides(t)) return { ...t.sideSeats };
  const n = t.seats;
  let endEach = 0;
  if (t.ends && n >= 3) endEach = n >= 10 && t.h >= 4 ? 2 : 1;
  // chairs on one short end only
  if (t.ends && t.endSide && n >= 2) {
    const e = Math.min(endEach || 1, n - 1);
    const rem = n - e;
    return { top: Math.ceil(rem / 2), right: t.endSide === 'right' ? e : 0, bottom: Math.floor(rem / 2), left: t.endSide === 'left' ? e : 0 };
  }
  if (n === 3 && t.ends) return { top: 1, right: 1, bottom: 0, left: 1 };
  const rem = n - endEach * 2;
  return { top: Math.ceil(rem / 2), right: endEach, bottom: Math.floor(rem / 2), left: endEach };
}

/** Tables whose chairs can be set side by side (rectangles and squares). */
export const hasSides = (t: Pick<Table, 'shape'>) => t.shape === 'rect' || t.shape === 'square';
export const SIDE_ORDER = ['top', 'right', 'bottom', 'left'] as const;
export type Side = (typeof SIDE_ORDER)[number];
export const sideTotal = (s: SideSeats) => s.top + s.right + s.bottom + s.left;

/** Which screen direction each of the table's own sides faces, at its rotation (snapped to 90°). */
export function screenSides(t: Pick<Table, 'rotation'>): Record<Side, Side> {
  const q = ((Math.round(t.rotation / 90) % 4) + 4) % 4;
  const out = {} as Record<Side, Side>;
  SIDE_ORDER.forEach((s, i) => (out[s] = SIDE_ORDER[(i + q) % 4]));
  return out;
}

/**
 * Move seated guests to a new chair layout without changing which side they sit on: the k-th chair on
 * a side keeps its guest; guests whose chair went away take a free chair on the same side, then any
 * free chair at the table. Anyone left over is returned in `lost`.
 */
export function remapSeats(old: (string | null)[], a: SideSeats, b: SideSeats) {
  const list = (s: SideSeats) => SIDE_ORDER.flatMap((side) => Array.from({ length: s[side] }, (_, k) => [side, k] as [Side, number]));
  const la = list(a),
    lb = list(b);
  const at = new Map(lb.map(([side, k], i) => [side + k, i]));
  const next: (string | null)[] = Array(lb.length).fill(null);
  const homeless: [string, Side][] = [];
  old.forEach((g, i) => {
    if (!g) return;
    const slot = la[i];
    const j = slot ? at.get(slot[0] + slot[1]) : undefined;
    if (j !== undefined) next[j] = g;
    else homeless.push([g, slot?.[0] ?? 'top']);
  });
  const lost: string[] = [];
  for (const [g, side] of homeless) {
    let j = lb.findIndex(([sd], i) => sd === side && !next[i]);
    if (j < 0) j = next.findIndex((x) => !x);
    if (j < 0) lost.push(g);
    else next[j] = g;
  }
  return { next, lost };
}

/** Where a table's short end points on screen, given its rotation: "Left", "Right", "Top" or "Bottom". */
export function endLabel(t: Table, side: 'left' | 'right') {
  const a = (t.rotation * Math.PI) / 180;
  const sx = side === 'left' ? -1 : 1;
  const x = sx * Math.cos(a),
    y = sx * Math.sin(a);
  return Math.abs(x) >= Math.abs(y) ? (x < 0 ? 'Left' : 'Right') : y < 0 ? 'Top' : 'Bottom';
}

/** Seat positions in table-local coordinates, ordered clockwise starting top-left. */
export function seatLocal(t: Table): Pt[] {
  const n = Math.max(0, t.seats);
  const out: Pt[] = [];
  if (t.shape === 'round' || t.shape === 'oval') {
    const a = t.w / 2 + CHAIR_OFFSET;
    const b = (t.shape === 'round' ? t.w : t.h) / 2 + CHAIR_OFFSET;
    for (let i = 0; i < n; i++) {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      out.push({ x: a * Math.cos(ang), y: b * Math.sin(ang) });
    }
    return out;
  }
  const { top, right, bottom, left } = rectSides(t);
  const hw = t.w / 2,
    hh = t.h / 2;
  for (let k = 0; k < top; k++) out.push({ x: -hw + ((k + 0.5) * t.w) / top, y: -hh - CHAIR_OFFSET });
  for (let k = 0; k < right; k++) out.push({ x: hw + CHAIR_OFFSET, y: -hh + ((k + 0.5) * t.h) / right });
  for (let k = 0; k < bottom; k++) out.push({ x: hw - ((k + 0.5) * t.w) / bottom, y: hh + CHAIR_OFFSET });
  for (let k = 0; k < left; k++) out.push({ x: -hw - CHAIR_OFFSET, y: hh - ((k + 0.5) * t.h) / left });
  return out;
}

export const seatWorld = (t: Table) => seatLocal(t).map((p) => toWorld(t, p));

/** Pairs of seat indices that are next to each other. */
/** One chair: which table, which seat, and where it is in the room. */
export interface Slot {
  t: string;
  s: number;
  x: number;
  y: number;
}

export function slotsOf(ts: Table[]): Slot[] {
  return ts.flatMap((t) => seatWorld(t).map((p, s) => ({ t: t.id, s, x: p.x, y: p.y })));
}

/**
 * Pairs of chairs that are truly side by side: same side of a table (or the next table in a
 * pushed-together row), or next to each other around a round table. Corners and ends don't count.
 */
function slotNeighbours(slots: Slot[]): [number, number][] {
  const d = (i: number, j: number) => Math.hypot(slots[i].x - slots[j].x, slots[i].y - slots[j].y);
  let nn = Infinity;
  for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) if (slots[i].t === slots[j].t) nn = Math.min(nn, d(i, j));
  if (!Number.isFinite(nn)) return [];
  const lim = nn * 1.2;
  const out: [number, number][] = [];
  for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) if (d(i, j) <= lim) out.push([i, j]);
  return out;
}

/** Walk side-by-side chairs into runs (a side of a table or row; a whole round table is one ring). */
function slotRuns(slots: Slot[]): { idx: number[]; cyclic: boolean }[] {
  const n = slots.length;
  const adj = Array.from({ length: n }, () => [] as number[]);
  for (const [a, b] of slotNeighbours(slots)) {
    adj[a].push(b);
    adj[b].push(a);
  }
  const seen = new Set<number>();
  const walk = (start: number) => {
    const out = [start];
    seen.add(start);
    let cur = start;
    for (;;) {
      const next = adj[cur].find((x) => !seen.has(x));
      if (next === undefined) break;
      out.push(next);
      seen.add(next);
      cur = next;
    }
    return out;
  };
  const runs: { idx: number[]; cyclic: boolean }[] = [];
  for (let i = 0; i < n; i++) if (!seen.has(i) && adj[i].length <= 1) runs.push({ idx: walk(i), cyclic: false });
  for (let i = 0; i < n; i++) if (!seen.has(i)) runs.push({ idx: walk(i), cyclic: true });
  return runs;
}

export function neighbours(t: Table): [number, number][] {
  return slotNeighbours(slotsOf([t]));
}
export function seatRuns(t: Table): { seats: number[]; cyclic: boolean }[] {
  return slotRuns(slotsOf([t])).map((r) => ({ seats: r.idx, cyclic: r.cyclic }));
}
/** How many two-person pairs these tables can seat side by side. */
export function pairCapacity(ts: Table[]) {
  return slotRuns(slotsOf(ts)).reduce((s, r) => s + Math.floor(r.idx.length / 2), 0);
}

/** Are two chairs (anywhere in the room) side by side? */
export function slotsAdjacent(tables: Table[], a: { t: string; s: number }, b: { t: string; s: number }) {
  const group = joinedGroups(tables).find((g) => g.some((t) => t.id === a.t)) ?? [];
  if (!group.some((t) => t.id === b.t)) return false;
  const slots = slotsOf(group);
  const ia = slots.findIndex((x) => x.t === a.t && x.s === a.s),
    ib = slots.findIndex((x) => x.t === b.t && x.s === b.s);
  return slotNeighbours(slots).some(([i, j]) => (i === ia && j === ib) || (i === ib && j === ia));
}

/**
 * Choose chairs for groups so each group sits in consecutive side-by-side chairs where possible.
 * Returns indices into `slots` per group. A group that fits nowhere whole is split.
 */
export function packSlots(slots: Slot[], occupied: boolean[], groups: number[], prefer?: number): number[][] {
  const stretches: number[][] = [];
  for (const r of slotRuns(slots)) {
    const s = r.idx;
    if (r.cyclic && s.every((i) => !occupied[i])) {
      stretches.push([...s]);
      continue;
    }
    let order = s;
    if (r.cyclic) {
      const k = s.findIndex((i) => occupied[i]);
      order = [...s.slice(k), ...s.slice(0, k)];
    }
    let cur: number[] = [];
    for (const i of order) {
      if (occupied[i]) {
        if (cur.length) stretches.push(cur);
        cur = [];
      } else cur.push(i);
    }
    if (cur.length) stretches.push(cur);
  }
  if (prefer !== undefined) {
    const k = stretches.findIndex((st) => st.includes(prefer));
    if (k >= 0) {
      const st = stretches.splice(k, 1)[0];
      const at = st.indexOf(prefer);
      stretches.unshift(st.slice(at), ...(at > 0 ? [st.slice(0, at)] : []));
    }
  }
  const out: number[][] = [];
  for (const size of groups) {
    if (size <= 0) {
      out.push([]);
      continue;
    }
    // keep filling the current stretch while the group fits; else the tightest stretch that holds it
    const st = stretches[0]?.length >= size ? stretches[0] : stretches.filter((x) => x.length >= size).sort((a, b) => a.length - b.length)[0];
    if (st) out.push(st.splice(0, size));
    else {
      const got: number[] = [];
      for (const x of [...stretches].sort((a, b) => b.length - a.length)) {
        if (got.length >= size) break;
        got.push(...x.splice(0, size - got.length));
      }
      out.push(got);
    }
    for (let i = stretches.length - 1; i >= 0; i--) if (!stretches[i].length) stretches.splice(i, 1);
  }
  return out;
}

/** Single-table version: occupied/groups/result are by seat index. */
export function packSeats(t: Table, occupied: boolean[], groups: number[], prefer?: number): number[][] {
  return packSlots(slotsOf([t]), occupied, groups, prefer);
}

/** Tables pushed together end to end form one long table for seating purposes. */
export function joinedGroups(tables: Table[], opts: { splitByTags?: boolean } = {}): Table[][] {
  const parent = tables.map((_, i) => i);
  // tables pushed together but tagged for different groups stay separate sections (for auto-seat)
  const tagKey = (t: Table) => t.reservedFor.split(/[,;|]/).map((x) => x.trim().toLowerCase()).filter(Boolean).sort().join('|');
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (let i = 0; i < tables.length; i++)
    for (let j = i + 1; j < tables.length; j++) {
      const a = tables[i],
        b = tables[j];
      if (Math.hypot(a.x - b.x, a.y - b.y) > Math.max(a.w, a.h) + Math.max(b.w, b.h)) continue;
      if (opts.splitByTags && tagKey(a) !== tagKey(b)) continue;
      if (joined(a, b)) parent[find(i)] = find(j);
    }
  const m = new Map<number, Table[]>();
  tables.forEach((t, i) => m.set(find(i), [...(m.get(find(i)) ?? []), t]));
  return [...m.values()];
}

// ---------- polygons for clearance checks ----------

function circlePoly(cx: number, cy: number, r: number, rx = r, k = 20): Pt[] {
  return Array.from({ length: k }, (_, i) => {
    const a = (i * 2 * Math.PI) / k;
    return { x: cx + rx * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

function rectPoly(o: { x: number; y: number; rotation: number }, x0: number, y0: number, x1: number, y1: number) {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ].map((p) => toWorld(o, p));
}

/** Bare table top, no chairs. */
export function tablePoly(t: Table): Pt[] {
  if (t.shape === 'round') return circlePoly(t.x, t.y, t.w / 2);
  if (t.shape === 'oval') return circlePoly(0, 0, t.h / 2, t.w / 2).map((p) => toWorld(t, p));
  return rectPoly(t, -t.w / 2, -t.h / 2, t.w / 2, t.h / 2);
}

/** Tables pushed together end-to-end (a family-style run) whose chairs don't collide. */
function joined(a: Table, b: Table) {
  if (polyDist(tablePoly(a), tablePoly(b)) > 0.3) return false;
  const sa = seatWorld(a),
    sb = seatWorld(b);
  const pa = tablePoly(a),
    pb = tablePoly(b);
  for (const p of sa) if (inPoly(p, pb) || sb.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < CHAIR_R * 1.6)) return false;
  for (const q of sb) if (inPoly(q, pa)) return false;
  return true;
}

/** Table + chairs footprint. */
export function tableFootprint(t: Table): Pt[] {
  const d = t.seats > 0 ? CHAIR_DEPTH : 0;
  if (t.shape === 'round') return circlePoly(t.x, t.y, t.w / 2 + d);
  if (t.shape === 'oval') {
    return circlePoly(0, 0, t.h / 2 + d, t.w / 2 + d).map((p) => toWorld(t, p));
  }
  const s = rectSides(t);
  const hw = t.w / 2,
    hh = t.h / 2;
  return rectPoly(t, -hw - (s.left ? d : 0), -hh - (s.top ? d : 0), hw + (s.right ? d : 0), hh + (s.bottom ? d : 0));
}

export function elementPoly(e: RoomElement): Pt[] | null {
  switch (e.kind) {
    case 'column':
      return e.round ? circlePoly(e.x, e.y, e.size / 2, e.size / 2, 12) : rectPoly({ ...e, rotation: 0 }, -e.size / 2, -e.size / 2, e.size / 2, e.size / 2);
    case 'wall': {
      const dx = e.x2 - e.x1,
        dy = e.y2 - e.y1;
      const len = Math.hypot(dx, dy) || 0.001;
      const nx = (-dy / len) * (e.thickness / 2),
        ny = (dx / len) * (e.thickness / 2);
      return [
        { x: e.x1 + nx, y: e.y1 + ny },
        { x: e.x2 + nx, y: e.y2 + ny },
        { x: e.x2 - nx, y: e.y2 - ny },
        { x: e.x1 - nx, y: e.y1 - ny },
      ];
    }
    case 'zone':
      return zoneBlocks(e) ? rectPoly(e, -e.w / 2, -e.h / 2, e.w / 2, e.h / 2) : null;
    default:
      return null;
  }
}

/** Zones that people can't walk through (vs. a dance floor you can cross). */
export const zoneBlocks = (z: Zone) => ['stage', 'bar', 'buffet', 'dj', 'cake', 'gifts', 'kitchen'].includes(z.zone);

function segDist(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function inPoly(p: Pt, poly: Pt[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function bbox(poly: Pt[]) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of poly) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

export function polyDist(A: Pt[], B: Pt[]) {
  if (inPoly(A[0], B) || inPoly(B[0], A)) return 0;
  let d = Infinity;
  for (let i = 0; i < A.length; i++) {
    const a1 = A[i],
      a2 = A[(i + 1) % A.length];
    for (let j = 0; j < B.length; j++) {
      const b1 = B[j],
        b2 = B[(j + 1) % B.length];
      d = Math.min(d, segDist(a1, b1, b2), segDist(b1, a1, a2));
    }
  }
  return d;
}

export interface ClearanceIssue {
  tableId: string;
  otherId: string;
  otherKind: 'table' | 'element';
  gap: number;
}

/** Tables whose chair zone is closer than `clearance` feet to another table or obstacle. */
export function clearanceIssues(p: Project): ClearanceIssue[] {
  const clr = p.settings.clearance;
  const tp = p.tables.map((t) => ({ t, poly: tableFootprint(t) })).map((o) => ({ ...o, bb: bbox(o.poly) }));
  const ep = p.elements
    .map((e) => ({ e, poly: elementPoly(e) }))
    .filter((o): o is { e: RoomElement; poly: Pt[] } => !!o.poly)
    .map((o) => ({ ...o, bb: bbox(o.poly) }));
  const near = (a: ReturnType<typeof bbox>, b: ReturnType<typeof bbox>, m: number) =>
    !(a.x1 + m < b.x0 || b.x1 + m < a.x0 || a.y1 + m < b.y0 || b.y1 + m < a.y0);
  const out: ClearanceIssue[] = [];
  for (let i = 0; i < tp.length; i++) {
    for (let j = i + 1; j < tp.length; j++) {
      if (!near(tp[i].bb, tp[j].bb, clr)) continue;
      if (joined(tp[i].t, tp[j].t)) continue;
      const g = polyDist(tp[i].poly, tp[j].poly);
      if (g < clr) out.push({ tableId: tp[i].t.id, otherId: tp[j].t.id, otherKind: 'table', gap: g });
    }
    for (const e of ep) {
      // walls: chairs just need to not collide; aisle along a wall is nice but optional → half clearance
      const need = e.e.kind === 'wall' ? Math.min(clr, 1.5) : clr / 2;
      if (!near(tp[i].bb, e.bb, need)) continue;
      const g = polyDist(tp[i].poly, e.poly);
      if (g < need) out.push({ tableId: tp[i].t.id, otherId: e.e.id, otherKind: 'element', gap: g });
    }
  }
  return out;
}

export function nearestDoorDist(p: Project, pt: Pt) {
  let d = Infinity;
  for (const e of p.elements) if (e.kind === 'door') d = Math.min(d, Math.hypot(e.x - pt.x, e.y - pt.y));
  return d;
}

/** Bounds of everything in the room. */
export function projectBounds(p: Project) {
  const pts: Pt[] = [];
  for (const t of p.tables) pts.push(...tableFootprint(t));
  for (const e of p.elements) {
    const poly = elementPoly(e);
    if (poly) pts.push(...poly);
    else if ('x' in e) pts.push({ x: e.x, y: e.y });
    if (e.kind === 'zone') pts.push(...rectPoly(e, -e.w / 2, -e.h / 2, e.w / 2, e.h / 2));
  }
  if (!pts.length) return { x0: 0, y0: 0, x1: 60, y1: 40 };
  return bbox(pts);
}

/** Snap a door/window onto the closest wall (if any within `reach` ft). */
export function snapToWall(p: Project, pt: Pt, reach = 2.5): { x: number; y: number; rotation: number } | null {
  let best: { d: number; x: number; y: number; rotation: number } | null = null;
  for (const e of p.elements) {
    if (e.kind !== 'wall') continue;
    const w = e as Wall;
    const dx = w.x2 - w.x1,
      dy = w.y2 - w.y1;
    const l2 = dx * dx + dy * dy;
    if (!l2) continue;
    const t = Math.max(0, Math.min(1, ((pt.x - w.x1) * dx + (pt.y - w.y1) * dy) / l2));
    const x = w.x1 + t * dx,
      y = w.y1 + t * dy;
    const d = Math.hypot(pt.x - x, pt.y - y);
    if (d < reach && (!best || d < best.d)) best = { d, x, y, rotation: (Math.atan2(dy, dx) * 180) / Math.PI };
  }
  return best;
}

export const isPointish = (e: RoomElement): e is Column | Opening | Zone => e.kind !== 'wall';

// ---------- proximity between chairs (for happiness points) ----------
export type Prox = 'next' | 'across' | 'same' | 'row';
export const seatKey = (t: string, s: number) => `${t}:${s}`;

/**
 * For every chair ("tableId:seat"), the chairs that are next to it (side by side, including across a
 * seam between pushed-together tables), across from it (facing, on the opposite side of the same
 * table), or elsewhere at the same table.
 */
export function seatProximity(tables: Table[]): Map<string, Map<string, Prox>> {
  const out = new Map<string, Map<string, Prox>>();
  const rank: Record<Prox, number> = { next: 4, across: 3, same: 2, row: 1 };
  const add = (a: string, b: string, p: Prox) => {
    if (a === b) return;
    let m = out.get(a);
    if (!m) out.set(a, (m = new Map()));
    const cur = m.get(b);
    if (!cur || rank[p] > rank[cur]) m.set(b, p);
  };
  for (const t of tables) {
    const loc = seatLocal(t);
    const n = loc.length;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) add(seatKey(t.id, i), seatKey(t.id, j), 'same');
    if (t.shape === 'round' || t.shape === 'oval') {
      // the chair(s) diametrically opposite
      for (let i = 0; i < n; i++) {
        const o = (i + n / 2) % n;
        for (const j of Number.isInteger(o) ? [o] : [Math.floor(o), Math.ceil(o) % n]) {
          add(seatKey(t.id, i), seatKey(t.id, j), 'across');
          add(seatKey(t.id, j), seatKey(t.id, i), 'across');
        }
      }
    } else {
      const hw = t.w / 2,
        hh = t.h / 2;
      const { top, bottom, left, right } = rectSides(t);
      const tolX = (t.w / Math.max(1, top, bottom)) * 0.6,
        tolY = (t.h / Math.max(1, left, right)) * 0.6;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const a = loc[i],
            b = loc[j];
          const facingLong = Math.abs(a.y) > hh && Math.abs(b.y) > hh && a.y * b.y < 0 && Math.abs(a.x - b.x) < tolX;
          const facingEnds = Math.abs(a.x) > hw && Math.abs(b.x) > hw && a.x * b.x < 0 && Math.abs(a.y - b.y) < tolY;
          if (facingLong || facingEnds) add(seatKey(t.id, i), seatKey(t.id, j), 'across');
        }
    }
  }
  for (const g of joinedGroups(tables)) {
    const slots = slotsOf(g);
    // the next table in a pushed-together row
    for (const a of g)
      for (const b of g)
        if (a !== b && joined(a, b))
          for (let i = 0; i < a.seats; i++) for (let j = 0; j < b.seats; j++) add(seatKey(a.id, i), seatKey(b.id, j), 'row');
    for (const [i, j] of slotNeighbours(slots)) {
      add(seatKey(slots[i].t, slots[i].s), seatKey(slots[j].t, slots[j].s), 'next');
      add(seatKey(slots[j].t, slots[j].s), seatKey(slots[i].t, slots[i].s), 'next');
    }
  }
  return out;
}
