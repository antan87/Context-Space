/** When the day of this time began. */
export const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);

/** "14:32" today, "Yesterday 14:32", "Dec 7, 14:32", and with the year for another one. */
export function messageTime(at: number, today: number): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = midnight(at);
  if (day === today) return time;
  // Noon yesterday is yesterday also when the clocks change.
  if (day === midnight(today - 12 * 3_600_000)) return `Yesterday ${time}`;
  const sameYear = when.getFullYear() === new Date(today).getFullYear();
  return `${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`;
}
