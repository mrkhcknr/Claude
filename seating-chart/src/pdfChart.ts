/**
 * The seating chart PDF, for the planner who sets up the room and the name cards.
 *
 *  1. Venue map: the seating area as it sits in the room. Chairs are filled with the guest's meal
 *     colour, children get a ring (blue; purple with a high chair), initials sit in each chair and the
 *     first name beside it. Names are sized to the free space in front of their chair, so nothing
 *     overlaps; a final check confirms no two labels touch.
 *  2. Table sections, packed as many to a page as fit and never split: each table drawn the way it
 *     sits on the plan with numbered chairs, the guests on its left side listed down the left (level
 *     with their chairs), the right side down the right, end seats above/below, and its neighbours.
 *     Long names wrap instead of being cut.
 */
import type { Guest, Project, Table } from './types';
import { CHAIR_OFFSET, CHAIR_R, hasSides, inPoly, screenSides, seatLocal, tableFootprint, toWorld, type Pt, type Side } from './geometry';
import { hasTableName, tableTitle } from './store';
import { sortTables } from './exporters';
import { firstName, initials } from './util';
import { inkOn, KID, KID_HC, KID_LABEL, kidKind, mealColors, NO_MEAL, NO_MEAL_LABEL } from './seatColors';
import { font, footer, INK, LINE, M, MUTED, newPage, PAPER, SOFT, today, toPdf, wrap, type Page, type Paper } from './pdf';

type Meals = ReturnType<typeof mealColors>;
/** Stats from the last export, for checking that nothing overlapped (read by tests). */
export const lastChartStats = { minNameFont: Infinity, overlaps: 0, pages: 0, small: [] as string[] };
(globalThis as { __chartStats?: typeof lastChartStats }).__chartStats = lastChartStats;

const WALL = '#2f3b37';

// ---------------------------------------------------------------------------------------------
export async function seatingChartPdf(p: Project, paper: Paper = 'letter', opts: { names?: boolean } = {}) {
  const [pw, ph] = PAPER[paper];
  const meals = mealColors(p);
  const byId = new Map(p.guests.map((g) => [g.id, g]));
  const pages: Page[] = [];
  lastChartStats.minNameFont = Infinity;
  lastChartStats.overlaps = 0;
  lastChartStats.small = [];

  pages.push(mapPage(p, pw, ph, meals, byId, opts.names !== false));
  pages.push(...tablePages(p, pw, ph, meals, byId));

  lastChartStats.pages = pages.length;
  pages.forEach((x, i) => footer(x, `${p.name} · seating chart · ${today()}`, i + 1, pages.length));
  return toPdf(pages);
}

// ---------- shared bits ----------
function legend(ctx: CanvasRenderingContext2D, p: Project, meals: Meals, x: number, y: number, maxW: number) {
  const items: { label: string; draw: (cx: number, cy: number) => void }[] = [];
  const dot = (color: string, dashed = false) => (cx: number, cy: number) => {
    ctx.beginPath();
    ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.setLineDash(dashed ? [1.5, 1.2] : []);
    ctx.strokeStyle = dashed ? '#8a9690' : 'rgba(0,0,0,.25)';
    ctx.lineWidth = 0.7;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const ring = (color: string) => (cx: number, cy: number) => {
    ctx.beginPath();
    ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  for (const m of meals.meals) items.push({ label: `${m} (${meals.count.get(m)})`, draw: dot(meals.of({ meal: m })) });
  const none = p.guests.filter((g) => g.rsvp !== 'no' && !g.meal.trim() && isSeated(p, g.id)).length;
  if (none) items.push({ label: `${NO_MEAL_LABEL} (${none})`, draw: dot(NO_MEAL, true) });
  for (const k of ['kid', 'hc'] as const) {
    const n = p.guests.filter((g) => g.rsvp !== 'no' && kidKind(g) === k).length;
    items.push({ label: `${KID_LABEL[k]}${n ? ` (${n})` : ''}`, draw: ring(k === 'hc' ? KID_HC : KID) });
  }
  font(ctx, 8.5);
  let cx = x,
    cy = y;
  for (const it of items) {
    const w = 14 + ctx.measureText(it.label).width + 12;
    if (cx + w > x + maxW) {
      cx = x;
      cy += 14;
    }
    it.draw(cx + 4.5, cy - 3);
    ctx.fillStyle = INK;
    font(ctx, 8.5);
    ctx.fillText(it.label, cx + 13, cy);
    cx += w;
  }
  return cy - y + 14;
}
const isSeated = (p: Project, id: string) => Object.values(p.seating).some((a) => a.includes(id));

function header(pg: Page, title: string, sub: string) {
  const { ctx } = pg;
  font(ctx, 9.5);
  const subW = ctx.measureText(sub).width;
  ctx.fillStyle = MUTED;
  ctx.textAlign = 'right';
  ctx.fillText(sub, pg.w - M, M + 14);
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  let size = 20;
  font(ctx, size, { serif: true });
  while (size > 11 && ctx.measureText(title).width > pg.w - 2 * M - subW - 16) font(ctx, --size, { serif: true });
  ctx.fillText(title, M, M + 15);
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  ctx.moveTo(M, M + 26);
  ctx.lineTo(pg.w - M, M + 26);
  ctx.stroke();
  return M + 36;
}

/** Outward direction of a chair (perpendicular to its side for rectangles, radial for round tables). */
function chairNormal(t: Table, lp: Pt): Pt {
  let n: Pt;
  if (t.shape === 'round' || t.shape === 'oval') n = { x: lp.x, y: lp.y };
  else {
    const hw = t.w / 2,
      hh = t.h / 2;
    n = Math.abs(lp.y) > hh + 0.01 ? { x: 0, y: Math.sign(lp.y) } : { x: Math.sign(lp.x) || 1, y: 0 };
    if (t.shape === 'head') n = lp.y < 0 ? { x: 0, y: -1 } : n;
    void hw;
  }
  const a = (t.rotation * Math.PI) / 180;
  const r = { x: n.x * Math.cos(a) - n.y * Math.sin(a), y: n.x * Math.sin(a) + n.y * Math.cos(a) };
  const d = Math.hypot(r.x, r.y) || 1;
  return { x: r.x / d, y: r.y / d };
}

function tablePath(ctx: CanvasRenderingContext2D, t: Table, map: (q: Pt) => Pt) {
  ctx.beginPath();
  if (t.shape === 'round' || t.shape === 'oval') {
    const c = map(t),
      e = map({ x: t.x + t.w / 2, y: t.y });
    const rx = Math.abs(e.x - c.x) || 1;
    const ry = t.shape === 'round' ? rx : (rx * t.h) / t.w;
    ctx.ellipse(c.x, c.y, rx, ry, (t.rotation * Math.PI) / 180, 0, Math.PI * 2);
    return;
  }
  const hw = t.w / 2,
    hh = t.h / 2;
  [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ].forEach((q, i) => {
    const w = map(toWorld(t, q));
    if (i) ctx.lineTo(w.x, w.y);
    else ctx.moveTo(w.x, w.y);
  });
  ctx.closePath();
}

function drawChair(ctx: CanvasRenderingContext2D, c: Pt, r: number, g: Guest | undefined, meals: Meals, label: string, labelSize: number) {
  ctx.beginPath();
  ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
  const fill = g ? meals.of(g) : '#ffffff';
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.setLineDash(g && !g.meal.trim() ? [Math.max(0.8, r * 0.3), Math.max(0.6, r * 0.2)] : []);
  ctx.strokeStyle = g ? 'rgba(0,0,0,.35)' : '#9aa6a0';
  ctx.lineWidth = Math.max(0.5, r * 0.1);
  ctx.stroke();
  ctx.setLineDash([]);
  const k = g ? kidKind(g) : null;
  if (k) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + Math.max(1, r * 0.28), 0, Math.PI * 2);
    ctx.strokeStyle = k === 'hc' ? KID_HC : KID;
    ctx.lineWidth = Math.max(1.3, r * 0.3);
    ctx.stroke();
  }
  if (label && labelSize >= 2.5) {
    ctx.fillStyle = g ? inkOn(fill) : MUTED;
    font(ctx, labelSize, { bold: true });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, c.x, c.y + labelSize * 0.05);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
}

// ---------- 1. venue map ----------
function mapPage(p: Project, pw: number, ph: number, meals: Meals, byId: Map<string, Guest>, names: boolean) {
  const pts = p.tables.flatMap((t) => tableFootprint(t));
  const pad = 6;
  const b = pts.length
    ? { x0: Math.min(...pts.map((q) => q.x)) - pad, y0: Math.min(...pts.map((q) => q.y)) - pad, x1: Math.max(...pts.map((q) => q.x)) + pad, y1: Math.max(...pts.map((q) => q.y)) + pad }
    : { x0: 0, y0: 0, x1: 60, y1: 40 };
  const bw = b.x1 - b.x0,
    bh = b.y1 - b.y0;
  // whichever orientation shows the room larger
  const fitScale = (W: number, H: number) => Math.min((W - 2 * M) / bw, (H - 36 - M - 40 - 34) / bh);
  const pg = fitScale(ph, pw) >= fitScale(pw, ph) ? newPage(ph, pw) : newPage(pw, ph);
  const { ctx } = pg;
  const seated = Object.values(p.seating).flat().filter(Boolean).length;
  const top = header(pg, p.name || 'Seating chart', `Venue map · ${seated} guests at ${p.tables.length} tables`);
  // legend at the bottom: measure first so the map gets the rest
  const legendH = legend(newPage(10, 10).ctx, p, meals, M, 0, pg.w - 2 * M) + 6;
  const boxX = M,
    boxY = top,
    boxW = pg.w - 2 * M,
    boxH = pg.h - 40 - legendH - top - 6;
  const s = Math.min(boxW / bw, boxH / bh);
  const ox = boxX + (boxW - bw * s) / 2,
    oy = boxY + (boxH - bh * s) / 2;
  const map = (q: Pt): Pt => ({ x: ox + (q.x - b.x0) * s, y: oy + (q.y - b.y0) * s });
  legend(ctx, p, meals, M, pg.h - 40 - legendH + 12, pg.w - 2 * M);

  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, bw * s, bh * s);
  ctx.clip();
  // room: areas, walls, columns, doors
  for (const e of p.elements) {
    if (e.kind !== 'zone') continue;
    ctx.save();
    const c = map(e);
    ctx.translate(c.x, c.y);
    ctx.rotate((e.rotation * Math.PI) / 180);
    ctx.fillStyle = '#f3f5f8';
    ctx.strokeStyle = '#b9c4cf';
    ctx.setLineDash([3, 2]);
    ctx.lineWidth = 0.6;
    ctx.fillRect((-e.w / 2) * s, (-e.h / 2) * s, e.w * s, e.h * s);
    ctx.strokeRect((-e.w / 2) * s, (-e.h / 2) * s, e.w * s, e.h * s);
    ctx.setLineDash([]);
    ctx.rotate((-e.rotation * Math.PI) / 180);
    ctx.fillStyle = MUTED;
    font(ctx, 7);
    ctx.textAlign = 'center';
    ctx.fillText(e.label, 0, 3);
    ctx.textAlign = 'left';
    ctx.restore();
  }
  for (const e of p.elements) {
    if (e.kind === 'wall') {
      const a = map({ x: e.x1, y: e.y1 }),
        c = map({ x: e.x2, y: e.y2 });
      ctx.strokeStyle = WALL;
      ctx.lineWidth = Math.max(1.5, e.thickness * s);
      ctx.lineCap = 'square';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
      ctx.stroke();
    } else if (e.kind === 'column') {
      const c = map(e);
      ctx.fillStyle = WALL;
      if (e.round) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, (e.size / 2) * s, 0, Math.PI * 2);
        ctx.fill();
      } else ctx.fillRect(c.x - (e.size / 2) * s, c.y - (e.size / 2) * s, e.size * s, e.size * s);
    } else if (e.kind === 'door') {
      const c = map(e);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate((e.rotation * Math.PI) / 180);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(3, 1.2 * s);
      ctx.beginPath();
      ctx.moveTo((-e.w / 2) * s, 0);
      ctx.lineTo((e.w / 2) * s, 0);
      ctx.stroke();
      ctx.strokeStyle = MUTED;
      ctx.lineWidth = 0.6;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo((-e.w / 2) * s, 0);
      ctx.lineTo((-e.w / 2) * s, e.w * s);
      ctx.arc((-e.w / 2) * s, 0, e.w * s, Math.PI / 2, 0, true);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
  }

  // chairs and their outward directions (world units)
  type ChairInfo = { t: Table; i: number; w: Pt; n: Pt; g?: Guest };
  const chairs: ChairInfo[] = [];
  for (const t of p.tables) {
    const seats = p.seating[t.id] ?? [];
    seatLocal(t).forEach((lp, i) => chairs.push({ t, i, w: toWorld(t, lp), n: chairNormal(t, lp), g: seats[i] ? byId.get(seats[i]!) : undefined }));
  }
  const foot = p.tables.map((t) => ({ t, poly: tableFootprint(t), top: tableTop(t) }));

  // tables and their titles
  for (const t of p.tables) {
    tablePath(ctx, t, map);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = '#3c4a45';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    tableLabel(ctx, t, map, s);
  }
  const r = CHAIR_R * s;
  for (const c of chairs) drawChair(ctx, map(c.w), r, c.g, meals, c.g ? initials(c.g.name) : '', r * 1.0);

  // first names: as large as the free space in front of each chair allows
  const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const chairBoxes = chairs.map((c) => {
    const q = map(c.w);
    const rr = r + (c.g && kidKind(c.g) ? Math.max(1, r * 0.28) + Math.max(1.3, r * 0.3) / 2 : 0);
    return { x0: q.x - rr, y0: q.y - rr, x1: q.x + rr, y1: q.y + rr };
  });
  const hit = (a: { x0: number; y0: number; x1: number; y1: number }, bb: typeof a) => a.x0 < bb.x1 && a.x1 > bb.x0 && a.y0 < bb.y1 && a.y1 > bb.y0;
  if (names) {
    for (const [ci, c] of chairs.entries()) {
      if (!c.g) continue;
      const name = firstName(c.g.name) || c.g.name;
      // free distance (ft) in front of the chair before another table, chair or the map edge
      const start = { x: c.w.x + c.n.x * (CHAIR_R + 0.15), y: c.w.y + c.n.y * (CHAIR_R + 0.15) };
      let free = 0,
        byChair = false;
      for (let d = 0; d <= 12; d += 0.1) {
        const q = { x: start.x + c.n.x * d, y: start.y + c.n.y * d };
        const blockChair = chairs.some((o) => o !== c && Math.hypot(o.w.x - q.x, o.w.y - q.y) < CHAIR_R * 1.05);
        const blockTable = foot.some((f) => inPoly(q, f.top));
        if (blockChair || blockTable || q.x < b.x0 || q.x > b.x1 || q.y < b.y0 || q.y > b.y1) {
          byChair = blockChair;
          break;
        }
        free = d;
      }
      const fullAvail = free * s - 1.5; // pt along the normal
      const avail = (byChair ? free / 2 : free) * s - 1.5;
      // neighbours on the same side limit the other direction
      const pitch = Math.min(
        ...chairs.filter((o) => o !== c && o.t === c.t && Math.abs(o.n.x - c.n.x) + Math.abs(o.n.y - c.n.y) < 0.1).map((o) => Math.hypot(o.w.x - c.w.x, o.w.y - c.w.y) * s),
        Infinity,
      );
      const horizontal = Math.abs(c.n.x) >= Math.abs(c.n.y);
      font(ctx, 10);
      const w10 = ctx.measureText(name).width / 10;
      const across = (Number.isFinite(pitch) ? pitch : 40) * 0.8;
      const q = map(c.w);
      const gap = r + 1.2 + (c.g && kidKind(c.g) ? Math.max(1, r * 0.28) + 1 : 0);
      // where the name can go: straight out from the chair (sharing the aisle with a facing chair), or
      // nudged to one side so it can use the whole aisle while the facing name takes the other side
      const box = (size: number, shift: number) => {
        const tw = w10 * size,
          th = size * 1.15;
        const off = shift * (th / 2 + 0.6);
        if (horizontal) {
          const x0 = c.n.x > 0 ? q.x + gap : q.x - gap - tw;
          return { x0, y0: q.y - th / 2 + off, x1: x0 + tw, y1: q.y + th / 2 + off };
        }
        const y0 = c.n.y > 0 ? q.y + gap : q.y - gap - tw;
        return { x0: q.x - th / 2 + off, y0, x1: q.x + th / 2 + off, y1: y0 + tw };
      };
      const clear = (bb: ReturnType<typeof box>) => !placed.some((o) => hit(o, bb)) && !chairBoxes.some((o, j) => j !== ci && hit(o, bb));
      const options = [
        { shift: 0, len: avail },
        { shift: c.n.x + c.n.y > 0 ? -1 : 1, len: fullAvail },
        { shift: c.n.x + c.n.y > 0 ? 1 : -1, len: fullAvail },
      ];
      let f = 0,
        bx = box(2.6, 0);
      for (const o of options) {
        let size = Math.min(7, o.len / w10, across / 1.15 - (o.shift ? 0.8 : 0));
        let b2 = box(size, o.shift);
        while (size > 2.6 && !clear(b2)) b2 = box((size -= 0.2), o.shift);
        if (clear(b2) && size > f) {
          f = size;
          bx = b2;
        }
      }
      if (!f) {
        f = 2.6;
        lastChartStats.overlaps++;
      }
      lastChartStats.minNameFont = Math.min(lastChartStats.minNameFont, f);
      if (f < 3.5) lastChartStats.small.push(`${name}@${c.t.label}:${f.toFixed(1)} avail=${avail.toFixed(1)} pitch=${pitch.toFixed(1)} ${horizontal ? 'h' : 'v'}`);
      placed.push(bx);
      ctx.fillStyle = INK;
      font(ctx, f);
      ctx.textBaseline = 'middle';
      if (horizontal) ctx.fillText(name, bx.x0, (bx.y0 + bx.y1) / 2);
      else {
        // read bottom-to-top, starting at the chair for names below a table and ending at it above
        ctx.save();
        ctx.translate((bx.x0 + bx.x1) / 2, bx.y1);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(name, 0, 0);
        ctx.restore();
      }
      ctx.textBaseline = 'alphabetic';
    }
  }
  ctx.restore();
  return pg;
}

/** The table top itself (without chairs), in world units. */
function tableTop(t: Table): Pt[] {
  if (t.shape === 'round' || t.shape === 'oval') {
    const ry = t.shape === 'round' ? t.w / 2 : t.h / 2;
    return Array.from({ length: 24 }, (_, i) => toWorld(t, { x: (t.w / 2) * Math.cos((i / 24) * Math.PI * 2), y: ry * Math.sin((i / 24) * Math.PI * 2) }));
  }
  return [
    { x: -t.w / 2, y: -t.h / 2 },
    { x: t.w / 2, y: -t.h / 2 },
    { x: t.w / 2, y: t.h / 2 },
    { x: -t.w / 2, y: t.h / 2 },
  ].map((q) => toWorld(t, q));
}

/** Chinese name, English beneath, table number: along the long side, sized to stay inside the table. */
function tableLabel(ctx: CanvasRenderingContext2D, t: Table, map: (q: Pt) => Pt, s: number) {
  const { main, sub } = tableTitle(t);
  const en = sub.replace(/\(.*?\)/g, '').trim();
  const num = hasTableName(t) ? t.label.toUpperCase() : '';
  const round = t.shape === 'round' || t.shape === 'square';
  const len = t.w * s * (round ? 0.75 : 0.9),
    depth = (round ? t.w : t.h) * s * 0.86;
  const fitW = (str: string, max: number, f: { serif?: boolean; italic?: boolean; bold?: boolean }) => {
    font(ctx, 10, f);
    return Math.min(max, (len / Math.max(1, ctx.measureText(str).width)) * 10);
  };
  let fMain = Math.min(fitW(main, 11, { serif: true }), depth * 0.5);
  let fEn = en ? Math.min(fitW(en, 7, { serif: true, italic: true }), depth * 0.26) : 0;
  let fNum = num ? Math.min(fitW(num, 6, { bold: true }), depth * 0.2) : 0;
  // drop lines that would be too small to read rather than cram them
  if (fNum < 3.2) fNum = 0;
  if (fEn < 3.4) fEn = 0;
  const total = () => fMain * 1.05 + (fEn ? fEn * 1.25 : 0) + (fNum ? fNum * 1.35 : 0);
  while (total() > depth && fMain > 4) fMain -= 0.25;
  if (total() > depth) (fNum = 0), (fEn = 0);
  const c = map(t);
  let la = ((t.rotation % 180) + 180) % 180;
  if (la > 90) la -= 180;
  const along = !round && t.w / Math.max(0.1, t.h) > 1.4;
  ctx.save();
  ctx.translate(c.x, c.y);
  if (along) ctx.rotate((la * Math.PI) / 180);
  ctx.textAlign = 'center';
  let y = -total() / 2 + fMain * 0.85;
  ctx.fillStyle = INK;
  font(ctx, fMain, { serif: true });
  ctx.fillText(main, 0, y);
  if (fEn) {
    y += fMain * 0.25 + fEn * 1.05;
    font(ctx, fEn, { serif: true, italic: true });
    ctx.fillText(en, 0, y);
  }
  if (fNum) {
    y += (fEn ? fEn * 0.25 : fMain * 0.25) + fNum * 1.2;
    ctx.fillStyle = MUTED;
    font(ctx, fNum, { bold: true });
    ctx.fillText(num, 0, y);
  }
  ctx.restore();
}

// ---------- 2. table sections ----------
interface Entry {
  seat: number;
  g?: Guest;
  lines: { text: string; size: number; bold?: boolean; italic?: boolean; color: string; serif?: boolean }[];
  tags: { text: string; color: string }[];
  h: number;
  badge: boolean;
}

const SEC_PAD = 10;
const BADGE = 7.5;

function entryFor(ctx: CanvasRenderingContext2D, seat: number, g: Guest | undefined, w: number, badge = true): Entry {
  const lines: Entry['lines'] = [];
  const tags: Entry['tags'] = [];
  const tw = badge ? w - BADGE * 2 - 6 : w;
  if (!g) {
    lines.push({ text: 'Empty seat', size: 8.5, italic: true, color: MUTED });
  } else {
    // full name: shrink a little rather than break a word in two
    let ns = 9;
    const longestWord = () => Math.max(...g.name.split(/\s+/).map((wd) => ctx.measureText(wd).width));
    font(ctx, ns, { bold: true });
    while (ns > 7 && longestWord() > tw) font(ctx, (ns -= 0.25), { bold: true });
    for (const l of wrap(ctx, g.name, tw)) lines.push({ text: l, size: ns, bold: true, color: INK });
    const alias = (g.aliases ?? []).join(' · ');
    if (alias) {
      font(ctx, 8.5);
      for (const l of wrap(ctx, alias, tw)) lines.push({ text: l, size: 8.5, color: MUTED });
    }
    const meal = [g.meal.trim() || NO_MEAL_LABEL, g.dietary.trim()].filter(Boolean).join(' · ');
    font(ctx, 8);
    for (const l of wrap(ctx, meal, tw)) lines.push({ text: l, size: 8, color: g.meal.trim() ? '#3d4a45' : '#8a5a1c' });
    const k = kidKind(g);
    if (k) tags.push({ text: k === 'hc' ? 'HIGH CHAIR' : 'CHILD', color: k === 'hc' ? KID_HC : KID });
  }
  const h = Math.max(badge ? BADGE * 2 + 2 : 0, lines.reduce((s, l) => s + l.size * 1.22, 0) + (tags.length ? 11 : 0)) + 4;
  return { seat, g, lines, tags, h, badge };
}

function drawEntry(ctx: CanvasRenderingContext2D, e: Entry, x: number, y: number, w: number, meals: Meals, mirror: boolean) {
  // badge = the chair: meal colour, child ring, seat number (left out where the entry sits by its chair)
  if (e.badge) {
    const bx = mirror ? x + w - BADGE : x + BADGE;
    drawChair(ctx, { x: bx, y: y + BADGE + 1 }, BADGE, e.g, meals, String(e.seat), 7);
  }
  const tx = e.badge ? (mirror ? x + w - BADGE * 2 - 6 : x + BADGE * 2 + 6) : mirror ? x + w : x;
  ctx.textAlign = mirror ? 'right' : 'left';
  let yy = y + 2;
  for (const l of e.lines) {
    yy += l.size * 1.05;
    font(ctx, l.size, { bold: l.bold, italic: l.italic, serif: l.serif });
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, tx, yy);
    yy += l.size * 0.17;
  }
  ctx.textAlign = 'left';
  if (e.tags.length) {
    yy += 2;
    let cx = mirror ? tx : tx;
    for (const tg of e.tags) {
      font(ctx, 6.8, { bold: true });
      const tw = ctx.measureText(tg.text).width + 8;
      const x0 = mirror ? cx - tw : cx;
      ctx.fillStyle = tg.color;
      ctx.beginPath();
      ctx.roundRect(x0, yy, tw, 9.5, 4.75);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(tg.text, x0 + 4, yy + 7);
      cx = mirror ? x0 - 4 : x0 + tw + 4;
    }
  }
}

interface Section {
  t: Table;
  h: number;
  /** 1 = half the page width, 2 = the full width */
  span: 1 | 2;
  draw: (pg: Page, x: number, y: number, w: number) => void;
}

const DIR_ARROW: Record<Side, string> = { top: '▲', bottom: '▼', left: '◀', right: '▶' };
const DIR_WORD: Record<Side, string> = { top: 'above', bottom: 'below', left: 'left', right: 'right' };

/** The nearest table in each direction on the plan, if it's close by (or pushed against this one). */
function neighbours(p: Project, t: Table) {
  const me = tableFootprint(t);
  const out: Partial<Record<Side, { t: Table; joined: boolean }>> = {};
  const best: Partial<Record<Side, number>> = {};
  for (const o of p.tables) {
    if (o === t) continue;
    const dx = o.x - t.x,
      dy = o.y - t.y;
    const dir: Side = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top';
    const other = tableFootprint(o);
    // distance between footprints (chairs included)
    let gap = Infinity;
    for (const a of me) for (const b of other) gap = Math.min(gap, Math.hypot(a.x - b.x, a.y - b.y));
    if (gap > 9) continue;
    const d = Math.hypot(dx, dy);
    if (best[dir] === undefined || d < best[dir]!) {
      best[dir] = d;
      const tops = [tableTop(t), tableTop(o)];
      let tgap = Infinity;
      for (const a of tops[0]) for (const b of tops[1]) tgap = Math.min(tgap, Math.hypot(a.x - b.x, a.y - b.y));
      out[dir] = { t: o, joined: tgap < 0.6 };
    }
  }
  return out;
}

function tableSection(p: Project, t: Table, meals: Meals, byId: Map<string, Guest>, W: number, mctx: CanvasRenderingContext2D): Section {
  const seats = p.seating[t.id] ?? [];
  const locals = seatLocal(t);
  // which side of the table (as seen on the plan) each chair is on
  const facing = hasSides(t) || t.shape === 'head' ? screenSides(t) : null;
  const sideOf = (lp: Pt): Side | 'around' => {
    if (!facing) return 'around';
    const own: Side = t.shape === 'head' ? 'top' : Math.abs(lp.y) > t.h / 2 + 0.01 ? (lp.y < 0 ? 'top' : 'bottom') : lp.x < 0 ? 'left' : 'right';
    return facing[own];
  };
  const chairs = locals.map((lp, i) => ({ i, lp, w: toWorld(t, lp), side: sideOf(lp), g: seats[i] ? byId.get(seats[i]!) : undefined }));
  const vertical = !!facing && (facing.top === 'left' || facing.top === 'right');
  const nb = neighbours(p, t);
  const nbText = (['top', 'bottom', 'left', 'right'] as Side[])
    .filter((d) => nb[d])
    .map((d) => `${DIR_ARROW[d]} ${nb[d]!.joined ? 'joined ' + DIR_WORD[d] : DIR_WORD[d]}: ${nb[d]!.t.label}${hasTableName(nb[d]!.t) ? ` ${tableTitle(nb[d]!.t).main}` : ''}`)
    .join('   ');
  const { main, sub } = tableTitle(t);
  const filled = chairs.filter((c) => c.g).length;
  const kids = chairs.filter((c) => c.g && kidKind(c.g)).length;
  const hcs = chairs.filter((c) => c.g && kidKind(c.g) === 'hc').length;
  const right = [hasTableName(t) ? t.label.toUpperCase() : '', `${filled}/${t.seats} SEATED`, kids ? `${kids} CHILD${kids > 1 ? 'REN' : ''}${hcs ? ` · ${hcs} HIGH CHAIR${hcs > 1 ? 'S' : ''}` : ''}` : ''].filter(Boolean).join('  ·  ');

  // header: Chinese name, English name, table number and counts, neighbours; all wrapped to fit
  const IW = W - 2 * SEC_PAD;
  font(mctx, 14, { serif: true });
  const titleLines = wrap(mctx, main, IW);
  font(mctx, 9.5, { serif: true, italic: true });
  const subLines = sub ? wrap(mctx, sub, IW) : [];
  font(mctx, 8, { bold: true });
  const metaLines = wrap(mctx, right, IW);
  font(mctx, 7.5);
  const nbLines = nbText ? wrap(mctx, nbText, IW) : [];
  const headH = SEC_PAD + titleLines.length * 16 + subLines.length * 12 + metaLines.length * 11 + nbLines.length * 10 + 9;

  const order = (side: string) =>
    chairs
      .filter((c) => c.side === side)
      .sort((a, b) => (side === 'left' || side === 'right' ? a.w.y - b.w.y : side === 'around' ? a.i - b.i : a.w.x - b.w.x));

  let bodyH = 0;
  let drawBody: (ctx: CanvasRenderingContext2D, x: number, y: number) => void;

  if (vertical) {
    // [ LEFT SIDE list ] [ table, drawn as on the plan ] [ RIGHT SIDE list ], each name level with its chair
    const longFt0 = t.shape === 'head' ? t.w : Math.max(t.w, t.h);
    const shortFt0 = Math.min(t.w, t.h);
    const nL = chairs.filter((c) => c.side === 'left').length,
      nR = chairs.filter((c) => c.side === 'right').length;
    // the drawing's scale depends on how tall the entries are, and their width on the drawing: settle both
    let sc0 = Math.max(8.5, 30 / (longFt0 / Math.max(1, nL, nR)));
    let colW = 0;
    let L: { c: (typeof chairs)[number]; e: Entry }[] = [],
      R: typeof L = [];
    for (let pass = 0; pass < 3; pass++) {
      const diagW0 = (shortFt0 + 2 * (CHAIR_OFFSET + CHAIR_R)) * sc0 + 14;
      colW = (W - 2 * SEC_PAD - diagW0) / 2;
      L = order('left').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, colW, false) }));
      R = order('right').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, colW, false) }));
      const need = Math.max(8.5, (Math.max(20, ...L.map((x) => x.e.h), ...R.map((x) => x.e.h)) + 4) / (longFt0 / Math.max(1, nL, nR)));
      if (need <= sc0 + 0.01) break;
      sc0 = need;
    }
    const T = order('top').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, Math.min(colW, 160)) }));
    const B = order('bottom').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, Math.min(colW, 160)) }));
    // scale: chairs on a side far enough apart for their entries
    const longFt = longFt0;
    const shortFt = shortFt0;
    const perSide = Math.max(1, L.length, R.length);
    const maxE = Math.max(20, ...L.map((x) => x.e.h), ...R.map((x) => x.e.h));
    const sc = Math.max(sc0, (maxE + 4) / (longFt / perSide));
    // room for end chairs only where there are some
    const diagH = (longFt + (T.length ? CHAIR_OFFSET + CHAIR_R : 0.3) + (B.length ? CHAIR_OFFSET + CHAIR_R : 0.3)) * sc;
    const diagOff = ((B.length ? CHAIR_OFFSET + CHAIR_R : 0.3) - (T.length ? CHAIR_OFFSET + CHAIR_R : 0.3)) * sc / 2;
    void shortFt;
    const endRow = (list: typeof T) => (list.length ? 12 + Math.max(...list.map((x) => x.e.h)) + 4 : 0);
    const tH = endRow(T),
      bH = endRow(B);
    bodyH = 14 + tH + Math.max(diagH, 0) + bH + 6;
    drawBody = (ctx, x, y) => {
      const cx = x + W / 2;
      const top = y + 14 + tH;
      const centreY = top + diagH / 2 - diagOff;
      // headings
      ctx.fillStyle = MUTED;
      font(ctx, 7.5, { bold: true });
      ctx.fillText(L.length ? 'LEFT SIDE' : '', x + SEC_PAD, y + 9);
      ctx.textAlign = 'right';
      ctx.fillText(R.length ? 'RIGHT SIDE' : '', x + W - SEC_PAD, y + 9);
      ctx.textAlign = 'left';
      const map = (q: Pt): Pt => ({ x: cx + (q.x - t.x) * sc, y: centreY + (q.y - t.y) * sc });
      tablePath(ctx, t, map);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#3c4a45';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      // a short title inside the table
      const lbl = hasTableName(t) ? t.label.toUpperCase() : main;
      ctx.save();
      ctx.translate(cx, centreY);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = MUTED;
      font(ctx, Math.min(7.5, ((shortFt0 * sc) / 2) * 0.8), { bold: true });
      ctx.textAlign = 'center';
      ctx.fillText(lbl, 0, 3);
      ctx.restore();
      ctx.textAlign = 'left';
      for (const c of chairs) drawChair(ctx, map(c.w), CHAIR_R * sc * 0.95, c.g, meals, String(c.i + 1), Math.min(8, CHAIR_R * sc * 0.95));
      // side lists, each entry level with its chair (pushed down if two would touch)
      const place = (list: typeof L, side: 'left' | 'right') => {
        let lastBottom = -Infinity;
        for (const { c, e } of list) {
          const cy = map(c.w).y;
          let ey = Math.max(cy - Math.min(e.h / 2, 10), lastBottom + 3);
          lastBottom = ey + e.h;
          const ex = side === 'left' ? x + SEC_PAD : x + W - SEC_PAD - colW;
          drawEntry(ctx, e, ex, ey, colW, meals, side === 'left');
          // a faint leader to the chair
          ctx.strokeStyle = LINE;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          const chair = map(c.w);
          const fromX = side === 'left' ? ex + colW + 2 : ex - 2;
          ctx.moveTo(fromX, ey + Math.min(e.h / 2, 10));
          ctx.lineTo(chair.x + (side === 'left' ? -CHAIR_R * sc : CHAIR_R * sc), chair.y);
          ctx.stroke();
          void ey;
        }
      };
      place(L, 'left');
      place(R, 'right');
      // end seats above / below the table
      const endList = (list: typeof T, yTop: number, label: string) => {
        if (!list.length) return;
        ctx.fillStyle = MUTED;
        font(ctx, 7.5, { bold: true });
        ctx.textAlign = 'center';
        ctx.fillText(label, cx, yTop + 8);
        ctx.textAlign = 'left';
        const ew = Math.min(colW, 160);
        const total = list.length * ew + (list.length - 1) * 8;
        list.forEach(({ e }, k) => drawEntry(ctx, e, cx - total / 2 + k * (ew + 8), yTop + 12, ew, meals, false));
      };
      endList(T, y + 14, 'TOP END');
      endList(B, top + diagH + 2, 'BOTTOM END');
    };
  } else {
    // horizontal tables (and round ones): the table on the left, its sides listed in columns
    const stacked = W < 420; // half-page width: drawing on top, side lists below
    const diagMaxW = stacked ? W - 2 * SEC_PAD : 170;
    const longFt = Math.max(t.w, t.h) + 2 * (CHAIR_OFFSET + CHAIR_R);
    const shortFt = (t.shape === 'round' ? t.w : Math.min(t.w, t.h)) + 2 * (CHAIR_OFFSET + CHAIR_R);
    const sc = Math.min(stacked ? 16 : 12, diagMaxW / longFt);
    const diagH = shortFt * sc;
    const listTop = stacked ? diagH + 12 : 0;
    const groups: { label: string; list: ReturnType<typeof order> }[] = facing
      ? [
          { label: 'TOP SIDE  (left → right)', list: order('top') },
          { label: 'BOTTOM SIDE  (left → right)', list: order('bottom') },
          { label: 'LEFT END', list: order('left') },
          { label: 'RIGHT END', list: order('right') },
        ].filter((x) => x.list.length)
      : [{ label: 'AROUND THE TABLE (clockwise from the top)', list: order('around') }];
    const listX = stacked ? 0 : diagMaxW + 20;
    const colGap = 12;
    const colW = (W - 2 * SEC_PAD - listX - colGap) / 2;
    // two columns: first two groups side by side; any more go under
    const cols: { label: string; entries: Entry[] }[] = groups.map((gr) => ({ label: gr.label, entries: gr.list.map((c) => entryFor(mctx, c.i + 1, c.g, colW)) }));
    const colH = (c: { entries: Entry[] }) => 12 + c.entries.reduce((s, e) => s + e.h + 3, 0);
    const rows: (typeof cols)[] = [];
    for (let i = 0; i < cols.length; i += 2) rows.push(cols.slice(i, i + 2));
    const listH = rows.reduce((s, r) => s + Math.max(...r.map(colH)) + 6, 0);
    bodyH = (stacked ? listTop + listH : Math.max(diagH + 10, listH)) + 4;
    drawBody = (ctx, x, y) => {
      const cx = x + SEC_PAD + diagMaxW / 2,
        cy = y + 4 + diagH / 2;
      const map = (q: Pt): Pt => ({ x: cx + (q.x - t.x) * sc, y: cy + (q.y - t.y) * sc });
      tablePath(ctx, t, map);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#3c4a45';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      for (const c of chairs) drawChair(ctx, map(c.w), CHAIR_R * sc * 0.95, c.g, meals, String(c.i + 1), Math.min(8, CHAIR_R * sc * 0.95));
      let yy = y + listTop;
      for (const r of rows) {
        r.forEach((col, k) => {
          const lx = x + SEC_PAD + listX + k * (colW + colGap);
          ctx.fillStyle = MUTED;
          font(ctx, 7.5, { bold: true });
          ctx.fillText(col.label, lx, yy + 9);
          let ey = yy + 12;
          for (const e of col.entries) {
            drawEntry(ctx, e, lx, ey, colW, meals, false);
            ey += e.h + 3;
          }
        });
        yy += Math.max(...r.map(colH)) + 6;
      }
    };
  }

  const h = headH + bodyH + SEC_PAD;
  return {
    t,
    h,
    span: vertical || W < 420 ? 1 : 2,
    draw: (pg, x, y, w) => {
      const { ctx } = pg;
      ctx.fillStyle = SOFT;
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 7);
      ctx.fill();
      ctx.stroke();
      // title block
      let yy = y + SEC_PAD;
      ctx.fillStyle = INK;
      font(ctx, 14, { serif: true });
      for (const l of titleLines) ctx.fillText(l, x + SEC_PAD, (yy += 15));
      yy += 1;
      ctx.fillStyle = '#3d4a45';
      font(ctx, 9.5, { serif: true, italic: true });
      for (const l of subLines) ctx.fillText(l, x + SEC_PAD, (yy += 12));
      ctx.fillStyle = MUTED;
      font(ctx, 8, { bold: true });
      for (const l of metaLines) ctx.fillText(l, x + SEC_PAD, (yy += 11));
      font(ctx, 7.5);
      for (const l of nbLines) ctx.fillText(l, x + SEC_PAD, (yy += 10));
      yy += 6;
      ctx.strokeStyle = LINE;
      ctx.beginPath();
      ctx.moveTo(x + SEC_PAD, yy);
      ctx.lineTo(x + w - SEC_PAD, yy);
      ctx.stroke();
      drawBody(ctx, x, y + headH);
    },
  };
}

function tablePages(p: Project, pw: number, ph: number, meals: Meals, byId: Map<string, Guest>) {
  const W = pw - 2 * M;
  const GAP = 10;
  const half = (W - GAP) / 2;
  const mctx = newPage(10, 10).ctx;
  // half-width sections for tables that run up and down the plan, full width for the rest
  const sections = sortTables(p.tables).map((t) => {
    const s = tableSection(p, t, meals, byId, half, mctx);
    return s.span === 1 ? s : tableSection(p, t, meals, byId, W, mctx);
  });
  const pages: Page[] = [];
  let pg: Page | null = null;
  const col = [0, 0];
  const bottom = ph - 40;
  let top = 0;
  const start = () => {
    pg = newPage(pw, ph);
    top = header(pg, 'Tables & seats', 'Sides as seen on the venue map · seat numbers match the chairs');
    if (!pages.length) top += legend(pg.ctx, p, meals, M, top + 6, W) + 4;
    col[0] = col[1] = top;
    pages.push(pg);
  };
  start();
  for (const s of sections) {
    if (s.span === 2) {
      let y = Math.max(col[0], col[1]);
      if (y + s.h > bottom && y > top) {
        start();
        y = top;
      }
      s.draw(pg!, M, y, W);
      col[0] = col[1] = y + s.h + GAP;
      continue;
    }
    // the shorter column first; the other if it fits there; otherwise a new page (sections never split)
    let k = col[0] <= col[1] ? 0 : 1;
    if (col[k] + s.h > bottom) {
      if (col[1 - k] + s.h <= bottom) k = 1 - k;
      else {
        start();
        k = 0;
      }
    }
    s.draw(pg!, M + k * (half + GAP), col[k], half);
    col[k] += s.h + GAP;
  }
  return pages;
}
