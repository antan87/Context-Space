import type { Vendor, WidgetContent, WidgetDrawing, WidgetRow, WidgetStarter } from '../../../../src/shared/dashboard.js';
import { compileFormula, fieldExpression } from './formula.js';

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

/** Keep missing or undefined points as gaps so that the chart retains the original labels and order. */
export function chartValues(draw: WidgetDrawing, rows: WidgetRow[]) {
  if (draw.kind === 'table') return { values: [] };
  try {
    const evaluate = compileFormula(draw.formula?.trim() || fieldExpression(draw.value ?? ''));
    let reason = '';
    const values = rows.map((row) => {
      try {
        return evaluate(row);
      } catch (error) {
        reason = (error as Error).message;
        return null;
      }
    });
    if (reason && values.every((value) => value === null)) return { error: reason };
    return { values, reason };
  } catch (error) {
    return { error: (error as Error).message };
  }
}
