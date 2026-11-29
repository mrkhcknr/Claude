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
import { CHAIR_OFFSET, CHAIR_R, hasSides, inPoly, joinedGroups, projectBounds, screenSides, seatLocal, tableFootprint, toWorld, type Pt, type Side } from './geometry';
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

  const seated = Object.values(p.seating).flat().filter(Boolean).length;
  // 1. the whole venue (initials only); 2. the seating area enlarged, with first names
  pages.push(mapPage(p, pw, ph, meals, byId, { names: false, whole: true, title: p.name || 'Seating chart', sub: `Venue layout · ${seated} guests at ${p.tables.length} tables` }));
  if (p.tables.length) pages.push(mapPage(p, pw, ph, meals, byId, { names: opts.names !== false, whole: false, title: 'Seating area', sub: 'Enlarged · first names beside each chair' }));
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
  const ring = (color: string, double = false) => (cx: number, cy: number) => {
    ctx.beginPath();
    ctx.arc(cx, cy, double ? 3.2 : 4.2, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = double ? 1.3 : 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    if (double) {
      ctx.beginPath();
      ctx.arc(cx, cy, 5.4, 0, Math.PI * 2);
      ctx.stroke();
    }
  };
  for (const m of meals.meals) items.push({ label: `${m} (${meals.count.get(m)})`, draw: dot(meals.of({ meal: m })) });
  const none = p.guests.filter((g) => g.rsvp !== 'no' && !g.meal.trim() && isSeated(p, g.id)).length;
  if (none) items.push({ label: `${NO_MEAL_LABEL} (${none})`, draw: dot(NO_MEAL, true) });
  for (const k of ['kid', 'hc'] as const) {
    const n = p.guests.filter((g) => g.rsvp !== 'no' && kidKind(g) === k).length;
    items.push({ label: `${KID_LABEL[k]}${n ? ` (${n})` : ''}`, draw: ring(k === 'hc' ? KID_HC : KID, k === 'hc') });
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
    // child: one blue ring; child with a high chair: two orange rings
    const lw = Math.max(1.3, r * 0.3);
    ctx.strokeStyle = k === 'hc' ? KID_HC : KID;
    ctx.lineWidth = k === 'hc' ? lw * 0.7 : lw;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + Math.max(1, r * 0.28), 0, Math.PI * 2);
    ctx.stroke();
    if (k === 'hc') {
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + Math.max(1, r * 0.28) + lw * 1.4, 0, Math.PI * 2);
      ctx.stroke();
    }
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
function mapPage(p: Project, pw: number, ph: number, meals: Meals, byId: Map<string, Guest>, o: { names: boolean; whole: boolean; title: string; sub: string }) {
  const names = o.names;
  const pts = o.whole ? (() => {
    const a = projectBounds(p);
    return [{ x: a.x0, y: a.y0 }, { x: a.x1, y: a.y1 }];
  })() : p.tables.flatMap((t) => tableFootprint(t));
  const pad = o.whole ? 2 : 6;
  const b = pts.length
    ? { x0: Math.min(...pts.map((q) => q.x)) - pad, y0: Math.min(...pts.map((q) => q.y)) - pad, x1: Math.max(...pts.map((q) => q.x)) + pad, y1: Math.max(...pts.map((q) => q.y)) + pad }
    : { x0: 0, y0: 0, x1: 60, y1: 40 };
  const bw = b.x1 - b.x0,
    bh = b.y1 - b.y0;
  // whichever orientation shows the room larger
  const fitScale = (W: number, H: number) => Math.min((W - 2 * M) / bw, (H - 36 - M - 40 - 34) / bh);
  const pg = fitScale(ph, pw) >= fitScale(pw, ph) ? newPage(ph, pw) : newPage(pw, ph);
  const { ctx } = pg;
  const top = header(pg, o.title, o.sub);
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
  lines: { text: string; size: number; bold?: boolean; italic?: boolean; color: string; serif?: boolean; tail?: { text: string; size: number; color: string } }[];
  tags: { text: string; color: string }[];
  h: number;
  badge: boolean;
}

const SEC_PAD = 10;
const BADGE = 8;

function entryFor(ctx: CanvasRenderingContext2D, seat: number, g: Guest | undefined, w: number, badge = true, small = false, oneLine = false): Entry {
  const lines: Entry['lines'] = [];
  const tags: Entry['tags'] = [];
  const tw = badge ? w - BADGE * 2 - 6 : w;
  if (!g) {
    lines.push({ text: 'Empty seat', size: 8.5, italic: true, color: MUTED });
  } else {
    // full name: shrink a little rather than break a word in two
    let ns = small ? 8.5 : 9;
    const longestWord = () => Math.max(...g.name.split(/\s+/).map((wd) => ctx.measureText(wd).width));
    font(ctx, ns, { bold: true });
    while (ns > 7 && longestWord() > tw) font(ctx, (ns -= 0.25), { bold: true });
    for (const l of wrap(ctx, g.name, tw)) lines.push({ text: l, size: ns, bold: true, color: INK });
    const alias = (g.aliases ?? []).join(' · ');
    if (alias) {
      font(ctx, 8.5);
      for (const l of wrap(ctx, alias, tw)) lines.push({ text: l, size: small ? 7.5 : 8.5, color: MUTED });
    }
    const meal = [g.meal.trim() || NO_MEAL_LABEL, g.dietary.trim()].filter(Boolean).join(' · ');
    const ms = small ? 7.2 : 8;
    const mealColor = g.meal.trim() ? '#3d4a45' : '#8a5a1c';
    font(ctx, ms);
    const tailW = ctx.measureText(`  ·  ${meal}`).width;
    font(ctx, ns, { bold: true });
    const last = lines[lines.length - 1];
    if (oneLine && !alias && last && lines.length === 1 && ctx.measureText(last.text).width + tailW <= tw) last.tail = { text: `  ·  ${meal}`, size: ms, color: mealColor };
    else {
      font(ctx, ms);
      for (const l of wrap(ctx, meal, tw)) lines.push({ text: l, size: ms, color: mealColor });
    }
    const k = kidKind(g);
    if (k) tags.push({ text: k === 'hc' ? 'HIGH CHAIR' : 'CHILD', color: k === 'hc' ? KID_HC : KID });
  }
  const h = Math.max(badge ? BADGE * 2 + 2 : 0, lines.reduce((s, l) => s + l.size * 1.2, 0) + (tags.length ? 11 : 0)) + (small ? 2 : 4);
  return { seat, g, lines, tags, h, badge };
}

function drawEntry(ctx: CanvasRenderingContext2D, e: Entry, x: number, y: number, w: number, meals: Meals, mirror: boolean, center = false) {
  // badge = the chair: meal colour, child ring, seat number (left out where the entry sits by its chair)
  if (e.badge) {
    const bx = mirror ? x + w - BADGE : x + BADGE;
    drawChair(ctx, { x: bx, y: y + BADGE + 1 }, BADGE, e.g, meals, e.g ? initials(e.g.name) : '', 6.2);
  }
  const tx = e.badge ? (mirror ? x + w - BADGE * 2 - 6 : x + BADGE * 2 + 6) : center ? x + w / 2 : mirror ? x + w : x;
  ctx.textAlign = center && !e.badge ? 'center' : mirror ? 'right' : 'left';
  let yy = y + 2;
  for (const l of e.lines) {
    yy += l.size * 1.05;
    font(ctx, l.size, { bold: l.bold, italic: l.italic, serif: l.serif });
    ctx.fillStyle = l.color;
    if (!l.tail) ctx.fillText(l.text, tx, yy);
    else {
      // name, then "· meal" in smaller type on the same line
      const nameW = ctx.measureText(l.text).width;
      font(ctx, l.tail.size);
      const tailW = ctx.measureText(l.tail.text).width;
      const start = ctx.textAlign === 'right' ? tx - nameW - tailW : ctx.textAlign === 'center' ? tx - (nameW + tailW) / 2 : tx;
      const align: CanvasTextAlign = ctx.textAlign;
      ctx.textAlign = 'left';
      font(ctx, l.size, { bold: l.bold, italic: l.italic, serif: l.serif });
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, start, yy);
      font(ctx, l.tail.size);
      ctx.fillStyle = l.tail.color;
      ctx.fillText(l.tail.text, start + nameW, yy);
      ctx.textAlign = align;
    }
    yy += l.size * 0.17;
  }
  ctx.textAlign = 'left';
  if (e.tags.length) {
    yy += 2;
    let cx = mirror ? tx : tx;
    for (const tg of e.tags) {
      font(ctx, 6.8, { bold: true });
      const tw = ctx.measureText(tg.text).width + 8;
      const x0 = center && !e.badge ? cx - tw / 2 : mirror ? cx - tw : cx;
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
  /** H: the card's height when drawn taller than it needs (to match its row); the drawing is centred in it */
  draw: (pg: Page, x: number, y: number, w: number, H?: number) => void;
}

const DIR_ARROW: Record<Side, string> = { top: '▲', bottom: '▼', left: '◀', right: '▶' };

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

const HINT = 7; // pt
/** "▲ Table 4 白花天堂鳥" (or "▲ joined to Table 4 …"), wrapped to a width. */
function hintLines(ctx: CanvasRenderingContext2D, nb: { t: Table; joined: boolean } | undefined, dir: Side, w: number, short = false) {
  if (!nb) return [];
  const txt = `${DIR_ARROW[dir]} ${nb.joined ? 'joined to ' : ''}${nb.t.label}${hasTableName(nb.t) && !short ? ` ${tableTitle(nb.t).main}` : ''}`;
  font(ctx, HINT, { italic: true });
  return wrap(ctx, txt, w);
}
function drawHint(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, align: CanvasTextAlign) {
  ctx.fillStyle = '#56645e';
  font(ctx, HINT, { italic: true });
  ctx.textAlign = align;
  lines.forEach((l, k) => ctx.fillText(l, x, y + HINT + k * (HINT + 2)));
  ctx.textAlign = 'left';
}
const hintH = (lines: string[]) => (lines.length ? lines.length * (HINT + 2) + 2 : 0);

function tableSection(p: Project, t: Table, meals: Meals, byId: Map<string, Guest>, W: number, mctx: CanvasRenderingContext2D, big = false, hide: Partial<Record<Side, boolean>> = {}, dense = false): Section {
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
  const nb0 = neighbours(p, t);
  // neighbours already shown on the page (the tables stacked against this one) get no arrow
  const nb = Object.fromEntries(Object.entries(nb0).filter(([d]) => !hide[d as Side])) as typeof nb0;
  const { main, sub } = tableTitle(t);
  const filled = chairs.filter((c) => c.g).length;
  const kids = chairs.filter((c) => c.g && kidKind(c.g)).length;
  const hcs = chairs.filter((c) => c.g && kidKind(c.g) === 'hc').length;
  const meta = [hasTableName(t) ? t.label.toUpperCase() : '', `${filled}/${t.seats} SEATED`, kids ? `${kids} CHILD${kids > 1 ? 'REN' : ''}${hcs ? ` · ${hcs} HIGH CHAIR${hcs > 1 ? 'S' : ''}` : ''}` : ''].filter(Boolean).join('  ·  ');
  const compact = W < 300;
  const tight = compact || dense; // short header: English beside Chinese
  const PAD = compact ? 6 : SEC_PAD;
  const TS = compact ? 12.5 : big ? 17 : 14,
    SS = compact ? 8.5 : big ? 10.5 : 9.5,
    MS = compact ? 7.5 : 8;

  // header: Chinese name, English name, table number and counts (wrapped to fit)
  const IW = W - 2 * PAD;
  font(mctx, TS, { serif: true });
  const titleLines = wrap(mctx, main, IW);
  const mainW = mctx.measureText(titleLines[titleLines.length - 1]).width;
  font(mctx, SS, { serif: true, italic: true });
  // compact cards: the English name on the same line as the Chinese one when it fits
  const inline = tight && titleLines.length === 1 && !!sub && mainW + 8 + mctx.measureText(sub).width <= IW;
  const subLines = sub && !inline ? wrap(mctx, sub, IW) : [];
  font(mctx, MS, { bold: true });
  const metaLines = wrap(mctx, meta, IW);
  const headH = (tight ? 7 : PAD) + titleLines.length * (TS + 2) + subLines.length * (SS + 3) + metaLines.length * (MS + 3) + (tight ? 6 : 8);

  const order = (side: string) =>
    chairs
      .filter((c) => c.side === side)
      .sort((a, b) => (side === 'left' || side === 'right' ? a.w.y - b.w.y : side === 'around' ? a.i - b.i : a.w.x - b.w.x));
  const chairLabel = (g?: Guest) => (g ? initials(g.name) : '');

  let bodyH = 0;
  let drawBody: (ctx: CanvasRenderingContext2D, x: number, y: number) => void;

  if (vertical) {
    // [ LEFT SIDE list ] [ table, drawn as on the plan ] [ RIGHT SIDE list ]: each name level with its chair
    const longFt = t.shape === 'head' ? t.w : Math.max(t.w, t.h);
    const shortFt = Math.min(t.w, t.h);
    const nL = chairs.filter((c) => c.side === 'left').length,
      nR = chairs.filter((c) => c.side === 'right').length;
    // the drawing has a fixed width; it is stretched up and down only as far as the names beside it need
    // chairs at a fixed, readable size just outside a narrow drawing of the table
    const cr = compact ? 7.5 : big ? 11 : 9;
    const tableW = compact ? 16 : big ? 34 : 22;
    const diagW = tableW + 2 * (2 * cr + 9); // room for a double high-chair ring before the names
    const sx = tableW / shortFt;
    const colW = (W - 2 * PAD - diagW - (compact ? 8 : 12)) / 2;
    const L = order('left').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, colW, false, compact, dense) }));
    const R = order('right').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, colW, false, compact, dense) }));
    const sc = Math.max(sx, (2 * cr + 4) / (longFt / Math.max(1, nL, nR)), (Math.max(16, ...L.map((x) => x.e.h), ...R.map((x) => x.e.h)) + (compact ? 3 : 5)) / (longFt / Math.max(1, nL, nR)));
    const endW = Math.min(W - 2 * PAD, 170);
    const T = order('top').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, endW, false, compact, dense) }));
    const B = order('bottom').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, endW, false, compact, dense) }));
    const hL = hintLines(mctx, nb.left, 'left', colW, compact),
      hR = hintLines(mctx, nb.right, 'right', colW, compact),
      hT = hintLines(mctx, nb.top, 'top', compact ? diagW + 30 : W - 2 * PAD, compact),
      hB = hintLines(mctx, nb.bottom, 'bottom', W - 2 * PAD, compact);
    // compact cards: the "above" arrow sits in the heading row, between LEFT SIDE and RIGHT SIDE
    const topInRow = compact && hT.length === 1;
    // dense: "LEFT SIDE  ◀ Table 14 …" on one line when it fits
    font(mctx, 7.5, { bold: true });
    const headW = mctx.measureText('RIGHT SIDE').width + 8;
    font(mctx, HINT, { italic: true });
    const hintsInline = dense && hL.length <= 1 && hR.length <= 1 && (!hL[0] || mctx.measureText(hL[0]).width <= colW - headW) && (!hR[0] || mctx.measureText(hR[0]).width <= colW - headW);
    const headRow = hintsInline ? 12 : 10 + Math.max(hintH(hL), hintH(hR));
    const endRow = (list: typeof T) => (list.length ? Math.max(...list.map((x) => x.e.h)) + 4 : 0);
    const endPad = (has: boolean) => (has ? 2 * cr + 5 : 3);
    const diagH = longFt * sc + endPad(T.length > 0) + endPad(B.length > 0);
    const diagOff = (endPad(B.length > 0) - endPad(T.length > 0)) / 2;
    bodyH = headRow + (topInRow ? 0 : hintH(hT)) + endRow(T) + diagH + endRow(B) + hintH(hB) + (compact ? 0 : 4);
    drawBody = (ctx, x, y) => {
      const cx = x + W / 2;
      ctx.fillStyle = MUTED;
      font(ctx, 7.5, { bold: true });
      if (L.length) ctx.fillText('LEFT SIDE', x + PAD, y + 8);
      ctx.textAlign = 'right';
      if (R.length) ctx.fillText('RIGHT SIDE', x + W - PAD, y + 8);
      ctx.textAlign = 'left';
      // which table is beside this one, on each side
      if (hintsInline) {
        font(ctx, 7.5, { bold: true });
        drawHint(ctx, hL, x + PAD + headW, y + 0.8, 'left');
        drawHint(ctx, hR, x + W - PAD - headW, y + 0.8, 'right');
      } else {
        drawHint(ctx, hL, x + PAD, y + 10, 'left');
        drawHint(ctx, hR, x + W - PAD, y + 10, 'right');
      }
      let yy = y + headRow;
      if (topInRow) drawHint(ctx, hT, cx, y, 'center');
      else {
        drawHint(ctx, hT, cx, yy, 'center');
        yy += hintH(hT);
      }
      // end seats above the table
      const ends = (list: typeof T, yTop: number) => {
        const total = list.length * endW + (list.length - 1) * 8;
        list.forEach(({ e }, k) => drawEntry(ctx, { ...e, lines: e.lines }, cx - total / 2 + k * (endW + 8), yTop, endW, meals, false, true));
      };
      ends(T, yy);
      yy += endRow(T);
      const centreY = yy + diagH / 2 - diagOff;
      const map = (q: Pt): Pt => ({ x: cx + (q.x - t.x) * sx, y: centreY + (q.y - t.y) * sc });
      tablePath(ctx, t, map);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#3c4a45';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      // the table's number inside it
      ctx.save();
      ctx.translate(cx, centreY);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = MUTED;
      font(ctx, Math.min(7.5, shortFt * sx * 0.45), { bold: true });
      ctx.textAlign = 'center';
      ctx.fillText(hasTableName(t) ? t.label.toUpperCase() : '', 0, 3);
      ctx.restore();
      ctx.textAlign = 'left';
      // chairs just outside the table's edges, in their true order along each side
      const halfW = (shortFt * sx) / 2,
        halfL = (longFt * sc) / 2;
      const seatAt = (c: (typeof chairs)[number]): Pt => {
        const q = map(c.w);
        if (c.side === 'left') return { x: cx - halfW - 2 - cr, y: q.y };
        if (c.side === 'right') return { x: cx + halfW + 2 + cr, y: q.y };
        if (c.side === 'top') return { x: q.x, y: centreY - halfL - 2 - cr };
        return { x: q.x, y: centreY + halfL + 2 + cr };
      };
      for (const c of chairs) drawChair(ctx, seatAt(c), cr, c.g, meals, chairLabel(c.g), cr * 0.85);
      const place = (list: typeof L, side: 'left' | 'right') => {
        let lastBottom = -Infinity;
        for (const { c, e } of list) {
          const chair = seatAt(c);
          // centred on its chair (chairs are spaced for the tallest entry, so these never meet)
          const ey = Math.max(chair.y - e.h / 2, lastBottom + 3);
          lastBottom = ey + e.h;
          const ex = side === 'left' ? x + PAD : x + W - PAD - colW;
          drawEntry(ctx, e, ex, ey, colW, meals, side === 'left');
          ctx.strokeStyle = LINE;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(side === 'left' ? ex + colW + 2 : ex - 2, chair.y);
          ctx.lineTo(chair.x + (side === 'left' ? -1 : 1) * cr, chair.y);
          ctx.stroke();
        }
      };
      place(L, 'left');
      place(R, 'right');
      yy += diagH;
      ends(B, yy + 2);
      yy += endRow(B);
      drawHint(ctx, hB, cx, yy, 'center');
    };
  } else {
    // tables that run across the plan (and round ones): the drawing on top with neighbours around it,
    // then each side listed left → right, each guest with their chair's initials
    const hintW = nb.left || nb.right ? Math.min(90, W * 0.2) : 0;
    const diagMaxW = W - 2 * PAD - 2 * hintW;
    const ext = CHAIR_OFFSET + CHAIR_R;
    const longFt = Math.max(t.w, t.h) + 2 * ext;
    const shortFt = (t.shape === 'round' ? t.w : Math.min(t.w, t.h)) + 2 * ext;
    const sc = Math.min(big ? 26 : 16, diagMaxW / longFt);
    const diagH = shortFt * sc;
    const hT = hintLines(mctx, nb.top, 'top', W - 2 * PAD),
      hB = hintLines(mctx, nb.bottom, 'bottom', W - 2 * PAD),
      hL = hintLines(mctx, nb.left, 'left', hintW - 4),
      hR = hintLines(mctx, nb.right, 'right', hintW - 4);
    const groups: { label: string; list: ReturnType<typeof order> }[] = facing
      ? [
          { label: 'TOP SIDE  (left → right)', list: order('top') },
          { label: 'BOTTOM SIDE  (left → right)', list: order('bottom') },
          { label: 'LEFT END', list: order('left') },
          { label: 'RIGHT END', list: order('right') },
        ].filter((x) => x.list.length)
      : [{ label: 'AROUND THE TABLE (clockwise from the top)', list: order('around') }];
    const colGap = 14;
    const colW = (W - 2 * PAD - colGap) / 2;
    const cols = groups.map((gr) => ({ label: gr.label, entries: gr.list.map((c) => entryFor(mctx, c.i + 1, c.g, colW)) }));
    const colH = (c: { entries: Entry[] }) => 12 + c.entries.reduce((s2, e) => s2 + e.h + 3, 0);
    const rows: (typeof cols)[] = [];
    for (let i = 0; i < cols.length; i += 2) rows.push(cols.slice(i, i + 2));
    const listH = rows.reduce((s2, r) => s2 + Math.max(...r.map(colH)) + 6, 0);
    const diagBlock = hintH(hT) + Math.max(diagH, hintH(hL), hintH(hR)) + hintH(hB);
    bodyH = diagBlock + 10 + listH + 2;
    drawBody = (ctx, x, y) => {
      const cx = x + W / 2;
      drawHint(ctx, hT, cx, y, 'center');
      const cy = y + hintH(hT) + Math.max(diagH, hintH(hL), hintH(hR)) / 2;
      const map = (q: Pt): Pt => ({ x: cx + (q.x - t.x) * sc, y: cy + (q.y - t.y) * sc });
      drawHint(ctx, hL, x + PAD, cy - hintH(hL) / 2, 'left');
      drawHint(ctx, hR, x + W - PAD, cy - hintH(hR) / 2, 'right');
      tablePath(ctx, t, map);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#3c4a45';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      if (hasTableName(t)) {
        ctx.fillStyle = MUTED;
        font(ctx, Math.min(8, Math.min(t.w, t.h) * sc * 0.3), { bold: true });
        ctx.textAlign = 'center';
        ctx.fillText(t.label.toUpperCase(), cx, cy + 3);
        ctx.textAlign = 'left';
      }
      for (const c of chairs) drawChair(ctx, map(c.w), CHAIR_R * sc * 0.95, c.g, meals, chairLabel(c.g), Math.min(big ? 10 : 7.5, CHAIR_R * sc * 0.85));
      drawHint(ctx, hB, cx, cy + Math.max(diagH, hintH(hL), hintH(hR)) / 2 + 1, 'center');
      let yy = y + diagBlock + 10;
      for (const r of rows) {
        r.forEach((col, k) => {
          const lx = x + PAD + k * (colW + colGap);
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

  const h = headH + bodyH + (compact ? 6 : PAD);
  return {
    t,
    h,
    draw: (pg, x, y, w, H = h) => {
      const { ctx } = pg;
      ctx.fillStyle = SOFT;
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.roundRect(x, y, w, H, 7);
      ctx.fill();
      ctx.stroke();
      let yy = y + (tight ? 7 : PAD);
      ctx.fillStyle = INK;
      font(ctx, TS, { serif: true });
      for (const l of titleLines) ctx.fillText(l, x + PAD, (yy += TS + 1));
      if (inline) {
        ctx.fillStyle = '#3d4a45';
        font(ctx, SS, { serif: true, italic: true });
        ctx.fillText(sub, x + PAD + mainW + 8, yy);
      }
      ctx.fillStyle = '#3d4a45';
      font(ctx, SS, { serif: true, italic: true });
      for (const l of subLines) ctx.fillText(l, x + PAD, (yy += SS + 3));
      ctx.fillStyle = MUTED;
      font(ctx, MS, { bold: true });
      for (const l of metaLines) ctx.fillText(l, x + PAD, (yy += MS + 3));
      yy = y + headH - 4;
      ctx.strokeStyle = LINE;
      ctx.beginPath();
      ctx.moveTo(x + PAD, yy);
      ctx.lineTo(x + w - PAD, yy);
      ctx.stroke();
      drawBody(ctx, x, y + headH + Math.max(0, (H - h) / 2));
    },
  };
}

/** Short name for a table on the key: "3" for Table 3, "H1" for Head Table 1. */
const shortLabel = (t: Table) => {
  const n = t.label.match(/\d+/)?.[0] ?? t.label.slice(0, 3);
  return isHead(t) ? `H${n}` : n;
};

/**
 * A miniature of the seating area, top-right aligned at (right, y) within maxW × maxH: every table in
 * grey, this page's tables highlighted and numbered. Returns the height used.
 */
function locator(ctx: CanvasRenderingContext2D, p: Project, mine: Table[], right: number, y: number, maxW: number, maxH: number) {
  if (!p.tables.length) return 0;
  const pts = p.tables.flatMap((t) => tableFootprint(t));
  const pad = 3;
  const b = { x0: Math.min(...pts.map((q) => q.x)) - pad, y0: Math.min(...pts.map((q) => q.y)) - pad, x1: Math.max(...pts.map((q) => q.x)) + pad, y1: Math.max(...pts.map((q) => q.y)) + pad };
  const capH = 11;
  const s = Math.min(maxW / (b.x1 - b.x0), (maxH - capH) / (b.y1 - b.y0));
  const w = (b.x1 - b.x0) * s,
    h = (b.y1 - b.y0) * s;
  const x = right - w;
  const map = (q: Pt): Pt => ({ x: x + (q.x - b.x0) * s, y: y + capH + (q.y - b.y0) * s });
  ctx.fillStyle = MUTED;
  font(ctx, 7, { bold: true });
  ctx.textAlign = 'right';
  ctx.fillText('WHERE THESE TABLES ARE', right, y + 7);
  ctx.textAlign = 'left';
  ctx.save();
  ctx.fillStyle = '#fbfcfb';
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  ctx.roundRect(x - 3, y + capH - 3, w + 6, h + 6, 4);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(x - 3, y + capH - 3, w + 6, h + 6);
  ctx.clip();
  // the room's walls, faintly
  ctx.strokeStyle = '#c3ccc7';
  for (const e of p.elements) {
    if (e.kind !== 'wall') continue;
    const a = map({ x: e.x1, y: e.y1 }),
      c = map({ x: e.x2, y: e.y2 });
    ctx.lineWidth = Math.max(0.8, e.thickness * s);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(c.x, c.y);
    ctx.stroke();
  }
  const ids = new Set(mine.map((t) => t.id));
  for (const t of p.tables) {
    tablePath(ctx, t, map);
    ctx.fillStyle = ids.has(t.id) ? '#3d6b5c' : '#d5dbd8';
    ctx.fill();
  }
  // numbers on this page's tables
  for (const t of mine) {
    const c = map(t);
    const label = shortLabel(t);
    font(ctx, 6.5, { bold: true });
    const tw = ctx.measureText(label).width + 5;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#3d6b5c';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.roundRect(c.x - tw / 2, c.y - 5, tw, 10, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#3d6b5c';
    ctx.textAlign = 'center';
    ctx.fillText(label, c.x, c.y + 2.4);
    ctx.textAlign = 'left';
  }
  ctx.restore();
  return capH + h + 6;
}

type PagePlan = { kind: 'single' | 'row' | 'stack'; tables: Table[] };
const isHead = (t: Table) => t.shape === 'head' || /^head/i.test(t.label);
const runsUpDown = (t: Table) => {
  const facing = hasSides(t) || t.shape === 'head' ? screenSides(t) : null;
  return !!facing && (facing.top === 'left' || facing.top === 'right');
};

/**
 * Pages (all portrait), laid out the way the tables sit in the room:
 *  - tables pushed together end to end (a long row down the room) are stacked down the page, up to
 *    three per page, top to bottom as on the plan: every left-side guest down the page's left, every
 *    right-side guest down its right;
 *  - separate tables that stand side by side go side by side, up to three per page;
 *  - each head table, and each table running across the room, gets a page of its own.
 */
function planPages(p: Project): PagePlan[] {
  const plans: PagePlan[] = [];
  const groupOf = new Map<string, Table[]>();
  for (const g of joinedGroups(p.tables)) for (const t of g) groupOf.set(t.id, g);
  const done = new Set<string>();
  let row: Table[] = [];
  const flush = () => {
    for (let i = 0; i < row.length; i += 3) plans.push({ kind: 'row', tables: row.slice(i, i + 3) });
    row = [];
  };
  for (const t of sortTables(p.tables)) {
    if (done.has(t.id)) continue;
    if (isHead(t) || !runsUpDown(t)) {
      flush();
      plans.push({ kind: 'single', tables: [t] });
      done.add(t.id);
      continue;
    }
    const g = (groupOf.get(t.id) ?? [t]).filter((x) => !isHead(x) && runsUpDown(x));
    if (g.length > 1) {
      flush();
      const col = [...g].sort((a, b) => a.y - b.y);
      for (let i = 0; i < col.length; i += 3) plans.push({ kind: 'stack', tables: col.slice(i, i + 3) });
      col.forEach((x) => done.add(x.id));
    } else {
      row.push(t);
      done.add(t.id);
    }
  }
  flush();
  return plans;
}

function tablePages(p: Project, pw: number, ph: number, meals: Meals, byId: Map<string, Guest>) {
  const mctx = newPage(10, 10).ctx;
  const pages: Page[] = [];
  const GAP = 10;
  for (const plan of planPages(p)) {
    const PW = pw,
      PH = ph;
    const W = PW - 2 * M;
    const start = () => {
      const pg = newPage(PW, PH);
      const legendH = legend(mctx, p, meals, M, 0, W);
      legend(pg.ctx, p, meals, M, PH - 36 - legendH + 14, W);
      const head = header(pg, plan.kind === 'single' ? 'Table' : 'Tables', 'Sides and arrows as seen on the venue map · chairs show each guest’s initials');
      // where this page's tables are in the room: a small key in the top-right corner
      const keyH = locator(pg.ctx, p, plan.tables, PW - M, head + 2, 130, 100);
      pages.push(pg);
      return { pg, top: head, keyBottom: head + keyH + 12, bottom: PH - 36 - legendH - 2 };
    };
    if (plan.kind === 'single') {
      const { pg, top, keyBottom, bottom } = start();
      const s = tableSection(p, plan.tables[0], meals, byId, W, mctx, true);
      // centred on the page, below the venue key if they'd meet
      s.draw(pg, M, Math.max(keyBottom, top + (bottom - top - s.h) / 2), W);
      continue;
    }
    if (plan.kind === 'stack') {
      // one above the other, as they're pushed together in the room; full width, centred on the page
      const n = plan.tables.length;
      const secs = plan.tables.map((t, k) => tableSection(p, t, meals, byId, W, mctx, false, { top: k > 0, bottom: k < n - 1 }, true));
      let cur = start();
      const total = secs.reduce((a, s) => a + s.h, 0) + (n - 1) * 4;
      let y = Math.max(cur.keyBottom, cur.top + (cur.bottom - cur.top - total) / 2);
      for (const s of secs) {
        if (y + s.h > cur.bottom && y > cur.keyBottom) {
          cur = start();
          y = cur.keyBottom;
        }
        s.draw(cur.pg, M, y, W);
        y += s.h + 4;
      }
      continue;
    }
    // up to 3 side by side in a single row: same width and height, centred on the page
    const cw = (W - 2 * GAP) / 3;
    const secs = plan.tables.map((t) => tableSection(p, t, meals, byId, cw, mctx));
    const { pg, top, keyBottom, bottom } = start();
    const rh = Math.max(...secs.map((s) => s.h));
    const rowW = secs.length * cw + (secs.length - 1) * GAP;
    const x0 = M + (W - rowW) / 2;
    const y0 = Math.max(keyBottom, top + (bottom - top - rh) / 2);
    secs.forEach((s, k) => s.draw(pg, x0 + k * (cw + GAP), y0, cw, rh));
  }
  return pages;
}
