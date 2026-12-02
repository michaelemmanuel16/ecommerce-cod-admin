// The date card of F-1050: five presets (Reports offers these; `week` is for Marketing). "Today" is the store's calendar day (Settings > Business zone); the dates are plain calendar days.
import { storeDayParts } from '../../utils/format';

export type Preset = 'today' | 'week' | 'last7' | 'month' | 'lastMonth' | 'custom';
export interface DayRange { from: string; to: string }

export const PRESETS: Array<{ id: Preset; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'last7', label: 'Last 7 days' },
  { id: 'month', label: 'This month' },
  { id: 'lastMonth', label: 'Last month' },
  { id: 'custom', label: 'Custom' },
];

const DAY = 86_400_000;
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number): Date => new Date(Date.UTC(y, m, d));

/** This month runs from the 1st to today (the mockup's "1-17 Oct"), not to the end of the month. */
export function presetRange(preset: Exclude<Preset, 'custom'>, now: Date = new Date()): DayRange {
  const { y, m, d } = storeDayParts(now);
  const today = utc(y, m, d);
  switch (preset) {
    case 'today': return { from: iso(today), to: iso(today) };
    case 'week': return { from: iso(new Date(+today - ((today.getUTCDay() + 6) % 7) * DAY)), to: iso(today) }; // Monday to today
    case 'last7': return { from: iso(new Date(+today - 6 * DAY)), to: iso(today) };
    case 'month': return { from: iso(utc(y, m, 1)), to: iso(today) };
    case 'lastMonth': return { from: iso(utc(y, m - 1, 1)), to: iso(utc(y, m, 0)) };
  }
}
