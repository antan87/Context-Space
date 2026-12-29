import { useState } from 'react';
import { allTokens, cacheShare, type TokenUsageReport } from '../../../../src/shared/token-usage.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { cn } from '../../lib/utils.js';
import { Choice, Meter, panel } from './parts.js';
import { TokenChart, type ChartView } from './TokenChart.js';
import { formatShare, formatTokens, sumUsage, type ToolRow } from './tokenUsage.js';

function Highlight({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
      <dd className="text-xs text-muted-foreground">{detail}</dd>
    </div>
  );
}

/** "Claude", "Claude and Codex", "Claude, Codex and Pi": the tools that report a number at all. */
const reportedBy = (rows: readonly ToolRow[], has: (row: ToolRow) => boolean) => {
  const names = rows.filter((row) => row.usage?.calls && has(row)).map((row) => row.name);
  return names.length ? `Reported by ${new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(names)}` : 'Not reported';
};

function Workload({ rows }: { rows: readonly ToolRow[] }) {
  const sum = sumUsage(rows);
  const perSession = (count: number) => (sum.sessions ? count / sum.sessions : null);
  const tokens = perSession(allTokens(sum));
  const calls = perSession(sum.calls);
  return (
    <dl aria-label="Workload highlights" className="mt-4 grid grid-cols-2 gap-4 border-t border-border pt-4 text-sm lg:grid-cols-4">
      <Highlight label="Average tokens per session" value={tokens === null ? '–' : formatTokens(tokens)} detail="With cached tokens" />
      <Highlight label="Average calls per session" value={calls === null ? '–' : calls.toLocaleString(undefined, { maximumFractionDigits: 1 })} detail={`${sum.calls.toLocaleString()} calls in all`} />
      <Highlight label="Subagents" value={sum.subagents === null ? '–' : sum.subagents.toLocaleString()} detail={reportedBy(rows, (row) => row.usage!.subagents !== null)} />
      <Highlight label="Reasoning tokens" value={sum.reasoning === null ? '–' : formatTokens(sum.reasoning)} detail={reportedBy(rows, (row) => row.usage!.reasoning !== null)} />
    </dl>
  );
}

function CacheEfficiency({ rows }: { rows: readonly ToolRow[] }) {
  const cached = rows.flatMap((row) => {
    const share = row.usage && cacheShare(row.usage);
    return share === null || share === undefined ? [] : [{ row, share }];
  }).sort((a, b) => b.share - a.share);
  if (!cached.length) return <p className="text-sm text-muted-foreground">No tool reported cached tokens in this time.</p>;
  return (
    <ul className="space-y-3 text-xs">
      {cached.map(({ row, share }) => (
        <li key={row.id}>
          <div className="mb-1 flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 font-medium"><AgentSign agent={row.id} size="sm" />{row.name}</span>
            <span className="tabular-nums"><span className="font-medium">{formatShare(row.usage!)}</span> <span className="text-muted-foreground">({formatTokens(row.usage!.cacheRead!)})</span></span>
          </div>
          <Meter share={share} className="bg-kind-cached" />
        </li>
      ))}
    </ul>
  );
}

function Models({ rows }: { rows: readonly ToolRow[] }) {
  const models = rows.flatMap((row) => (row.usage?.models ?? []).map((each) => ({ ...each, row })))
    .sort((a, b) => b.calls - a.calls).slice(0, 6);
  if (!models.length) return <p className="text-sm text-muted-foreground">{rows.some((row) => row.usage?.calls) ? 'Not reported.' : 'No model calls in this time.'}</p>;
  return (
    <ol className="space-y-3">
      {models.map(({ model, calls, row }) => (
        <li key={`${row.id}-${model}`} className="text-xs">
          <div className="mb-1 flex items-baseline justify-between gap-3">
            <span className="min-w-0 break-words font-medium">{model}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{calls.toLocaleString()} calls</span>
          </div>
          <Meter share={Math.max(1, (calls / models[0]!.calls) * 100)} className={row.colour} />
        </li>
      ))}
    </ol>
  );
}

const TITLES: Record<ChartView, string> = { daily: 'Daily activity', kinds: 'Token breakdown', cache: 'Cache hit rate' };

export function Activity({ rows, report }: { rows: readonly ToolRow[]; report: TokenUsageReport }) {
  const [view, setView] = useState<ChartView>('daily');
  const daily = report.range === '24h' ? 'Hourly activity' : TITLES.daily;
  const used = rows.some((row) => row.usage?.calls);
  return (
    <div className="grid items-start gap-4 lg:grid-cols-3">
      <section aria-labelledby="usage-chart" className={cn(panel, 'min-w-0 lg:col-span-2')}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="usage-chart" className="text-sm font-semibold">{view === 'daily' ? daily : TITLES[view]}</h2>
          <Choice label="Chart" value={view} onChange={setView} options={[['daily', daily], ['kinds', TITLES.kinds], ['cache', TITLES.cache]]} />
        </div>
        {used ? <TokenChart rows={rows} report={report} view={view} /> : <p className="text-sm text-muted-foreground">No tokens in this time.</p>}
        <Workload rows={rows} />
      </section>
      <div className={cn(panel, 'space-y-6')}>
        <section aria-labelledby="usage-cache">
          <h2 id="usage-cache" className="text-sm font-semibold">Cache efficiency</h2>
          <p className="mb-3 text-xs text-muted-foreground">How much of the input came from the cache. What that saves depends on the provider.</p>
          <CacheEfficiency rows={rows} />
        </section>
        <section aria-labelledby="usage-models">
          <h2 id="usage-models" className="mb-3 text-sm font-semibold">Most used models</h2>
          <Models rows={rows} />
        </section>
      </div>
    </div>
  );
}
