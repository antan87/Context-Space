import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { USAGE_RANGES, type UsageRange } from '../../../src/shared/token-usage.js';
import { Alert, AlertDescription, AlertTitle, Button, chipClass, Spinner, Tabs, TabsList, TabsPanel, TabsTab } from '../design/index.js';
import { usageAttention, usageLine } from '../features/chat/chatLimits.js';
import { AccountsTable } from '../features/usage/AccountsTable.js';
import { useAccountUsage } from '../features/usage/accountUsage.js';
import { Activity } from '../features/usage/Activity.js';
import { LimitsTab } from '../features/usage/LimitsTab.js';
import { NOT_REPORTED } from '../features/usage/parts.js';
import { uniqueSkills } from '../features/usage/skillCoverage.js';
import { SkillsTab } from '../features/usage/SkillsTab.js';
import { formatShare, formatTokens, RANGE_NAMES, skillTokens, sumUsage, tightestWindow, toolRows, useGlobalSkills, useTokenUsage, type ToolRow } from '../features/usage/tokenUsage.js';
import { ToolDetails } from '../features/usage/ToolDetails.js';
import { harnessOf } from '../harnesses/catalogue.js';
import { useAiDetect } from '../lib/api/tools.js';
import { cn } from '../lib/utils.js';
import { formatIn } from '../lib/time.js';

function Figure({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="min-w-0 bg-card p-4 sm:max-xl:last:col-span-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold">{value}</dd>
      <dd className="text-xs text-muted-foreground">{detail}</dd>
    </div>
  );
}

/** "Claude 64%, resets in 2d": the limit of all tools that is closest to stopping work. */
function fullestLimit(rows: readonly ToolRow[], now: number): string | null {
  const [first] = rows.flatMap((row) => {
    const window = tightestWindow(row.account, now);
    return window ? [{ name: row.name, window }] : [];
  }).sort((a, b) => b.window.usedPercent! - a.window.usedPercent!);
  return first ? `Fullest: ${first.name} ${first.window.usedPercent}%${first.window.resetsAt === null ? '' : `, resets in ${formatIn(first.window.resetsAt, now)}`}` : null;
}

/** Every AI account on this computer: its plan and limits, and the tokens its tool wrote down. Needs no workspace. */
export function UsagePage() {
  const [range, setRange] = useState<UsageRange>('7d');
  const [all, setAll] = useState(false);
  const { accounts, now, checking, failed, check, checkIfOld } = useAccountUsage();
  const tokens = useTokenUsage(range);
  const skills = useGlobalSkills();
  const [opened, setOpened] = useState<{ id: string; open: boolean }>();
  const detected = useAiDetect();
  // Opening the page asks, as opening the popup does.
  useEffect(() => { checkIfOld(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const found = new Set((detected.data ?? []).filter((tool) => tool.detected).map((tool) => harnessOf(tool.name) ?? tool.name));
  const rows = toolRows(accounts, tokens.data, found, skills.data);
  const visible = rows.filter((row) => all || row.installed);
  const hidden = rows.filter((row) => !row.installed).length;
  const sum = sumUsage(rows);
  const attention = usageAttention(accounts, now);
  const unreadable = rows.filter((row) => row.unreadable);
  const share = formatShare(sum);
  const unknownCache = sum.cacheRead === null && sum.calls > 0;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">AI accounts & usage</h1>
          <p className="text-sm text-muted-foreground">All workspaces on this computer</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Time range" className="flex gap-1">
            {USAGE_RANGES.map((each) => (
              <button key={each} type="button" aria-pressed={range === each} className={cn('text-xs', chipClass({ selected: range === each }))} onClick={() => setRange(each)}>{RANGE_NAMES[each]}</button>
            ))}
          </div>
          <Button variant="ghost" disabled={checking} onClick={check}>{checking ? <Spinner /> : <RefreshCw />} {checking ? 'Checking limits…' : 'Check limits'}</Button>
        </div>
      </header>

      {attention && (
        <Alert variant={attention.reached ? 'error' : 'warning'}>
          <AlertTitle>{attention.name}: {usageLine(attention, now)}</AlertTitle>
          {attention.reached && <AlertDescription>Another AI tool can take over until then.</AlertDescription>}
        </Alert>
      )}
      {failed && <p role="alert" className="text-sm text-destructive">Could not check the limits. Try again in a moment.</p>}

      <Tabs defaultValue="overview">
        <TabsList aria-label="Usage" className="bg-accent">
          <TabsTab value="overview">Overview</TabsTab>
          <TabsTab value="skills">Skills</TabsTab>
          <TabsTab value="limits">Limits</TabsTab>
        </TabsList>
        <TabsPanel value="overview" className="space-y-4">
          <div className={cn('space-y-4 transition-opacity', tokens.isPlaceholderData && 'opacity-60')} aria-busy={tokens.isFetching}>
            {tokens.data && (
              <dl className="grid gap-px overflow-hidden rounded-card border border-border bg-border sm:grid-cols-2 xl:grid-cols-5">
                <Figure label="Accounts and limits" value={`${rows.length - hidden} of ${rows.length} installed`} detail={fullestLimit(rows, now) ?? (checking ? 'Checking limits…' : 'Limits: not reported')} />
                <Figure label="Cached tokens read" value={unknownCache ? NOT_REPORTED : formatTokens(sum.cacheRead ?? 0)} detail={share ? `${share} of all input` : unknownCache ? 'No tool told how much' : 'No input in this time'} />
                <Figure label="Fresh input / output" value={`${formatTokens(sum.input)} / ${formatTokens(sum.output)}`} detail={sum.reasoning === null ? 'Reasoning: not reported' : `${formatTokens(sum.reasoning)} of the output was reasoning`} />
                <Figure label="Sessions" value={sum.sessions.toLocaleString()} detail={`${sum.calls.toLocaleString()} model calls${sum.subagents !== null ? `, ${sum.subagents.toLocaleString()} subagents` : sum.calls ? ', subagents: not reported' : ''}`} />
                <Figure label="Global skills" value={skills.data ? uniqueSkills(skills.data).toLocaleString() : skills.isPending ? '…' : NOT_REPORTED}
                  detail={skills.data ? `${skills.data.skills.length.toLocaleString()} files, ~${formatTokens(skillTokens(skills.data.skills, 'indexTokens'))} index tokens` : 'Different names'} />
              </dl>
            )}
            <AccountsTable rows={visible} now={now} checking={checking} reading={tokens.isPending} readingSkills={skills.isPending} onOpen={({ id }) => setOpened({ id, open: true })} />
            {hidden > 0 && <Button size="sm" variant="ghost" aria-pressed={all} onClick={() => setAll(!all)}>{all ? 'Hide tools that are not installed' : `Show ${hidden} not installed`}</Button>}
            {tokens.isPending && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Reading the logs on this computer…</p>}
            {tokens.isError && <p role="alert" className="text-sm text-destructive">Could not read the token counts. <button type="button" className="underline" onClick={() => { void tokens.refetch(); }}>Try again</button></p>}
            {unreadable.length > 0 && <p className="text-sm text-muted-foreground">Some logs could not be read, so these counts may be too low: {unreadable.map((row) => `${row.name} (${row.unreadable})`).join(', ')}.</p>}
            {tokens.data && <Activity rows={rows} report={tokens.data} />}
          </div>
          <details className="text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer rounded-sm hover:text-foreground">How this is counted</summary>
            <div className="mt-2 max-w-[72ch] space-y-2">
              <p>The counts come from the logs each AI tool keeps on this computer. Work you did on another computer or in a browser is not in them.</p>
              <p>Cached tokens are input the provider had seen before. Fresh input was in no cache. All tokens are cached, newly cached, fresh input and output together. Reasoning is part of the output.</p>
              <p>A model call is one request to a model, so one message from you can cause many. Subagents are not counted as sessions, but their tokens and calls are included.</p>
              <p>“Not reported” means that the tool does not say, or that ContextSpace cannot read it.</p>
            </div>
          </details>
        </TabsPanel>
        <TabsPanel value="skills">
          {skills.data ? <SkillsTab rows={rows.filter((row) => row.skills?.length || (all || row.installed))} report={skills.data} />
            : skills.isError ? <p role="alert" className="text-sm text-destructive">Could not read the skills. <button type="button" className="underline" onClick={() => { void skills.refetch(); }}>Try again</button></p>
              : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Reading the skills on this computer…</p>}
        </TabsPanel>
        <TabsPanel value="limits"><LimitsTab rows={visible} now={now} checking={checking} /></TabsPanel>
      </Tabs>
      <ToolDetails row={rows.find((row) => row.id === opened?.id)} open={opened?.open ?? false} onClose={() => setOpened((old) => old && { ...old, open: false })} range={range} now={now} checking={checking} />
    </div>
  );
}
