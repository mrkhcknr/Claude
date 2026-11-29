/**
 * Happiness report: how well the seating suits each guest and table, from the social graph.
 *
 * Guest score (0–100): the happiness points a guest gets where they sit, divided by the best they could
 * realistically get — their closest people seated at their table (the top two right beside them).
 * Raw points aren't comparable (someone with 12 friends always out-scores someone with 2); this is.
 *
 * Bands, most urgent first: Tension (seated with someone they're at odds with), Isolated (nobody they're
 * connected to at their table), Missing someone (< 50), Fine (50–79), Thriving (80+), and Not enough info
 * when the graph knows of nobody they're connected to.
 */
import type { Guest, Id, Project, Relation, Table } from './types';
import { combine, guestHappiness, happinessContext, seatMaps, type HappyItem } from './happiness';
import { effectOf } from './relations';
import { BOND_LABEL } from './relations';

export type Band = 'tension' | 'isolated' | 'missing' | 'fine' | 'thriving' | 'unknown';
export const BAND_LABEL: Record<Band, string> = {
  tension: 'Tension',
  isolated: 'Isolated',
  missing: 'Missing someone',
  fine: 'Fine',
  thriving: 'Thriving',
  unknown: 'Not enough info',
};
/** Most urgent first. */
export const BAND_ORDER: Band[] = ['tension', 'isolated', 'missing', 'fine', 'thriving', 'unknown'];

export interface GuestScore {
  g: Guest;
  tableId: Id;
  points: number;
  potential: number;
  /** 0–100, or null when there's nothing to go on */
  score: number | null;
  band: Band;
  reason: string;
  /** People they're connected to (by a drawn relationship or household) sitting at other tables */
  missing: { tableId: Id; people: Guest[]; label: string }[];
  tension: Guest[];
  /** No drawn relationships or household: the score comes from shared groups (tags) only */
  tagOnly: boolean;
}

export interface TableScore {
  t: Table;
  guests: GuestScore[];
  /** average guest score (guests with a score), or null */
  avg: number | null;
  weakest?: GuestScore;
  /** drawn ties with both people at this table */
  satisfied: number;
  /** drawn ties with one person here and the other at another table */
  split: number;
  tension: number;
}

export interface Missed {
  a: Id;
  b: Id;
  pairs: { x: Guest; y: Guest; r: Relation }[];
}

const AT_TABLE = new Set(['next', 'across', 'same']);
const pairKey = (a: Id, b: Id) => (a < b ? a + '|' + b : b + '|' + a);

export function happinessReport(p: Project) {
  const attending = p.guests.filter((g) => g.rsvp !== 'no');
  const ctx = happinessContext(p);
  const { seatOf, occupant } = seatMaps(p.seating);
  const tableOf = new Map<Id, Id>();
  for (const [t, arr] of Object.entries(p.seating)) for (const g of arr) if (g) tableOf.set(g, t);
  const byId = new Map(p.guests.map((g) => [g.id, g]));
  const tableById = new Map(p.tables.map((t) => [t.id, t]));
  const rel = new Map<string, Relation>();
  for (const r of p.relations) rel.set(pairKey(r.a, r.b), r);
  const party = new Map<string, Guest[]>();
  for (const g of attending) if (g.party) party.set(g.party, [...(party.get(g.party) ?? []), g]);

  // tags as people typed them ("Hickner Family"), for reasons
  const tagName = new Map<string, string>();
  for (const g of p.guests) for (const t of g.group.split(/[,;/|]/)) if (t.trim()) tagName.set(t.trim().toLowerCase(), t.trim());
  /** a drawn relationship or a household tie (not just a shared tag) */
  const closeTie = (a: Guest, b: Guest) => rel.has(pairKey(a.id, b.id)) || (!!a.party && a.party === b.party);
  const tieLabel = (a: Guest, b: Guest) => {
    const r = rel.get(pairKey(a.id, b.id));
    if (r?.contexts?.length) return r.contexts[0];
    if (r) return BOND_LABEL[r.kind].toLowerCase();
    return 'household';
  };

  const guests: GuestScore[] = [];
  for (const g of attending) {
    const tableId = tableOf.get(g.id);
    if (!tableId) continue;
    const t = tableById.get(tableId);
    const here = guestHappiness(ctx, g.id, seatOf, occupant, true);

    // the best they could get: their strongest ties at their table, the top two right beside them
    const links: number[][] = [];
    let known = 0;
    for (const o of attending) {
      if (o.id === g.id) continue;
      const l = ctx.pair(g.id, o.id);
      if (!l) continue;
      if (l.kind !== 'tag') known++;
      const P = ctx.P[l.kind];
      if (P.same * l.mult > 0 || P.next * l.mult > 0) links.push([P.next * l.mult, P.same * l.mult]);
    }
    links.sort((a, b) => b[0] - a[0]);
    const cap = Math.max(1, (t?.seats ?? 8) - 1);
    const potential = combine(links.slice(0, cap).map(([next, same], i) => ({ pts: i < 2 ? next : same })));
    // the score counts only the people at their own table (not the next table along a row)
    const atTable = here.items.filter((x: HappyItem) => AT_TABLE.has(x.prox));
    const atPoints = combine(atTable);
    const score = potential > 0 ? Math.round(100 * Math.max(0, Math.min(1, atPoints / potential))) : null;
    const tensionItems = here.items.filter((x) => x.pts < 0);
    const tension = tensionItems.map((x) => byId.get(x.other)!).filter(Boolean);

    // close ties sitting at other tables, grouped by table
    const away = new Map<Id, Guest[]>();
    for (const o of attending) {
      if (o.id === g.id || !closeTie(g, o)) continue;
      const r = rel.get(pairKey(g.id, o.id));
      if (r && (effectOf(r) === 'apart' || effectOf(r) === 'tension')) continue;
      const ot = tableOf.get(o.id);
      if (ot && ot !== tableId) away.set(ot, [...(away.get(ot) ?? []), o]);
    }
    const missing = [...away.entries()]
      .map(([tid, people]) => {
        const labels = people.map((o) => tieLabel(g, o));
        const top = labels.sort((a, b) => labels.filter((x) => x === b).length - labels.filter((x) => x === a).length)[0];
        return { tableId: tid, people, label: top };
      })
      .sort((a, b) => b.people.length - a.people.length);

    const band: Band = tension.length
      ? 'tension'
      : potential <= 0
        ? 'unknown'
        : !atTable.some((x) => x.pts > 0)
          ? 'isolated'
          : score! >= 80
            ? 'thriving'
            : score! >= 50
              ? 'fine'
              : 'missing';

    // a short, plain reason
    const parts: string[] = [];
    const sameTable = tensionItems.filter((x) => AT_TABLE.has(x.prox)).map((x) => byId.get(x.other)?.name).filter(Boolean);
    const nextTable = tensionItems.filter((x) => !AT_TABLE.has(x.prox)).map((x) => byId.get(x.other)?.name).filter(Boolean);
    if (sameTable.length) parts.push(`seated with ${sameTable.join(', ')} (tension)`);
    if (nextTable.length) parts.push(`at the next table along from ${nextTable.join(', ')} (tension)`);
    // a household of two with a child in it is parent and child, not partners
    const isChildPair = (x: HappyItem) => x.kind === 'partner' && (g.child || !!byId.get(x.other)?.child);
    const kindOf = (x: HappyItem) => (isChildPair(x) ? 'family' : x.kind);
    const partnerNext = atTable.some((x) => kindOf(x) === 'partner' && x.prox === 'next');
    if (partnerNext) parts.push('next to partner');
    else if (atTable.some((x) => kindOf(x) === 'partner')) parts.push('partner at table, not beside');
    const count = (k: string) => new Set(atTable.filter((x) => kindOf(x) === k && x.pts > 0).map((x) => x.other)).size;
    const kinds: [string, string, string][] = [
      ['family', 'family member', 'family members'],
      ['friend', 'friend', 'friends'],
      ['introduce', 'person to meet', 'people to meet'],
    ];
    for (const [k, one, many] of kinds) {
      const n = count(k);
      if (n) parts.push(`${n} ${n === 1 ? one : many} at table`);
    }
    const tagged = atTable.filter((x) => x.kind === 'tag' && x.pts > 0);
    if (tagged.length && parts.length < 3) {
      const tags = new Map<string, number>();
      for (const x of tagged) if (x.tag) tags.set(x.tag, (tags.get(x.tag) ?? 0) + 1);
      const [tag, n] = [...tags.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
      if (tag) parts.push(`${n} from ${tagName.get(tag) ?? tag} at table`);
    }
    if (missing.length) {
      const m = missing[0];
      parts.push(`missing ${m.people.length} at ${tableById.get(m.tableId)?.label ?? 'another table'} (${m.label})`);
    }
    if (band === 'isolated' && !missing.length) parts.push('no one they know at this table');
    if (band === 'unknown') parts.push('no relationships or shared groups recorded');
    const tagOnly = known === 0 && potential > 0;
    if (tagOnly) parts.push('based on shared groups only');

    guests.push({ g, tableId, points: here.points, potential, score, band, reason: parts.join(' · '), missing, tension, tagOnly });
  }

  // tables
  const tables: TableScore[] = p.tables.map((t) => {
    const gs = guests.filter((x) => x.tableId === t.id);
    const scored = gs.filter((x) => x.score !== null);
    const avg = scored.length ? Math.round(scored.reduce((a, x) => a + x.score!, 0) / scored.length) : null;
    const weakest = [...scored].sort((a, b) => a.score! - b.score!)[0];
    let satisfied = 0,
      split = 0,
      tension = 0;
    for (const r of p.relations) {
      const ta = tableOf.get(r.a),
        tb = tableOf.get(r.b);
      if (!ta || !tb || (ta !== t.id && tb !== t.id)) continue;
      const bad = effectOf(r) === 'apart' || effectOf(r) === 'tension';
      if (ta === tb) bad ? tension++ : satisfied++;
      else if (!bad) split++;
    }
    return { t, guests: gs, avg, weakest, satisfied, split, tension };
  });

  // missed connections: drawn (positive) ties split across tables, grouped by the pair of tables
  const missedMap = new Map<string, Missed>();
  for (const r of p.relations) {
    const eff = effectOf(r);
    if (eff === 'apart' || eff === 'tension') continue;
    const ta = tableOf.get(r.a),
      tb = tableOf.get(r.b);
    const x = byId.get(r.a),
      y = byId.get(r.b);
    if (!ta || !tb || ta === tb || !x || !y || x.rsvp === 'no' || y.rsvp === 'no') continue;
    const [a, b] = ta < tb ? [ta, tb] : [tb, ta];
    const k = a + '|' + b;
    const m = missedMap.get(k) ?? { a, b, pairs: [] };
    m.pairs.push(ta === a ? { x, y, r } : { x: y, y: x, r });
    missedMap.set(k, m);
  }
  const missed = [...missedMap.values()].sort((m1, m2) => m2.pairs.length - m1.pairs.length);

  const unseated = attending.filter((g) => !tableOf.has(g.id));
  const scored = guests.filter((x) => x.score !== null);
  const overall = scored.length ? Math.round(scored.reduce((a, x) => a + x.score!, 0) / scored.length) : null;
  return { guests, tables, missed, unseated, overall };
}

export type HappinessReport = ReturnType<typeof happinessReport>;
