/**
 * One colour scheme for chairs everywhere (floor plan, PDF, exports):
 *  - fill = the guest's meal (a fixed, print-friendly palette, most common meal first)
 *  - a thick ring = a child: blue without a high chair, purple with one (plus an "HC" tag)
 * Blue and purple are kept out of the meal palette so a ring is never mistaken for a meal.
 */
import type { Guest, Project } from './types';

export const MEAL_PALETTE = ['#b5523b', '#e09b3d', '#4f9a5a', '#3f8f8f', '#8c6d4f', '#7a8b2e', '#c9706f', '#5f7f9a'];
export const NO_MEAL = '#d5dbd8';
export const KID = '#2563eb';
export const KID_HC = '#9333ea';
export const NO_MEAL_LABEL = 'No meal chosen';

/** Meal → colour, most common meal first, so the same chart always gets the same colours. */
export function mealColors(p: Project) {
  const count = new Map<string, number>();
  for (const g of p.guests) if (g.rsvp !== 'no' && g.meal.trim()) count.set(g.meal.trim(), (count.get(g.meal.trim()) ?? 0) + 1);
  const meals = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([m]) => m);
  const map = new Map(meals.map((m, i) => [m, MEAL_PALETTE[i % MEAL_PALETTE.length]]));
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
