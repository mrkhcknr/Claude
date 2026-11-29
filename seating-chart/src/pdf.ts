/**
 * PDF exports, made entirely in the browser.
 *
 * Each page is drawn on a canvas at print resolution and stored in the PDF as an image. That keeps
 * Chinese flower names and guest names exact (the browser's own fonts draw them) without shipping
 * a multi-megabyte CJK font, and the result opens and prints the same everywhere.
 *
 *  - seatingChartPdf: the venue layout on a landscape page, then every table as a card
 *    (Chinese name, English name, table number, guests by seat with meals).
 *  - guestListPdf: the guest list as a table (name, table, seat, meal, dietary, RSVP),
 *    with a repeated header row and page numbers.
 */
import type { Project } from './types';
import { byLast, rsvpLabel, seatIndex, sideLabel, sortTables } from './exporters';
import { hasTableName, tableTitle } from './store';
import { KID, KID_HC, mealColors, NO_MEAL, kidKind } from './seatColors';
export { seatingChartPdf } from './pdfChart';

export type Paper = 'letter' | 'a4' | 'tabloid';
/** Page sizes in points (1/72 in), portrait. */
export const PAPER: Record<Paper, [number, number]> = { letter: [612, 792], a4: [595.28, 841.89], tabloid: [792, 1224] };
export const PAPER_LABEL: Record<Paper, string> = { letter: 'US Letter (8.5 × 11 in)', a4: 'A4', tabloid: 'Tabloid (11 × 17 in)' };

const DPI = 220;
const K = DPI / 72;
export const SERIF = `Georgia, 'Times New Roman', 'Songti TC', 'Noto Serif TC', 'Noto Serif CJK TC', 'PMingLiU', serif`;
export const SANS = `-apple-system, 'Segoe UI', 'Helvetica Neue', Arial, 'PingFang TC', 'Microsoft JhengHei', 'Noto Sans TC', 'Noto Sans CJK TC', sans-serif`;
export const INK = '#1f2a26',
  MUTED = '#6b7a74',
  LINE = '#d9e0dc',
  SOFT = '#f4f6f5',
  ACCENT = '#3d6b5c';

/** Split text into lines that fit a width: at spaces, between Chinese characters, and inside very long words. */
export function wrap(ctx: CanvasRenderingContext2D, s: string, w: number): string[] {
  // a Chinese character keeps any closing punctuation after it (）、，。」) on the same line
  const tokens = s.match(/[\u3000-\u9fff\uff00-\uffef][）)」』】、，。！？：；]*|[^\s\u3000-\u9fff\uff00-\uffef]+\s*|\s+/g) ?? [];
  const lines: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) lines.push(cur.trimEnd());
    cur = '';
  };
  for (let tok of tokens) {
    if (ctx.measureText(cur + tok.trimEnd()).width <= w) {
      cur += tok;
      continue;
    }
    if (cur.trim()) push();
    tok = tok.trimStart();
    // a single word wider than the line: break it by characters
    while (ctx.measureText(tok.trimEnd()).width > w && tok.length > 1) {
      let n = tok.length - 1;
      while (n > 1 && ctx.measureText(tok.slice(0, n)).width > w) n--;
      lines.push(tok.slice(0, n));
      tok = tok.slice(n);
    }
    cur = tok;
  }
  push();
  return lines.length ? lines : [''];
}
export const M = 40; // page margin, pt

// ---------- a canvas page, drawn in points ----------
export interface Page {
  w: number;
  h: number;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}
export function newPage(w: number, h: number): Page {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * K);
  canvas.height = Math.round(h * K);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(K, K);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = 'alphabetic';
  return { w, h, canvas, ctx };
}
export const font = (ctx: CanvasRenderingContext2D, size: number, opts: { serif?: boolean; bold?: boolean; italic?: boolean } = {}) =>
  (ctx.font = `${opts.italic ? 'italic ' : ''}${opts.bold ? '600 ' : ''}${size}px ${opts.serif ? SERIF : SANS}`);
/** Draw one line of text. Width is never cut: callers wrap long text with wrap() first. */
export function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, _maxW?: number, align: CanvasTextAlign = 'left') {
  void _maxW;
  ctx.textAlign = align;
  ctx.fillText(s, x, y);
  ctx.textAlign = 'left';
}
export function footer(pg: Page, left: string, n: number, total: number) {
  const { ctx } = pg;
  ctx.fillStyle = MUTED;
  font(ctx, 8);
  text(ctx, left, M, pg.h - 22, pg.w / 2);
  text(ctx, `Page ${n} of ${total}`, pg.w - M, pg.h - 22, undefined, 'right');
}
export const today = () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

// ---------- guest list ----------
export type GuestWho = 'attending' | 'invited' | 'all';
export type GuestSort = 'name' | 'table';

export async function guestListPdf(p: Project, paper: Paper = 'letter', opts: { who?: GuestWho; sort?: GuestSort } = {}) {
  const who = opts.who ?? 'attending';
  const [pw, ph] = PAPER[paper];
  const idx = seatIndex(p);
  let guests = p.guests.filter((g) => (who === 'attending' ? g.rsvp === 'yes' : who === 'invited' ? g.rsvp !== 'no' : true));
  const tableOrder = new Map(sortTables(p.tables).map((t, i) => [t.id, i]));
  guests = [...guests].sort(byLast);
  if (opts.sort === 'table')
    guests.sort((a, b) => {
      const sa = idx.get(a.id),
        sb = idx.get(b.id);
      const ta = sa ? tableOrder.get(sa.t.id)! : 1e9,
        tb = sb ? tableOrder.get(sb.t.id)! : 1e9;
      return ta - tb || (sa?.seat ?? 0) - (sb?.seat ?? 0) || byLast(a, b);
    });
  const showRsvp = who !== 'attending';
  // only columns with something in them
  const showSide = guests.some((g) => sideLabel(p, g));
  const showDiet = guests.some((g) => g.dietary.trim() || g.childSeat);

  // columns (fractions of the usable width)
  type Col = { key: string; label: string; w: number; align?: CanvasTextAlign };
  const cols: Col[] = [
    { key: 'n', label: '#', w: 0.045, align: 'right' },
    { key: 'name', label: 'Guest', w: 0.25 },
    { key: 'table', label: 'Table', w: 0.26 },
    { key: 'seat', label: 'Seat', w: 0.065, align: 'right' },
    { key: 'meal', label: 'Meal', w: 0.17 },
    ...(showDiet ? [{ key: 'diet', label: 'Dietary & needs', w: 0.13 }] : []),
    ...(showSide ? [{ key: 'side', label: 'Side', w: 0.1 }] : []),
    ...(showRsvp ? [{ key: 'rsvp', label: 'RSVP', w: 0.1 }] : []),
  ];
  const sum = cols.reduce((s, c) => s + c.w, 0);
  const usable = pw - 2 * M;
  const colX: number[] = [];
  let cx = M;
  for (const c of cols) {
    c.w = (c.w / sum) * usable;
    colX.push(cx);
    cx += c.w;
  }

  const headH = 22;
  const meals = mealColors(p);
  const mctx = newPage(10, 10).ctx;
  type Ln = { text: string; size: number; bold?: boolean; italic?: boolean; serif?: boolean; color: string };
  /** The lines in one cell, wrapped to its width (nothing is cut off). */
  const cell = (key: string, g: (typeof guests)[number], n: number, w: number): { lines: Ln[]; chip?: string; tag?: { text: string; color: string } } => {
    const s = idx.get(g.id);
    const out: Ln[] = [];
    const add = (str: string, ln: Omit<Ln, 'text'>) => {
      font(mctx, ln.size, ln);
      for (const t of wrap(mctx, str, w)) out.push({ ...ln, text: t });
    };
    switch (key) {
      case 'n':
        add(String(n + 1), { size: 8, color: MUTED });
        break;
      case 'name': {
        add(g.name, { size: 10, bold: true, color: INK });
        const alias = (g.aliases ?? []).join(', ');
        if (alias) add(alias, { size: 8, color: MUTED });
        const k = kidKind(g);
        if (k) return { lines: out, tag: { text: k === 'hc' ? 'HIGH CHAIR' : 'CHILD', color: k === 'hc' ? KID_HC : KID } };
        break;
      }
      case 'table':
        if (!s) add(g.rsvp === 'no' ? '—' : 'Not seated yet', { size: 9, italic: true, color: MUTED });
        else {
          const tt = tableTitle(s.t);
          add(tt.main, { size: 10, serif: true, color: INK });
          const line2 = [tt.sub, hasTableName(s.t) ? s.t.label : ''].filter(Boolean).join(' · ');
          if (line2) add(line2, { size: 8, italic: !!tt.sub, color: MUTED });
        }
        break;
      case 'seat':
        add(s ? String(s.seat) : '', { size: 9.5, color: INK });
        break;
      case 'meal':
        add(g.meal || 'Not chosen', { size: 9.5, color: g.meal ? INK : '#8a5a1c', italic: !g.meal });
        return { lines: out, chip: g.meal ? meals.of(g) : NO_MEAL };
      case 'diet':
        add([g.childSeat ? 'High chair' : '', g.dietary.trim()].filter(Boolean).join(' · '), { size: 9, color: INK });
        break;
      case 'side':
        add(sideLabel(p, g), { size: 8.5, color: MUTED });
        break;
      case 'rsvp':
        add(g.rsvp === 'yes' ? 'Coming' : rsvpLabel(g), { size: 8.5, bold: true, color: g.rsvp === 'yes' ? '#2f7a55' : g.rsvp === 'no' ? '#b54848' : '#a7741c' });
        break;
    }
    return { lines: out };
  };
  const pages: Page[] = [];
  let pg: Page | null = null;
  let y = 0;
  const startPage = (first: boolean) => {
    pg = newPage(pw, ph);
    const { ctx } = pg;
    y = M;
    if (first) {
      ctx.fillStyle = INK;
      font(ctx, 22, { serif: true });
      text(ctx, 'Guest list', M, y + 18);
      ctx.fillStyle = MUTED;
      font(ctx, 9.5);
      const whoLabel = who === 'attending' ? 'attending' : who === 'invited' ? 'attending or pending' : 'invited';
      for (const l of wrap(ctx, `${p.name} · ${guests.length} ${whoLabel} · ${opts.sort === 'table' ? 'by table' : 'A–Z by last name'} · ${today()}`, usable)) {
        text(ctx, l, M, y + 34);
        y += 12;
      }
      y += 36;
    }
    // header row (labels wrap in narrow columns)
    font(ctx, 8, { bold: true });
    const labels = cols.map((c) => wrap(ctx, c.label.toUpperCase(), c.w - 10));
    const hh = Math.max(headH, ...labels.map((l) => l.length * 10 + 10));
    ctx.fillStyle = ACCENT;
    ctx.fillRect(M, y, usable, hh);
    ctx.fillStyle = '#fff';
    cols.forEach((c, i) => labels[i].forEach((l, k) => text(ctx, l, c.align === 'right' ? colX[i] + c.w - 6 : colX[i] + 6, y + (hh - labels[i].length * 10) / 2 + 8 + k * 10, undefined, c.align)));
    y += hh;
    pages.push(pg);
  };
  startPage(true);
  guests.forEach((g, n) => {
    const cells = cols.map((c) => {
      const chipW = c.key === 'meal' ? 12 : 0;
      return cell(c.key, g, n, c.w - 12 - chipW);
    });
    const cellH = (cl: (typeof cells)[number]) => cl.lines.reduce((s, l) => s + l.size * 1.25, 0) + (cl.tag ? 12 : 0);
    const rowH = Math.max(22, ...cells.map(cellH)) + 8;
    if (y + rowH > ph - 44) startPage(false);
    const { ctx } = pg!;
    if (n % 2) {
      ctx.fillStyle = SOFT;
      ctx.fillRect(M, y, usable, rowH);
    }
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(M, y + rowH);
    ctx.lineTo(M + usable, y + rowH);
    ctx.stroke();
    cells.forEach((cl, i) => {
      const c = cols[i];
      let x = c.align === 'right' ? colX[i] + c.w - 6 : colX[i] + 6;
      // vertically centred in the row
      let yy = y + (rowH - cellH(cl)) / 2;
      if (cl.chip) {
        ctx.beginPath();
        ctx.arc(x + 4.5, yy + cl.lines[0].size * 0.9, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = cl.chip;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,.25)';
        ctx.lineWidth = 0.6;
        ctx.stroke();
        x += 13;
      }
      for (const l of cl.lines) {
        yy += l.size * 1.02;
        font(ctx, l.size, l);
        ctx.fillStyle = l.color;
        text(ctx, l.text, x, yy, undefined, c.align);
        yy += l.size * 0.23;
      }
      if (cl.tag) {
        font(ctx, 6.8, { bold: true });
        const tw = ctx.measureText(cl.tag.text).width + 8;
        ctx.fillStyle = cl.tag.color;
        ctx.beginPath();
        ctx.roundRect(x, yy + 2, tw, 9.5, 4.75);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(cl.tag.text, x + 4, yy + 9);
      }
    });
    y += rowH;
  });
  if (!guests.length) {
    const { ctx } = pg!;
    ctx.fillStyle = MUTED;
    font(ctx, 10, { italic: true });
    text(ctx, 'No guests to list.', M + 6, y + 18);
  }
  const total = pages.length;
  pages.forEach((x, i) => footer(x, `${p.name} · guest list`, i + 1, total));
  return toPdf(pages);
}

// ---------- a minimal PDF writer: one JPEG per page ----------
async function jpeg(c: HTMLCanvasElement) {
  const b = await new Promise<Blob>((res, rej) => c.toBlob((x) => (x ? res(x) : rej(new Error('Could not render the page'))), 'image/jpeg', 0.9));
  return new Uint8Array(await b.arrayBuffer());
}

export async function toPdf(pages: Page[]): Promise<Blob> {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (x: string | Uint8Array) => {
    const b = typeof x === 'string' ? enc.encode(x) : x;
    chunks.push(b);
    pos += b.length;
  };
  const obj = (n: number, body: () => void) => {
    offsets[n] = pos;
    push(`${n} 0 obj\n`);
    body();
    push('\nendobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  // objects: 1 catalog, 2 pages, then per page: page, contents, image
  const n = pages.length;
  const pageObj = (i: number) => 3 + i * 3;
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] >>`));
  for (let i = 0; i < n; i++) {
    const pg = pages[i];
    const img = await jpeg(pg.canvas);
    const w = pg.w.toFixed(2),
      h = pg.h.toFixed(2);
    obj(pageObj(i), () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${pageObj(i) + 2} 0 R >> >> /Contents ${pageObj(i) + 1} 0 R >>`));
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    obj(pageObj(i) + 1, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(pageObj(i) + 2, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${pg.canvas.width} /Height ${pg.canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`);
      push(img);
      push('\nendstream');
    });
    // let the page render before the next one (keeps the UI responsive on big lists)
    await new Promise((r) => setTimeout(r, 0));
  }
  const xref = pos;
  const total = 3 + n * 3;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}
