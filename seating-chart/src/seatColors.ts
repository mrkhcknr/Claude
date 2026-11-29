/**
 * One colour scheme for chairs everywhere (floor plan, PDF, exports):
 *  - fill = the guest's meal (a fixed, print-friendly palette, most common meal first)
 *  - a ring = a child: a single blue ring without a high chair, a double orange ring with one
 * Blue and orange are far apart in hue and in darkness, and single vs double tells them apart in black and white.
 */
import type { Guest, Project } from './types';

export const MEAL_PALETTE = ['#c98a2e', '#5f7f9a', '#b07aa1', '#6d8f3a', '#9c5f3f', '#4c7c7a', '#c9706f', '#77808a'];
export const NO_MEAL = '#d5dbd8';
export const KID = '#1d4ed8';
/** Orange, the opposite of blue, and drawn as a double ring: tells apart even on a poor or black-and-white printer. */
export const KID_HC = '#ea580c';
export const NO_MEAL_LABEL = 'No meal chosen';

/** Colours that match what the dish is, so they're easy to tell apart and remember. */
const BY_NAME: [RegExp, string][] = [
  // beef and pork differ in darkness as well as hue, so they stay apart on any printer (and in grey)
  [/beef|steak|short ?rib|brisket/i, '#8e2b1c'], // dark red-brown
  [/pork/i, '#f2c230'], // light gold
  [/veg|vegan|plant|tofu|mushroom|risotto/i, '#4f9a5a'], // green
  [/fish|salmon|cod|seabass|sea bass|halibut|shrimp|prawn|lobster/i, '#2a9d8f'], // teal
  [/chicken|poultry|duck/i, '#7f5fa0'], // purple
  [/lamb/i, '#8c6d4f'], // brown
  [/kid|child/i, '#7a8b2e'], // olive
];

/** Meal → colour: by what the dish is where we can tell, otherwise from a palette, most common meal first. */
export function mealColors(p: Project) {
  const count = new Map<string, number>();
  for (const g of p.guests) if (g.rsvp !== 'no' && g.meal.trim()) count.set(g.meal.trim(), (count.get(g.meal.trim()) ?? 0) + 1);
  const meals = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([m]) => m);
  const map = new Map<string, string>();
  const used = new Set<string>();
  for (const m of meals) {
    const hit = BY_NAME.find(([re, c]) => re.test(m) && !used.has(c));
    if (hit) map.set(m, hit[1]), used.add(hit[1]);
  }
  const free = MEAL_PALETTE.filter((c) => !used.has(c) && !BY_NAME.some(([, x]) => x === c));
  let k = 0;
  for (const m of meals) if (!map.has(m)) map.set(m, free[k++ % free.length] ?? MEAL_PALETTE[k % MEAL_PALETTE.length]);
  return {
    meals,
    count,
    of: (g: Pick<Guest, 'meal'>) => map.get(g.meal.trim()) ?? NO_MEAL,
  };
}

export type KidKind = 'kid' | 'hc' | null;
export const kidKind = (g: Pick<Guest, 'child' | 'childSeat'>): KidKind => (g.child ? (g.childSeat ? 'hc' : 'kid') : null);
export const KID_LABEL = { kid: 'Child (no high chair)', hc: 'Child with high chair' } as const;

/** Readable ink on a coloured chair. */
export function inkOn(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255,
    g = (n >> 8) & 255,
    b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 165 ? '#1f2a26' : '#ffffff';
}
