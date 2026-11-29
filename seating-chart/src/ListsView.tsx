import { useMemo, useState } from 'react';
import type { Guest } from './types';
import { hasTableName, setSelection, tableName, tableTitle, updateGuests, useStore } from './store';
import { guestMatcher, useFilters, activeCount, clearFilters } from './filters';
import { backupJson, catererCsv, fileBase, guestListCsv, layoutJson, mealSummary, planPng, planSvg, saveFile, seatingChartHtml, tablesCsv } from './exporters';
import { lastName } from './util';
import { Dialog, Icon, TextField } from './ui';
import { guestListPdf, PAPER_LABEL, seatingChartPdf, type GuestSort, type GuestWho, type Paper } from './pdf';
import { guestListCsvFor, guestListXlsx } from './guestExport';
import { SearchBox, FilterSheet } from './GuestPanel';
import type { Analysis } from './scoring';

type Tab = 'tables' | 'guests' | 'meals' | 'export';

export function ListsView({ analysis }: { analysis: Analysis }) {
  const [tab, setTab] = useState<Tab>('tables');
  return (
    <div className="stage">
      <div className="lists">
        <div className="lists-head">
          <h2>Lists & export</h2>
          <span className="spacer" />
          <div className="seg">
            {(
              [
                ['tables', 'By table'],
                ['guests', 'Guest list'],
                ['meals', 'Meals'],
                ['export', 'Export'],
              ] as [Tab, string][]
            ).map(([k, l]) => (
              <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        {tab === 'tables' && <ByTable analysis={analysis} />}
        {tab === 'guests' && <GuestTable analysis={analysis} />}
        {tab === 'meals' && <Meals />}
        {tab === 'export' && <ExportPanel />}
      </div>
    </div>
  );
}

function ByTable({ analysis }: { analysis: Analysis }) {
  const project = useStore((s) => s.project);
  const filters = useFilters();
  const matcher = useMemo(() => guestMatcher(project, filters, analysis.tableOf, analysis.discByGuest), [project, filters, analysis.tableOf]);
  const byId = useMemo(() => new Map(project.guests.map((g) => [g.id, g])), [project.guests]);
  const tables = [...project.tables].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  return (
    <>
      {activeCount(filters) > 0 && (
        <div className="filter-summary" style={{ marginBottom: 12 }}>
          Showing tables with matching guests · <button className="btn ghost sm" onClick={clearFilters}>Clear filters</button>
        </div>
      )}
      <div className="cards">
        {tables.map((t) => {
          const gs = (project.seating[t.id] ?? []).map((x) => (x ? byId.get(x) : undefined)).filter((g): g is Guest => !!g);
          if (matcher && !gs.some(matcher)) return null;
          const rep = analysis.reports.get(t.id);
          return (
            <section key={t.id} className="tcard">
              <header>
                <h3>
                  {tableTitle(t).main}
                  {tableTitle(t).sub && <span className="tsub">{tableTitle(t).sub}</span>}
                </h3>
                {hasTableName(t) && <span className="label">{t.label}</span>}
                <span className="spacer" style={{ flex: 1 }} />
                <span className="badge num">
                  {gs.length}/{t.seats}
                </span>
              </header>
              {gs.length ? (
                <ol>
                  {gs.map((g) => (
                    <li key={g.id} style={{ opacity: matcher && !matcher(g) ? 0.4 : 1 }}>
                      <button className="btn ghost sm" style={{ padding: '0 4px', fontWeight: 400 }} onClick={() => setSelection({ type: 'guest', ids: [g.id] })}>
                        {g.name}
                      </button>
                      {g.meal && <span className="meal"> · {g.meal}</span>}
                      {g.dietary && <span className="badge warn" style={{ marginLeft: 4 }}>{g.dietary}</span>}
                    </li>
                  ))}
                </ol>
              ) : (
                <span className="muted">No one seated yet</span>
              )}
              {rep && rep.conflicts.length > 0 && <span className="badge bad">{rep.conflicts.length} conflict(s)</span>}
            </section>
          );
        })}
      </div>
    </>
  );
}

type Col = 'name' | 'table' | 'meal' | 'dietary' | 'rsvp' | 'group';
function GuestTable({ analysis }: { analysis: Analysis }) {
  const project = useStore((s) => s.project);
  const filters = useFilters();
  const [open, setOpen] = useState(false);
  const [sort, setSort] = useState<{ c: Col; dir: 1 | -1 }>({ c: 'name', dir: 1 });
  const matcher = useMemo(() => guestMatcher(project, filters, analysis.tableOf, analysis.discByGuest), [project, filters, analysis.tableOf]);
  const tname = useMemo(() => new Map(project.tables.map((t) => [t.id, tableName(t)])), [project.tables]);
  const meals = useMemo(() => [...new Set(project.guests.map((g) => g.meal).filter(Boolean))].sort(), [project.guests]);
  const rows = useMemo(() => {
    const list = matcher ? project.guests.filter(matcher) : [...project.guests];
    const val = (g: Guest): string => {
      switch (sort.c) {
        case 'name':
          return (lastName(g.name) || g.name) + ' ' + g.name;
        case 'table':
          return tname.get(analysis.tableOf.get(g.id) ?? '') ?? '~';
        case 'meal':
          return g.meal || '~';
        case 'dietary':
          return g.dietary || '~';
        case 'rsvp':
          return g.rsvp;
        case 'group':
          return g.group || '~';
      }
    };
    return list.sort((a, b) => sort.dir * val(a).localeCompare(val(b), undefined, { numeric: true }));
  }, [project.guests, matcher, sort, tname, analysis.tableOf]);
  const th = (c: Col, l: string) => (
    <th onClick={() => setSort((s) => ({ c, dir: s.c === c ? (-s.dir as 1 | -1) : 1 }))} aria-sort={sort.c === c ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      {l} {sort.c === c ? (sort.dir === 1 ? '↑' : '↓') : ''}
    </th>
  );
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ maxWidth: 520, display: 'grid', gap: 8 }}>
        <SearchBox open={open} setOpen={setOpen} />
        {open && <FilterSheet project={project} analysis={analysis} />}
        <span className="muted num">
          {rows.length} of {project.guests.length} guests · edit meals and dietary notes right in the table
        </span>
      </div>
      <datalist id="meal-list-t">
        {meals.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <div className="table-wrap">
        <table className="tbl-grid">
          <thead>
            <tr>
              {th('name', 'Guest')}
              {th('table', 'Table')}
              {th('meal', 'Meal')}
              {th('dietary', 'Dietary')}
              {th('rsvp', 'RSVP')}
              {th('group', 'Groups')}
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.id}>
                <td>
                  <button className="btn ghost sm" style={{ padding: '0 4px' }} onClick={() => setSelection({ type: 'guest', ids: [g.id] })}>
                    {g.name}
                  </button>
                </td>
                <td>{tname.get(analysis.tableOf.get(g.id) ?? '') ?? <span className="muted">—</span>}</td>
                <td style={{ minWidth: 140 }}>
                  <TextField className="input" value={g.meal} list="meal-list-t" placeholder="—" onCommit={(v) => updateGuests([g.id], { meal: v })} />
                </td>
                <td style={{ minWidth: 160 }}>
                  <TextField className="input" value={g.dietary} placeholder="—" onCommit={(v) => updateGuests([g.id], { dietary: v })} />
                </td>
                <td>{g.rsvp === 'yes' ? 'Coming' : g.rsvp === 'no' ? 'Declined' : 'Pending'}</td>
                <td className="muted" style={{ maxWidth: 260 }}>
                  {g.group}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Meals() {
  const project = useStore((s) => s.project);
  const { meals, rows, totals } = useMemo(() => mealSummary(project), [project]);
  return (
    <div className="table-wrap">
      <table className="tbl-grid">
        <thead>
          <tr>
            <th>Table</th>
            <th>Guests</th>
            {meals.map((m) => (
              <th key={m}>{m}</th>
            ))}
            <th>Dietary notes</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.t.id}>
              <td>
                {tableTitle(r.t).main}
                {tableTitle(r.t).sub && <span className="tsub">{tableTitle(r.t).sub}</span>}
                {hasTableName(r.t) && <span className="muted"> · {r.t.label}</span>}
              </td>
              <td>{r.gs.length}</td>
              {r.counts.map((c, i) => (
                <td key={i}>{c || ''}</td>
              ))}
              <td style={{ fontSize: 12 }}>{r.dietary.join('; ')}</td>
            </tr>
          ))}
          <tr>
            <td>
              <b>Total</b>
            </td>
            <td>
              <b>{rows.reduce((a, r) => a + r.gs.length, 0)}</b>
            </td>
            {totals.map((c, i) => (
              <td key={i}>
                <b>{c}</b>
              </td>
            ))}
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function ExportPanel() {
  const project = useStore((s) => s.project);
  const base = fileBase(project);
  const [busy, setBusy] = useState('');
  const run = async (k: string, fn: () => Promise<void>) => {
    setBusy(k);
    try {
      await fn();
    } finally {
      setBusy('');
    }
  };
  const item = (k: string, icon: string, title: string, desc: string, fn: () => Promise<void>) => (
    <section className="tcard" key={k}>
      <header>
        <Icon name={icon} />
        <h3 style={{ fontSize: 19 }}>{title}</h3>
      </header>
      <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
        {desc}
      </p>
      <button className="btn" disabled={!!busy} onClick={() => run(k, fn)}>
        {busy === k ? <span className="spinner" /> : <Icon name="download" size="sm" />} Download
      </button>
    </section>
  );
  const [pdf, setPdf] = useState<'chart' | 'guests' | null>(null);
  const pdfItem = (k: 'chart' | 'guests', title: string, desc: string) => (
    <section className="tcard" key={'pdf-' + k}>
      <header>
        <Icon name="file" />
        <h3 style={{ fontSize: 19 }}>{title}</h3>
        <span className="badge">{k === 'guests' ? 'PDF · Excel · CSV' : 'PDF'}</span>
      </header>
      <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
        {desc}
      </p>
      <button className="btn primary" onClick={() => setPdf(k)}>
        <Icon name="download" size="sm" /> {k === 'guests' ? 'Download…' : 'Download PDF…'}
      </button>
    </section>
  );
  return (
    <div className="cards">
      {pdfItem('chart', 'Seating chart & venue layout', 'The whole venue, the seating area with first names, then every table drawn as it sits in the room with each guest beside their chair, colour-coded by meal, children marked. Ready to print or send to the venue.')}
      {pdfItem('guests', 'Guest list', 'Guests A–Z (or by table) with table name, meal, dietary needs and side: as a print-ready PDF table, or as an Excel or CSV file.')}
      <PdfDialog kind={pdf} onClose={() => setPdf(null)} />
      {item('chart', 'file', 'Seating chart', 'A single web page with the floor plan, tables, guest list A–Z and meal counts, to open in a browser.', () => saveFile(`${base}-seating-chart.html`, seatingChartHtml(project), 'text/html'))}
      {item('png', 'image', 'Floor plan image', 'High-resolution PNG of the room with table names and guest first names.', async () => saveFile(`${base}-floor-plan.png`, await planPng(project), 'image/png'))}
      {item('svg', 'image', 'Floor plan (vector)', 'SVG for a designer or stationer to restyle at any size.', () => saveFile(`${base}-floor-plan.svg`, planSvg(project), 'image/svg+xml'))}
      {item('guests', 'list', 'Guest list with tables & meals', 'CSV, A–Z by last name: table, seat, meal, dietary notes, RSVP, groups. Ready for escort cards or mail merge.', () => saveFile(`${base}-guests.csv`, guestListCsv(project), 'text/csv'))}
      {item('tables', 'list', 'Table lists', 'CSV, one row per seat in table order, for the venue coordinator.', () => saveFile(`${base}-tables.csv`, tablesCsv(project), 'text/csv'))}
      {item('meals', 'list', 'Caterer meal counts', 'CSV, meal counts per table with dietary notes and totals.', () => saveFile(`${base}-meals.csv`, catererCsv(project), 'text/csv'))}
      {item('backup', 'download', 'Full backup', 'Everything: guests, ties, room and seating. Keep a copy somewhere safe.', () => saveFile(`${base}-backup.json`, backupJson(project), 'application/json'))}
      {item('layout', 'layout', 'Room layout only', 'Walls, areas and tables without guests, to reuse or share with the venue.', () => saveFile(`${base}-layout.json`, layoutJson(project), 'application/json'))}
    </div>
  );
}

/** Options for the PDF exports: paper size, and for the guest list who to include and the order. */
function PdfDialog({ kind, onClose }: { kind: 'chart' | 'guests' | null; onClose: () => void }) {
  const project = useStore((s) => s.project);
  const [paper, setPaper] = useState<Paper>('letter');
  const [names, setNames] = useState(true);
  const [who, setWho] = useState<GuestWho>('attending');
  const [sort, setSort] = useState<GuestSort>('name');
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<'pdf' | 'xlsx' | 'csv'>('pdf');
  const base = fileBase(project);
  const isPdf = kind === 'chart' || format === 'pdf';
  async function go() {
    setBusy(true);
    try {
      if (kind === 'chart') await saveFile(`${base}-seating-chart.pdf`, await seatingChartPdf(project, paper, { names }), 'application/pdf');
      else if (format === 'xlsx') await saveFile(`${base}-guest-list.xlsx`, guestListXlsx(project, who, sort), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      else if (format === 'csv') await saveFile(`${base}-guest-list.csv`, guestListCsvFor(project, who, sort), 'text/csv');
      else await saveFile(`${base}-guest-list.pdf`, await guestListPdf(project, paper, { who, sort }), 'application/pdf');
      onClose();
    } finally {
      setBusy(false);
    }
  }
  const counts = { attending: project.guests.filter((g) => g.rsvp === 'yes').length, invited: project.guests.filter((g) => g.rsvp !== 'no').length, all: project.guests.length };
  return (
    <Dialog
      open={!!kind}
      onClose={onClose}
      title={kind === 'chart' ? 'Seating chart PDF' : 'Guest list'}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void go()}>
            {busy ? <span className="spinner" /> : <Icon name="download" size="sm" />} {busy ? 'Making file…' : `Download ${isPdf ? 'PDF' : format === 'xlsx' ? 'Excel' : 'CSV'}`}
          </button>
        </>
      }
    >
      {kind === 'guests' && (
        <label className="field">
          <span>Format</span>
          <select className="input" value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>
            <option value="pdf">PDF (to print)</option>
            <option value="xlsx">Excel (.xlsx)</option>
            <option value="csv">CSV (for any spreadsheet)</option>
          </select>
        </label>
      )}
      {isPdf && (
      <label className="field">
        <span>Paper</span>
        <select className="input" value={paper} onChange={(e) => setPaper(e.target.value as Paper)}>
          {(Object.keys(PAPER_LABEL) as Paper[]).map((k) => (
            <option key={k} value={k}>
              {PAPER_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      )}
      {kind === 'chart' ? (
        <>
          <label className="check">
            <input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} /> Show guests' first names beside their chairs on the floor plan
          </label>
          <p className="muted small" style={{ margin: 0 }}>
            Pages 1–2 are the venue and the seating area. The tables follow, drawn as they sit in the room, with each guest beside their chair. For a wall-size plan, choose Tabloid.
          </p>
        </>
      ) : (
        <>
          <label className="field">
            <span>Who to include</span>
            <select className="input" value={who} onChange={(e) => setWho(e.target.value as GuestWho)}>
              <option value="attending">Attending ({counts.attending})</option>
              <option value="invited">Attending and pending ({counts.invited})</option>
              <option value="all">Everyone invited, with RSVP ({counts.all})</option>
            </select>
          </label>
          <label className="field">
            <span>Order</span>
            <select className="input" value={sort} onChange={(e) => setSort(e.target.value as GuestSort)}>
              <option value="name">A–Z by last name (for escort cards and check-in)</option>
              <option value="table">By table (for the venue)</option>
            </select>
          </label>
        </>
      )}
    </Dialog>
  );
}
