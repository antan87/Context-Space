import type { Vendor, WidgetContent, WidgetStarter } from '../../../../src/shared/dashboard.js';

export { chartValues, followsRange } from '../../../../src/shared/dashboard-reading.js';

export const selectClass =
  'w-full min-w-0 rounded-md border border-input bg-card p-2 text-sm font-normal focus-visible:outline-ring';
export const fieldClass = 'grid min-w-0 gap-1 text-[13px] font-medium';
export const surface = 'min-w-0 rounded-card border bg-card p-4';

export function starterContent(vendor: Vendor, starter?: WidgetStarter): WidgetContent {
  return {
    vendor: vendor.id,
    title: starter?.title ?? '',
    query: starter?.query ?? (vendor.language === 'path' ? '/' : ''),
    everyMinutes: starter?.everyMinutes ?? 5,
    shape: starter?.shape ?? { rows: '', columns: { value: 'value' } },
    draw: starter?.draw ?? { kind: 'number', value: 'value' },
  };
}

/** Times as people read them. Anything that is not a full time stays as it is. */
export function readable(value: string | number | boolean | null): string {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value) && !Number.isNaN(Date.parse(value)))
    return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return String(value ?? '—');
}
