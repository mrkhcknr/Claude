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
export const lastChartStats = { minNameFont: Infinity, overlaps: 0, pages: 0, small: [] as string[], sharedName: 0, scales: [] as string[], marks: [] as string[] };
(globalThis as { __chartStats?: typeof lastChartStats }).__chartStats = lastChartStats;

const WALL = '#2f3b37';
/** Allergies print in red everywhere */
export const ALLERGY = '#b42318';

// ---------------------------------------------------------------------------------------------
export async function seatingChartPdf(p: Project, paper: Paper = 'letter', opts: { names?: boolean } = {}) {
  const [pw, ph] = PAPER[paper];
  const meals = mealColors(p);
  const byId = new Map(p.guests.map((g) => [g.id, g]));
  const pages: Page[] = [];
  lastChartStats.minNameFont = Infinity;
  lastChartStats.overlaps = 0;
  lastChartStats.small = [];
  lastChartStats.scales = [];
  lastChartStats.marks = [];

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
function legend(ctx: CanvasRenderingContext2D, p: Project, meals: Meals, x: number, y: number, maxW: number, vertical = false) {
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
  if (vertical) {
    // one per line; returns the height, and the width needed in legendWidth
    let cy = y;
    legendWidth = 0;
    for (const it of items) {
      it.draw(x + 5.5, cy - 3);
      ctx.fillStyle = INK;
      font(ctx, 8.5);
      ctx.fillText(it.label, x + 14, cy);
      legendWidth = Math.max(legendWidth, 14 + ctx.measureText(it.label).width);
      cy += 13;
    }
    return cy - y;
  }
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
let legendWidth = 0;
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

  // tables and their titles (one shared set of title sizes for the page)
  const labelSz = sharedLabelSizes(ctx, p.tables, s);
  for (const t of p.tables) {
    tablePath(ctx, t, map);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = '#3c4a45';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    tableLabel(ctx, t, map, labelSz);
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
  // names: one size for the whole page (the size nearly every name fits at); only names with no room for
  // it are set smaller. A dry run finds that size, then the names are placed for real.
  const freeCache = new Map<number, [number, boolean]>();
  const placeNames = (cap: number, draw: boolean) => {
    placed.length = 0;
    const sizes: number[] = [];
    for (const [ci, c] of chairs.entries()) {
      if (!c.g) continue;
      const name = firstName(c.g.name) || c.g.name;
      // free distance (ft) in front of the chair before another table, chair or the map edge (worked out once)
      const start = { x: c.w.x + c.n.x * (CHAIR_R + 0.15), y: c.w.y + c.n.y * (CHAIR_R + 0.15) };
      let free = 0,
        byChair = false;
      const cached = freeCache.get(ci);
      if (cached) [free, byChair] = cached;
      else for (let d = 0; d <= 12; d += 0.1) {
        const q = { x: start.x + c.n.x * d, y: start.y + c.n.y * d };
        const blockChair = chairs.some((o) => o !== c && Math.hypot(o.w.x - q.x, o.w.y - q.y) < CHAIR_R * 1.05);
        const blockTable = foot.some((f) => inPoly(q, f.top));
        if (blockChair || blockTable || q.x < b.x0 || q.x > b.x1 || q.y < b.y0 || q.y > b.y1) {
          byChair = blockChair;
          break;
        }
        free = d;
      }
      freeCache.set(ci, [free, byChair]);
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
        let size = Math.min(cap, o.len / w10, across / 1.15 - (o.shift ? 0.8 : 0));
        let b2 = box(size, o.shift);
        while (size > 2.6 && !clear(b2)) b2 = box((size -= 0.2), o.shift);
        if (clear(b2) && size > f) {
          f = size;
          bx = b2;
        }
      }
      if (!f) {
        f = 2.6;
        if (draw) lastChartStats.overlaps++;
      }
      sizes.push(f);
      if (draw) {
        lastChartStats.minNameFont = Math.min(lastChartStats.minNameFont, f);
        if (f < cap - 0.05) lastChartStats.small.push(`${name}@${c.t.label}:${f.toFixed(1)}<${cap.toFixed(1)}`);
      }
      placed.push(bx);
      if (!draw) continue;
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
    return sizes;
  };
  if (names) {
    // the largest size at which every name fits (all the same size); if none down to 4 pt, the size
    // that leaves the fewest names smaller
    let shared = 4,
      fewest = Infinity;
    for (let U = 6.5; U >= 4 - 1e-9; U -= 0.25) {
      const sizes = placeNames(U, false);
      const short = sizes.filter((x) => x < U - 0.01).length;
      if (short < fewest) (fewest = short), (shared = U);
      if (!short) break;
    }
    placeNames(shared, true);
    lastChartStats.sharedName = shared;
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

/** How big a table's title lines can be and still sit inside the table (Chinese, English, number). */
function labelFit(ctx: CanvasRenderingContext2D, t: Table, s: number) {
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
  return {
    main,
    en,
    num,
    depth,
    fMain: Math.min(fitW(main, 11, { serif: true }), depth * 0.5),
    fEn: en ? Math.min(fitW(en, 7, { serif: true, italic: true }), depth * 0.26) : Infinity,
    fNum: num ? Math.min(fitW(num, 6, { bold: true }), depth * 0.2) : Infinity,
  };
}

/** Shared title sizes for a page: every table's Chinese name the same size, and likewise English and numbers. */
function sharedLabelSizes(ctx: CanvasRenderingContext2D, tables: Table[], s: number) {
  const fits = tables.map((t) => labelFit(ctx, t, s));
  let fMain = Math.min(...fits.map((f) => f.fMain));
  let fEn = Math.min(...fits.map((f) => f.fEn));
  let fNum = Math.min(...fits.map((f) => f.fNum));
  // a line too small to read is left out everywhere rather than squeezed in
  if (!Number.isFinite(fEn) || fEn < 3.4) fEn = 0;
  if (!Number.isFinite(fNum) || fNum < 3.2) fNum = 0;
  const minDepth = Math.min(...fits.map((f) => f.depth));
  const total = () => fMain * 1.05 + (fEn ? fEn * 1.25 : 0) + (fNum ? fNum * 1.35 : 0);
  while (total() > minDepth && fMain > 4) fMain -= 0.25;
  if (total() > minDepth) (fNum = 0), (fEn = 0);
  return { fMain, fEn, fNum, total: total() };
}

/** Chinese name, English beneath, table number: along the long side, at the page's shared sizes. */
function tableLabel(ctx: CanvasRenderingContext2D, t: Table, map: (q: Pt) => Pt, sz: ReturnType<typeof sharedLabelSizes>) {
  const { main, sub } = tableTitle(t);
  const en = sub.replace(/\(.*?\)/g, '').trim();
  const num = hasTableName(t) ? t.label.toUpperCase() : '';
  const fMain = sz.fMain,
    fEn = en ? sz.fEn : 0,
    fNum = num ? sz.fNum : 0;
  const total = fMain * 1.05 + (fEn ? fEn * 1.25 : 0) + (fNum ? fNum * 1.35 : 0);
  const round = t.shape === 'round' || t.shape === 'square';
  const c = map(t);
  let la = ((t.rotation % 180) + 180) % 180;
  if (la > 90) la -= 180;
  const along = !round && t.w / Math.max(0.1, t.h) > 1.4;
  ctx.save();
  ctx.translate(c.x, c.y);
  if (along) ctx.rotate((la * Math.PI) / 180);
  ctx.textAlign = 'center';
  let y = -total / 2 + fMain * 0.85;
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
  /** the child tag is drawn on the name's line */
  inlineTag?: boolean;
}

const SEC_PAD = 10;
/** Guest names are one size on a page: the smallest any name on it needs (set while a page is laid out). */
const nameSize: { forced?: number; min: number } = { min: Infinity };
const BADGE = 8;

function entryFor(ctx: CanvasRenderingContext2D, seat: number, g: Guest | undefined, w: number, badge = true, small = false, oneLine = false): Entry {
  const lines: Entry['lines'] = [];
  const tags: Entry['tags'] = [];
  const tw = badge ? w - BADGE * 2 - 6 : w;
  if (!g) {
    lines.push({ text: 'Empty seat', size: 8.5, italic: true, color: MUTED });
  } else {
    // full name: shrink a little rather than break a word in two (unless the page has fixed one size for all)
    let ns = nameSize.forced ?? (small ? 8.5 : 9);
    const longestWord = () => Math.max(...g.name.split(/\s+/).map((wd) => ctx.measureText(wd).width));
    font(ctx, ns, { bold: true });
    if (nameSize.forced === undefined) while (ns > 7 && longestWord() > tw) font(ctx, (ns -= 0.25), { bold: true });
    nameSize.min = Math.min(nameSize.min, ns);
    for (const l of wrap(ctx, g.name, tw)) lines.push({ text: l, size: ns, bold: true, color: INK });
    const alias = (g.aliases ?? []).join(' · ');
    if (alias) {
      font(ctx, 8.5);
      for (const l of wrap(ctx, alias, tw)) lines.push({ text: l, size: small ? 7.5 : 8.5, color: MUTED });
    }
    const meal = g.meal.trim() || NO_MEAL_LABEL;
    const ms = small ? 7.2 : 8;
    const mealColor = g.meal.trim() ? '#3d4a45' : '#8a5a1c';
    font(ctx, ms);
    const tailW = ctx.measureText(meal).width;
    font(ctx, ns, { bold: true });
    const last = lines[lines.length - 1];
    // one line: the name next to the chair, the meal out at the edge of the page
    const k0 = kidKind(g);
    font(ctx, 6.8, { bold: true });
    const tagW = k0 ? ctx.measureText(k0 === 'hc' ? 'HIGH CHAIR' : 'CHILD').width + 12 : 0;
    font(ctx, ns, { bold: true });
    if (oneLine && !alias && last && lines.length === 1 && ctx.measureText(last.text).width + tagW + 14 + tailW <= tw) last.tail = { text: meal, size: ms, color: mealColor };
    else {
      font(ctx, ms);
      for (const l of wrap(ctx, meal, tw)) lines.push({ text: l, size: ms, color: mealColor });
    }
    // allergies (in red) and dietary restrictions, on their own short lines under the name
    const ns2 = small ? 7.2 : 7.8;
    const allergy = g.allergies?.trim();
    if (allergy) {
      font(ctx, ns2, { bold: true });
      for (const l of wrap(ctx, `⚠ Allergy: ${allergy}`, tw)) lines.push({ text: l, size: ns2, bold: true, color: ALLERGY });
    }
    if (g.dietary.trim()) {
      font(ctx, ns2, { italic: true });
      for (const l of wrap(ctx, `Diet: ${g.dietary.trim()}`, tw)) lines.push({ text: l, size: ns2, italic: true, color: '#3d4a45' });
    }
    const k = kidKind(g);
    if (k) tags.push({ text: k === 'hc' ? 'HIGH CHAIR' : 'CHILD', color: k === 'hc' ? KID_HC : KID });
  }
  const inlineTag = !!lines[0]?.tail && tags.length > 0; // the tag sits beside the name on one-line entries
  const h = Math.max(badge ? BADGE * 2 + 2 : 0, lines.reduce((s, l) => s + l.size * 1.2, 0) + (tags.length && !inlineTag ? 11 : 0)) + (small ? 2 : 4);
  return { seat, g, lines, tags, h, badge, inlineTag };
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
    else if (center && !e.badge) {
      ctx.fillText(`${l.text}  ·  ${l.tail.text}`, tx, yy);
    } else {
      // the name beside the chair; the meal lined up along the outside edge
      const align: CanvasTextAlign = ctx.textAlign;
      ctx.fillText(l.text, tx, yy);
      if (e.inlineTag) {
        const nameW = ctx.measureText(l.text).width;
        const tg = e.tags[0];
        font(ctx, 6.8, { bold: true });
        const tw = ctx.measureText(tg.text).width + 8;
        const x0 = mirror ? tx - nameW - 5 - tw : tx + nameW + 5;
        ctx.fillStyle = tg.color;
        ctx.beginPath();
        ctx.roundRect(x0, yy - 7.5, tw, 9.5, 4.75);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'left';
        ctx.fillText(tg.text, x0 + 4, yy - 0.5);
        ctx.textAlign = align;
      }
      font(ctx, l.tail.size);
      ctx.fillStyle = l.tail.color;
      ctx.textAlign = mirror ? 'left' : 'right';
      ctx.fillText(l.tail.text, mirror ? x : x + w, yy);
      ctx.textAlign = align;
    }
    yy += l.size * 0.17;
  }
  ctx.textAlign = 'left';
  if (e.tags.length && !e.inlineTag) {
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
  /** header height (title block), so cards in a row can line their contents up */
  headH: number;
  /** H: the card's height when drawn taller than it needs (to match its row); head: a shared header height */
  draw: (pg: Page, x: number, y: number, w: number, H?: number, head?: number) => void;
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

const TURN: Record<Side, Side> = { top: 'right', right: 'bottom', bottom: 'left', left: 'top' };

function tableSection(p: Project, t0: Table, meals: Meals, byId: Map<string, Guest>, W: number, mctx: CanvasRenderingContext2D, big = false, hide: Partial<Record<Side, boolean>> = {}, dense = false, turn = false): Section {
  // turn: a table running across the room is drawn a quarter turn clockwise so its long sides fall on the
  // page's left and right; its sides are then labelled by where they are on the venue map
  const t: Table = turn ? { ...t0, rotation: t0.rotation + 90 } : t0;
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
  const nbReal = neighbours(p, t0);
  const nb0: typeof nbReal = turn ? Object.fromEntries(Object.entries(nbReal).map(([d, v]) => [TURN[d as Side], v])) : nbReal;
  // neighbours already shown on the page (the tables stacked against this one) get no arrow
  // the corner key shows where every table is, so cards carry no arrows to other tables
  const nb = Object.fromEntries(Object.entries(nb0).filter(([d]) => !hide[d as Side] && false)) as typeof nb0;
  const { main, sub } = tableTitle(t);
  const filled = chairs.filter((c) => c.g).length;
  const kids = chairs.filter((c) => c.g && kidKind(c.g)).length;
  const hcs = chairs.filter((c) => c.g && kidKind(c.g) === 'hc').length;
  const meta = [hasTableName(t) ? t.label.toUpperCase() : '', `${filled}/${t.seats} SEATED`, kids ? `${kids} CHILD${kids > 1 ? 'REN' : ''}${hcs ? ` · ${hcs} HIGH CHAIR${hcs > 1 ? 'S' : ''}` : ''}` : '', turn ? 'DRAWN TURNED ¼ TO FIT · RUNS LEFT–RIGHT ON THE MAP' : ''].filter(Boolean).join('  ·  ');
  const sideName: Record<Side, string> = turn
    ? { left: 'BOTTOM SIDE (MAP)', right: 'TOP SIDE (MAP)', top: 'LEFT END (MAP)', bottom: 'RIGHT END (MAP)' }
    : { left: 'LEFT SIDE', right: 'RIGHT SIDE', top: 'TOP END', bottom: 'BOTTOM END' };
  const compact = W < 300;
  const tight = compact || dense; // short header: English beside Chinese
  const PAD = compact ? 6 : SEC_PAD;
  const TS = compact ? 12.5 : big ? 17 : 14,
    SS = compact ? 8.5 : big ? 10.5 : 9.5,
    MS = compact ? 7.5 : 8;

  // header: Chinese name, English name, table number and counts (wrapped to fit)
  const IW = W - 2 * PAD;
  // dense cards: Chinese name, English name and counts all on one line when they fit
  font(mctx, TS, { serif: true });
  const mainW1 = mctx.measureText(main).width;
  font(mctx, SS, { serif: true, italic: true });
  const subW1 = sub ? mctx.measureText(sub).width + 8 : 0;
  font(mctx, MS, { bold: true });
  const oneLineHead = dense && mainW1 + subW1 + 16 + mctx.measureText(meta).width <= IW;
  font(mctx, TS, { serif: true });
  const titleLines = wrap(mctx, main, IW);
  const mainW = mctx.measureText(titleLines[titleLines.length - 1]).width;
  font(mctx, SS, { serif: true, italic: true });
  // compact cards: the English name on the same line as the Chinese one when it fits
  const inline = tight && titleLines.length === 1 && !!sub && mainW + 8 + mctx.measureText(sub).width <= IW;
  const subLines = sub && !inline ? wrap(mctx, sub, IW) : [];
  font(mctx, MS, { bold: true });
  const metaLines = oneLineHead ? [] : wrap(mctx, meta, IW);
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
    const cr = compact ? 7.5 : big ? 11 : dense ? 8 : 9;
    const tableW = compact ? 16 : big ? 34 : 22;
    const diagW = tableW + 2 * (2 * cr + 9); // room for a double high-chair ring before the names
    const sx = tableW / shortFt;
    const colW = (W - 2 * PAD - diagW - (compact ? 8 : 12)) / 2;
    const L = order('left').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, colW, false, compact, dense) }));
    const R = order('right').map((c) => ({ c, e: entryFor(mctx, c.i + 1, c.g, colW, false, compact, dense) }));
    const sc = Math.max(sx, (2 * cr + 3) / (longFt / Math.max(1, nL, nR)), (Math.max(14, ...L.map((x) => x.e.h), ...R.map((x) => x.e.h)) + (compact || dense ? 3 : 5)) / (longFt / Math.max(1, nL, nR)));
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
    const headW = Math.max(mctx.measureText(sideName.left).width, mctx.measureText(sideName.right).width) + 8;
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
      if (L.length) ctx.fillText(sideName.left, x + PAD, y + 8);
      ctx.textAlign = 'right';
      if (R.length) ctx.fillText(sideName.right, x + W - PAD, y + 8);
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

  const h = headH + bodyH + (compact || dense ? 5 : PAD);
  return {
    t,
    h,
    headH,
    draw: (pg, x, y, w, H = h, head?: number) => {
      const hd = head ?? headH;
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
      if (oneLineHead) {
        ctx.fillStyle = MUTED;
        font(ctx, MS, { bold: true });
        ctx.textAlign = 'right';
        ctx.fillText(meta, x + w - PAD, yy);
        ctx.textAlign = 'left';
      }
      ctx.fillStyle = '#3d4a45';
      font(ctx, SS, { serif: true, italic: true });
      for (const l of subLines) ctx.fillText(l, x + PAD, (yy += SS + 3));
      ctx.fillStyle = MUTED;
      font(ctx, MS, { bold: true });
      for (const l of metaLines) ctx.fillText(l, x + PAD, (yy += MS + 3));
      yy = y + hd - 4;
      ctx.strokeStyle = LINE;
      ctx.beginPath();
      ctx.moveTo(x + PAD, yy);
      ctx.lineTo(x + w - PAD, yy);
      ctx.stroke();
      // in a row the contents start at the same height in every card
      drawBody(ctx, x, y + hd + (head !== undefined ? 0 : Math.max(0, (H - h) / 2)));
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

type PagePlan = { kind: 'row' | 'stack'; tables: Table[]; turn: boolean };
const isHead = (t: Table) => t.shape === 'head' || /^head/i.test(t.label);
const runsUpDown = (t: Table) => {
  const facing = hasSides(t) || t.shape === 'head' ? screenSides(t) : null;
  return !!facing && (facing.top === 'left' || facing.top === 'right');
};

/**
 * Pages (portrait), laid out like the room:
 *  - tables pushed together end to end are stacked down the page in their order in the room (a whole
 *    row on one page when it fits), so every left-side guest runs down the page's left and every
 *    right-side guest down its right. Rows running across the room are turned a quarter turn first.
 *  - separate tables standing side by side go side by side, up to three per page.
 */
function planPages(p: Project): PagePlan[] {
  const plans: PagePlan[] = [];
  const groupOf = new Map<string, Table[]>();
  for (const g of joinedGroups(p.tables)) for (const t of g) groupOf.set(t.id, g);
  const done = new Set<string>();
  let row: Table[] = [];
  const flush = () => {
    for (let i = 0; i < row.length; i += 3) plans.push({ kind: 'row', tables: row.slice(i, i + 3), turn: false });
    row = [];
  };
  for (const t of sortTables(p.tables)) {
    if (done.has(t.id)) continue;
    const up = runsUpDown(t) || t.shape === 'round' || t.shape === 'oval';
    const g = (groupOf.get(t.id) ?? [t]).filter((x) => runsUpDown(x) === runsUpDown(t));
    if (g.length > 1 || !up) {
      flush();
      // top to bottom as on the plan; turned rows read left to right on the plan, top to bottom here
      const col = [...g].sort((a, b) => (up ? a.y - b.y : a.x - b.x));
      plans.push({ kind: 'stack', tables: col, turn: !up && t.shape !== 'round' && t.shape !== 'oval' });
      col.forEach((x) => done.add(x.id));
    } else {
      row.push(t);
      done.add(t.id);
    }
  }
  flush();
  return plans;
}

/**
 * Page title on the left; in the top-right corner, one boxed panel with the "where these tables are"
 * key and the colour key side by side (measured first, so nothing in it overlaps). Returns where content starts.
 */
function tablePageHeader(pg: Page, p: Project, tables: Table[], title: string, sub: string, meals: Meals) {
  const { ctx } = pg;
  const top = 22,
    pad = 8,
    gap = 28;
  // measure the colour key
  const scratch = newPage(10, 10).ctx;
  const legH = legend(scratch, p, meals, 0, 0, 0, true);
  const legW = legendWidth;
  const capH = 11;
  const mapW = 112,
    mapH = Math.max(70, legH + capH);
  const boxW = pad + mapW + gap + legW + pad,
    boxH = pad + Math.max(mapH, legH + capH) + pad - 2;
  const bx = pg.w - M - boxW,
    by = top;
  ctx.fillStyle = '#fbfcfb';
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 6);
  ctx.fill();
  ctx.stroke();
  locator(ctx, p, tables, bx + pad + mapW, by + pad, mapW, mapH);
  // a divider between the two halves
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(bx + pad + mapW + gap / 2, by + pad);
  ctx.lineTo(bx + pad + mapW + gap / 2, by + boxH - pad);
  ctx.stroke();
  ctx.fillStyle = MUTED;
  font(ctx, 7, { bold: true });
  ctx.fillText('COLOUR KEY', bx + pad + mapW + gap, by + pad + 7);
  legend(ctx, p, meals, bx + pad + mapW + gap, by + pad + capH + 9, 0, true);
  // title and note on the left, never running under the panel
  const leftW = bx - M - 14;
  let size = 20;
  font(ctx, size, { serif: true });
  while (size > 12 && ctx.measureText(title).width > leftW) font(ctx, --size, { serif: true });
  ctx.fillStyle = INK;
  ctx.fillText(title, M, M + 15);
  ctx.fillStyle = MUTED;
  font(ctx, 8.5);
  const lines = wrap(ctx, sub, leftW);
  lines.forEach((l, k) => ctx.fillText(l, M, M + 30 + k * 11));
  const textBottom = M + 30 + (lines.length - 1) * 11 + 6;
  return Math.max(textBottom, by + boxH) + 10;
}

type Mark = { label: string; dir: Side };

/**
 * Room features worth pointing to (fireplace, courtyard): an arrow on every page whose tables are close to
 * the feature (within 18 ft of its edge), pointing the way it lies from those tables (turned with the
 * drawing on turned pages).
 */
function landmarksFor(p: Project, plans: PagePlan[]) {
  const out = new Map<number, Mark[]>();
  for (const e of p.elements) {
    if (e.kind !== 'zone' || !/fireplace|courtyard/i.test(e.label)) continue;
    const r = { x0: e.x - e.w / 2, x1: e.x + e.w / 2, y0: e.y - e.h / 2, y1: e.y + e.h / 2 };
    const nearest = (q: Pt) => ({ x: Math.max(r.x0, Math.min(r.x1, q.x)), y: Math.max(r.y0, Math.min(r.y1, q.y)) });
    plans.forEach((pl, i) => {
      const pts = pl.tables.flatMap((t) => tableFootprint(t));
      const gap = Math.min(...pts.map((q) => {
        const n = nearest(q);
        return Math.hypot(n.x - q.x, n.y - q.y);
      }));
      if (gap > 18) return;
      const c = { x: pl.tables.reduce((a, t) => a + t.x, 0) / pl.tables.length, y: pl.tables.reduce((a, t) => a + t.y, 0) / pl.tables.length };
      const n = nearest(c);
      const dx = n.x - c.x,
        dy = n.y - c.y;
      let dir: Side = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top';
      if (pl.turn) dir = TURN[dir];
      out.set(i, [...(out.get(i) ?? []), { label: e.label, dir }]);
      lastChartStats.marks.push(`${pl.tables.map((t) => t.label).join(',')}: ${e.label} ${dir}`);
    });
  }
  return out;
}

/** "Outer courtyard ▶" beside the tables on the page: in the side margin, or above / below them. */
function drawMarks(pg: Page, marks: Mark[], x: number, y: number, w: number, h: number) {
  const { ctx } = pg;
  const ACC = '#3d6b5c';
  for (const m of marks) {
    const label = m.label.toUpperCase();
    font(ctx, 8, { bold: true });
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = ACC;
    if (m.dir === 'left' || m.dir === 'right') {
      const cx = m.dir === 'right' ? x + w + M / 2 : x - M / 2,
        cy = y + h / 2;
      // the label reads along the margin, the arrow points out of the page
      ctx.save();
      ctx.translate(cx + (m.dir === 'right' ? -4 : 4), cy - 14);
      ctx.rotate(m.dir === 'right' ? Math.PI / 2 : -Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.fillText(label, m.dir === 'right' ? -tw / 2 - 6 : tw / 2 + 6, 3);
      ctx.restore();
      const s = m.dir === 'right' ? 1 : -1;
      ctx.beginPath();
      ctx.moveTo(cx - s * 6, cy - 10);
      ctx.lineTo(cx + s * 8, cy);
      ctx.lineTo(cx - s * 6, cy + 10);
      ctx.closePath();
      ctx.fill();
    } else {
      const cx = x + w / 2,
        cy = m.dir === 'top' ? y - 10 : y + h + 14;
      ctx.textAlign = 'center';
      ctx.fillText(`${m.dir === 'top' ? '▲' : '▼'} ${label}`, cx, cy);
      ctx.textAlign = 'left';
    }
  }
}

function tablePages(p: Project, pw: number, ph: number, meals: Meals, byId: Map<string, Guest>) {
  const mctx = newPage(10, 10).ctx;
  const pages: Page[] = [];
  const GAP = 10;
  const W = pw - 2 * M;
  const bottom = ph - 40;
  const sub = 'Chairs show each guest’s initials, coloured by meal';
  const start = (tables: Table[], title: string) => {
    const pg = newPage(pw, ph);
    const top = tablePageHeader(pg, p, tables, title, sub, meals);
    pages.push(pg);
    return { pg, top };
  };
  const title = (ts: Table[]) => (ts.length === 1 ? ts[0].label : `${ts[0].label} – ${ts[ts.length - 1].label.replace(/^(Head )?Table /, '')}`);

  const plans = planPages(p);
  const marks = landmarksFor(p, plans);
  for (const [pi, plan] of plans.entries()) {
    const pageMarks = marks.get(pi) ?? [];
    // build a page's cards twice if needed, so every guest name on the page is the same size
    const build = <T,>(make: () => T) => {
      nameSize.forced = undefined;
      nameSize.min = Infinity;
      let out = make();
      const base = plan.kind === 'row' ? 8.5 : 9;
      if (nameSize.min < base) {
        nameSize.forced = nameSize.min;
        out = make();
      }
      nameSize.forced = undefined;
      return out;
    };
    if (plan.kind === 'stack') {
      // one above the other, as they're pushed together in the room: the whole row on one page (shrunk a
      // little if it's just too tall), otherwise split as evenly as possible (a table is never split)
      const n = plan.tables.length;
      const secs = build(() => plan.tables.map((t, k) => tableSection(p, t, meals, byId, W, mctx, false, { top: k > 0, bottom: k < n - 1 }, true, plan.turn)));
      const avail = bottom - tablePageHeader(newPage(pw, ph), p, plan.tables, 'x', sub, meals); // below the title and the corner panel
      const total = secs.reduce((a, s2) => a + s2.h + 4, -4);
      const MIN_SCALE = 0.8;
      const parts = total <= avail || avail / total >= MIN_SCALE ? 1 : Math.ceil(total / avail);
      const per = Math.ceil(n / parts);
      for (let i = 0; i < n; i += per) {
        const chunk = secs.slice(i, i + per);
        const ts = plan.tables.slice(i, i + per);
        const cur = start(ts, title(ts));
        const h = chunk.reduce((a, s2) => a + s2.h + 4, -4);
        // everything on the page shrinks by the same amount, so sizes stay consistent
        const f = Math.min(1, (bottom - cur.top) / h);
        const sw = W * f,
          sh = h * f;
        const x0 = M + (W - sw) / 2;
        const y0 = cur.top + Math.max(0, (bottom - cur.top - sh) / 2);
        drawMarks(cur.pg, pageMarks, x0, y0, sw, sh);
        const { ctx } = cur.pg;
        ctx.save();
        ctx.translate(x0, y0);
        ctx.scale(f, f);
        let y = 0;
        for (const s2 of chunk) {
          s2.draw(cur.pg, 0, y, W);
          y += s2.h + 4;
        }
        ctx.restore();
        lastChartStats.scales.push(`${title(ts)}:${f.toFixed(2)}`);
      }
      continue;
    }
    // separate tables side by side, same width and height, centred on the page
    const cw = (W - 2 * GAP) / 3;
    const secs = build(() => plan.tables.map((t) => tableSection(p, t, meals, byId, cw, mctx)));
    const { pg, top } = start(plan.tables, title(plan.tables));
    const head = Math.max(...secs.map((s2) => s2.headH));
    const rh = Math.max(...secs.map((s2) => s2.h - s2.headH)) + head;
    const rowW = secs.length * cw + (secs.length - 1) * GAP;
    const x0 = M + (W - rowW) / 2;
    const y0 = top + Math.max(0, (bottom - top - rh) / 2);
    secs.forEach((s2, k) => s2.draw(pg, x0 + k * (cw + GAP), y0, cw, rh, head));
    drawMarks(pg, pageMarks, M, y0, W, rh);
  }
  return pages;
}
