import { useMemo, useState } from 'react';
import type { Id } from './types';
import { focusGuest, seatAtTable, setSelection, setView, tableTitle, toast, useStore } from './store';
import { BAND_LABEL, BAND_ORDER, happinessReport, type Band, type GuestScore, type TableScore } from './happyReport';
import { BOND_LABEL } from './relations';
import { Icon } from './ui';

type Tab = 'tables' | 'guests' | 'missed';

/**
 * How well the seating suits each guest and table, from the social graph. Leads with what needs attention:
 * the lowest tables first, guests by band (tension, isolated, missing someone), and relationships split
 * across tables. Scores are 0–100: the points a guest gets at their table against the best they could get.
 */
export function HappinessView() {
  const project = useStore((s) => s.project);
  const report = useMemo(() => happinessReport(project), [project]);
  const [tab, setTab] = useState<Tab>('tables');
  const [band, setBand] = useState<Band | 'all'>('all');
  const counts = useMemo(() => {
    const c = Object.fromEntries(BAND_ORDER.map((b) => [b, 0])) as Record<Band, number>;
    for (const g of report.guests) c[g.band]++;
    return c;
  }, [report]);
  const missedTies = report.missed.reduce((a, m) => a + m.pairs.length, 0);

  return (
    <div className="stage">
      <div className="lists happy">
        <div className="lists-head">
          <h2>Happiness</h2>
          <span className="spacer" />
          <div className="seg">
            {(
              [
                ['tables', 'By table'],
                ['guests', 'Guests'],
                ['missed', `Missed connections${missedTies ? ` (${missedTies})` : ''}`],
              ] as [Tab, string][]
            ).map(([k, l]) => (
              <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
                {l}
              </button>
            ))}
          </div>
        </div>

        <div className="happy-summary">
          <div className="happy-overall">
            <span className="num">{report.overall ?? '—'}</span>
            <span className="muted small">average guest score</span>
          </div>
          <div className="happy-bands">
            {BAND_ORDER.filter((b) => counts[b]).map((b) => (
              <button key={b} className={`band-chip band-${b}`} onClick={() => (setBand(b), setTab('guests'))} title={`Show ${BAND_LABEL[b].toLowerCase()} guests`}>
                {BAND_LABEL[b]} <b className="num">{counts[b]}</b>
              </button>
            ))}
            {report.unseated.length > 0 && <span className="muted small">{report.unseated.length} not seated yet (not scored)</span>}
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Each guest's score compares the people near them with the best their relationships, household and groups would allow. It's only as good as the social graph: guests with no
            relationships drawn are scored from shared groups alone.
          </p>
        </div>

        {tab === 'tables' && <TablesTab tables={report.tables} />}
        {tab === 'guests' && <GuestsTab guests={report.guests} band={band} setBand={setBand} counts={counts} />}
        {tab === 'missed' && <MissedTab missed={report.missed} />}
      </div>
    </div>
  );
}

const Bar = ({ v }: { v: number | null }) => (
  <span className="happy-bar" aria-hidden>
    <span style={{ width: `${v ?? 0}%`, background: v === null ? 'var(--line-2)' : v >= 80 ? 'var(--ok)' : v >= 50 ? 'var(--warn, #c9a227)' : 'var(--bad)' }} />
  </span>
);

const Band = ({ b }: { b: Band }) => <span className={`band-chip band-${b} static`}>{BAND_LABEL[b]}</span>;

function tableLabel(project: ReturnType<typeof useStore.getState>['project'], id: Id) {
  const t = project.tables.find((x) => x.id === id);
  return t ? t.label : 'another table';
}

function TablesTab({ tables }: { tables: TableScore[] }) {
  const [open, setOpen] = useState<Id | null>(null);
  const rows = [...tables].filter((t) => t.guests.length).sort((a, b) => (a.avg ?? 999) - (b.avg ?? 999));
  return (
    <div className="hv-list">
      {rows.map((t) => {
        const { main, sub } = tableTitle(t.t);
        const isOpen = open === t.t.id;
        return (
          <section key={t.t.id} className={`happy-table ${isOpen ? 'open' : ''}`}>
            <button className="happy-table-head" onClick={() => setOpen(isOpen ? null : t.t.id)} aria-expanded={isOpen}>
              <span className="happy-name">
                <b>{main}</b> <i className="muted">{sub}</i>
                <span className="muted small"> · {t.t.label}</span>
              </span>
              <span className="happy-score">
                <Bar v={t.avg} /> <b className="num">{t.avg ?? '—'}</b>
              </span>
              <span className="happy-weak small">
                {t.weakest ? (
                  <>
                    lowest: {t.weakest.g.name} <b className="num">{t.weakest.score}</b>
                  </>
                ) : (
                  ''
                )}
              </span>
              <span className="happy-ties small" title="Relationships at this table · split to other tables · tension">
                <span className="ok">✓ {t.satisfied}</span> <span className="warn">✗ {t.split}</span> {t.tension > 0 && <span className="bad">⚠ {t.tension}</span>}
              </span>
              <Icon name={isOpen ? 'chevronLeft' : 'chevron'} size="sm" />
            </button>
            {isOpen && (
              <div className="happy-guests">
                {[...t.guests]
                  .sort((a, b) => BAND_ORDER.indexOf(a.band) - BAND_ORDER.indexOf(b.band) || (a.score ?? 0) - (b.score ?? 0))
                  .map((g) => (
                    <GuestRow key={g.g.id} gs={g} showTable={false} />
                  ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function GuestsTab({ guests, band, setBand, counts }: { guests: GuestScore[]; band: Band | 'all'; setBand: (b: Band | 'all') => void; counts: Record<Band, number> }) {
  const rows = guests
    .filter((g) => band === 'all' || g.band === band)
    .sort((a, b) => BAND_ORDER.indexOf(a.band) - BAND_ORDER.indexOf(b.band) || (a.score ?? 101) - (b.score ?? 101) || a.g.name.localeCompare(b.g.name));
  return (
    <>
      <div className="happy-filters">
        <button className={`band-chip ${band === 'all' ? 'on' : ''}`} onClick={() => setBand('all')}>
          All <b className="num">{guests.length}</b>
        </button>
        {BAND_ORDER.filter((b) => counts[b]).map((b) => (
          <button key={b} className={`band-chip band-${b} ${band === b ? 'on' : ''}`} onClick={() => setBand(b)}>
            {BAND_LABEL[b]} <b className="num">{counts[b]}</b>
          </button>
        ))}
      </div>
      <div className="hv-list">
        {rows.map((g) => (
          <GuestRow key={g.g.id} gs={g} showTable />
        ))}
        {!rows.length && <p className="muted">No guests in this group.</p>}
      </div>
    </>
  );
}

function GuestRow({ gs, showTable }: { gs: GuestScore; showTable: boolean }) {
  const project = useStore((s) => s.project);
  const show = () => {
    setSelection({ type: 'guest', ids: [gs.g.id] });
    setView('plan');
    focusGuest(gs.g.id);
  };
  const moveNear = (tableId: Id) => {
    const n = seatAtTable([gs.g.id], tableId);
    toast(n ? `Moved ${gs.g.name} to ${tableLabel(project, tableId)}` : `${tableLabel(project, tableId)} is full: make room there first`, !!n);
  };
  return (
    <div className="happy-guest">
      <span className="happy-score">
        <Bar v={gs.score} /> <b className="num">{gs.score ?? '—'}</b>
      </span>
      <span className="happy-who">
        <b>{gs.g.name}</b>
        {showTable && <span className="muted small"> · {tableLabel(project, gs.tableId)}</span>}
        <span className="happy-reason small muted">{gs.reason}</span>
      </span>
      <Band b={gs.band} />
      <span className="happy-actions">
        {gs.missing.length > 0 && (
          <select
            className="input"
            value=""
            onChange={(e) => e.target.value && moveNear(e.target.value)}
            aria-label={`Move ${gs.g.name} to a table with people they know`}
            title="Move to a table with people they know"
          >
            <option value="">Move near…</option>
            {gs.missing.map((m) => (
              <option key={m.tableId} value={m.tableId}>
                {tableLabel(project, m.tableId)}: {m.people.map((x) => x.name.split(' ')[0]).join(', ')}
              </option>
            ))}
          </select>
        )}
        <button className="btn sm ghost" onClick={show} title="Show on the floor plan">
          <Icon name="plan" size="sm" /> Show
        </button>
      </span>
    </div>
  );
}

function MissedTab({ missed }: { missed: ReturnType<typeof happinessReport>['missed'] }) {
  const project = useStore((s) => s.project);
  if (!missed.length) return <p className="muted">Every relationship you've drawn has both people at the same table.</p>;
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <p className="muted small" style={{ margin: 0 }}>
          Relationships drawn in the social graph whose two people sit at different tables, grouped by the tables they're split between.
        </p>
        <button className="btn sm primary" onClick={() => window.dispatchEvent(new Event('app:autoseat'))}>
          <Icon name="wand" size="sm" /> Improve seating…
        </button>
      </div>
      <div className="hv-list">
        {missed.map((m) => (
          <section key={m.a + m.b} className="happy-table open">
            <div className="happy-table-head static">
              <span className="happy-name">
                <b>
                  {tableLabel(project, m.a)} ↔ {tableLabel(project, m.b)}
                </b>
              </span>
              <span className="small muted">
                {m.pairs.length} relationship{m.pairs.length === 1 ? '' : 's'} split
              </span>
            </div>
            <div className="happy-guests">
              {m.pairs.map(({ x, y, r }) => (
                <div key={r.id} className="happy-pair small">
                  <b>{x.name}</b> <span className="muted">({tableLabel(project, m.a)})</span> — <b>{y.name}</b> <span className="muted">({tableLabel(project, m.b)})</span>
                  <span className="muted"> · {BOND_LABEL[r.kind].toLowerCase()}{r.contexts?.length ? ` · ${r.contexts.join(', ')}` : ''}</span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
