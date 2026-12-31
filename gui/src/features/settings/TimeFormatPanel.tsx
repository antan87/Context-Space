import { Card, Label, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '../../design/index.js';
import { CLOCKS, clockText, DATES, dayText, setTimeFormat, useTimeFormat, type TimeFormat } from '../../lib/time.js';

/** Past noon and past the 12th, so each format looks different. */
const example = () => new Date(new Date().getFullYear(), 11, 30, 14, 32);
const clockName = (clock: TimeFormat['clock']) => {
  const text = clockText(example(), {}, { clock, date: 'auto' });
  return clock === 'auto' ? `Same as this computer (${text})` : `${clock}-hour (${text})`;
};
const dateName = (date: TimeFormat['date']) => {
  const text = dayText(example(), { year: true }, { clock: 'auto', date });
  return date === 'auto' ? `Same as this computer (${text})` : text;
};

/** How dates and times are written everywhere in the app. It is kept in this browser and needs no Save. */
export function TimeFormatPanel() {
  const { clock, date } = useTimeFormat();
  return (
    <Card render={<section aria-labelledby="time-format" />} className="mb-6 rounded-xl p-6 shadow-xs">
      <h2 id="time-format" className="text-lg font-semibold">Dates and times</h2>
      <p className="mt-1 text-xs text-muted-foreground">Used everywhere in the app. Changes apply right away.</p>
      <div className="mt-4 grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label className="text-sm">Time</Label>
          <Select value={clock} onValueChange={(value) => setTimeFormat({ clock: CLOCKS.find((name) => name === value) ?? 'auto' })}>
            <SelectTrigger className="min-w-0" aria-label="Time format"><SelectValue>{clockName(clock)}</SelectValue></SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {CLOCKS.map((name) => <SelectItem key={name} value={name}>{clockName(name)}</SelectItem>)}
            </SelectPopup>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label className="text-sm">Date</Label>
          <Select value={date} onValueChange={(value) => setTimeFormat({ date: DATES.find((name) => name === value) ?? 'auto' })}>
            <SelectTrigger className="min-w-0" aria-label="Date format"><SelectValue>{dateName(date)}</SelectValue></SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {DATES.map((name) => <SelectItem key={name} value={name}>{dateName(name)}</SelectItem>)}
            </SelectPopup>
          </Select>
        </div>
      </div>
    </Card>
  );
}
