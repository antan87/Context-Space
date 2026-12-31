import { clockText, dateTimeText, daysBefore } from '../../lib/time.js';

/** "14:32" today, "Yesterday 14:32", "30 Dec, 14:32", and with the year for another one. */
export function messageTime(at: number, today: number): string {
  const days = daysBefore(at, today);
  if (days === 0) return clockText(at);
  if (days === 1) return `Yesterday ${clockText(at)}`;
  return dateTimeText(at, { year: new Date(at).getFullYear() !== new Date(today).getFullYear() });
}
