import { useState } from 'react';
import { allTokens, cacheShare, type TokenUsageReport } from '../../../../src/shared/token-usage.js';
import { cn } from '../../lib/utils.js';
import { NOT_REPORTED } from './parts.js';
import { ChartTable, Plot, Readout } from './Plot.js';
import { axisTop, bucketName, formatShare, formatTokens, kindParts, RANGE_NAMES, sumUsage, TOKEN_KINDS, type ToolRow } from './tokenUsage.js';

export type ChartView = 'daily' | 'kinds' | 'cache';

const exact = (count: number | null) => (count === null ? NOT_REPORTED : count.toLocaleString());

interface ChartProps { rows: readonly ToolRow[]; report: TokenUsageReport }

/** All tokens for each day (or hour), stacked by tool. */
function DailyChart({ rows, report: { buckets, range } }: ChartProps) {
  // A moment in the picked bar, because new counts can move the bars. Its last one: the first bar loses its beginning over time.
  const [moment, setMoment] = useState<number | null>(null);
  const at = moment === null ? -1 : buckets.findIndex(({ start, end }) => start <= moment && moment < end);
  const picked = at < 0 ? null : at;
  const setPicked = (index: number | null) => setMoment(index === null ? null : buckets[index]!.end - 1);
  const totals = buckets.map((_, index) => rows.reduce((sum, row) => sum + (row.usage!.perBucket[index] ?? 0), 0));
  const amount = (row: ToolRow) => (picked === null ? row.usage!.perBucket.reduce((a, b) => a + b, 0) : row.usage!.perBucket[picked] ?? 0);
  const every = Math.ceil(buckets.length / 8);
  return <>
    <Readout value={formatTokens(picked === null ? totals.reduce((a, b) => a + b, 0) : totals[picked]!)}
      note={`tokens ${picked === null ? 'in all' : `on ${bucketName(buckets[picked]!, range, true)}`}`}
      parts={rows.map((row) => ({ key: row.id, name: row.name, colour: row.colour, value: formatTokens(amount(row)) }))} />
    <Plot label={`Tokens per ${range === '24h' ? 'hour' : 'day'}`} top={axisTop(Math.max(...totals))} format={formatTokens} picked={picked} onPick={setPicked}
      columns={buckets.map((bucket, index) => {
        const fromLast = buckets.length - 1 - index;
        return {
          key: bucket.start,
          segments: rows.map((row) => ({ key: row.id, colour: row.colour, value: row.usage!.perBucket[index] ?? 0 })),
          // Counted from the last bar, which is now.
          label: fromLast % every === 0 && (
            <span className={cn('absolute left-1/2 -translate-x-1/2 whitespace-nowrap', (fromLast / every) % 2 === 1 && 'max-sm:hidden')}>{bucketName(bucket, range)}</span>
          ),
        };
      })} />
    <ChartTable head={[range === '24h' ? 'Hour' : 'Day', ...rows.map((row) => row.name), 'All']}
      rows={buckets.map((bucket, index) => [bucketName(bucket, range, true), ...rows.map((row) => exact(row.usage!.perBucket[index] ?? 0)), exact(totals[index]!)])} />
  </>;
}

/** One bar for each tool: what its tokens are made of, or how much of its input came from the cache. */
function ToolChart({ rows, report: { range }, cache }: ChartProps & { cache: boolean }) {
  const [id, setId] = useState<string | null>(null);
  const at = rows.findIndex((each) => each.id === id);
  const picked = at < 0 ? null : at;
  const setPicked = (index: number | null) => setId(index === null ? null : rows[index]!.id);
  const row = picked === null ? null : rows[picked]!;
  const totals = row?.usage ?? sumUsage(rows);
  const share = formatShare(totals);
  const of = row ? `of ${row.name}'s input` : 'of all input';
  return <>
    <Readout value={cache ? share ?? NOT_REPORTED : formatTokens(allTokens(totals))}
      note={cache ? `${of} came from the cache` : `tokens ${row ? `by ${row.name}` : 'in all'}${share ? `, ${share} of the input cached` : ''}`}
      parts={cache ? kindParts(totals).slice(0, 3) : kindParts(totals)} />
    <Plot wide label={cache ? 'Cache hit rate by AI tool' : 'Kinds of tokens by AI tool'} picked={picked} onPick={setPicked}
      top={cache ? 100 : axisTop(Math.max(...rows.map(({ usage }) => allTokens(usage!))))} format={cache ? (value) => `${value}%` : formatTokens}
      columns={rows.map(({ id, name, usage }) => ({
        key: id, label: <span className="whitespace-nowrap">{name}</span>,
        value: cache ? formatShare(usage!) ?? '–' : formatTokens(allTokens(usage!)),
        segments: cache ? [{ key: 'share', colour: 'bg-kind-cached', value: cacheShare(usage!) ?? 0 }]
          : TOKEN_KINDS.map(({ key, colour }) => ({ key, colour, value: usage![key] ?? 0 })),
      }))} />
    <ChartTable head={[RANGE_NAMES[range], ...rows.map((each) => each.name)]} rows={[
      ...TOKEN_KINDS.map(({ key, name }) => [name.charAt(0).toUpperCase() + name.slice(1), ...rows.map(({ usage }) => exact(usage![key]))]),
      ['Reasoning (in output)', ...rows.map(({ usage }) => exact(usage!.reasoning))],
      ['All tokens', ...rows.map(({ usage }) => exact(allTokens(usage!)))],
      ['Cache hit rate', ...rows.map(({ usage }) => formatShare(usage!) ?? NOT_REPORTED)],
    ]} />
  </>;
}

/** What a bar holds stands above the chart, and all of it in the table below. */
export function TokenChart({ rows, report, view }: ChartProps & { view: ChartView }) {
  const used = rows.filter((row) => row.usage?.calls);
  // A bar picked in one view or time range means nothing in another.
  const key = `${view}-${report.range}`;
  return view === 'daily' ? <DailyChart key={key} rows={used} report={report} /> : <ToolChart key={key} rows={used} report={report} cache={view === 'cache'} />;
}
