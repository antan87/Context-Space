import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../lib/utils.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { windowTone } from '../chat/chatLimits.js';
import { Meter, Muted, NOT_REPORTED, Plan, StatusWord, Sub } from './parts.js';
import { checkedText, formatShare, formatTokens, isWaiting, skillTokens, sortRows, tightestWindow, type Sort, type SortKey, type ToolRow } from './tokenUsage.js';
import { formatIn } from '../../lib/time.js';

const COLUMNS: readonly { key: SortKey; name: string; right?: boolean }[] = [
  { key: 'name', name: 'AI tool' }, { key: 'plan', name: 'Plan' }, { key: 'limit', name: 'Fullest limit' },
  { key: 'cached', name: 'Cached tokens read', right: true }, { key: 'fresh', name: 'Fresh input / output', right: true },
  { key: 'sessions', name: 'Sessions', right: true }, { key: 'skills', name: 'Global skills', right: true }, { key: 'model', name: 'Most used model' },
];
/** Names start at A, numbers at the highest. */
const startsDescending = (key: SortKey) => !['name', 'plan', 'model'].includes(key);
const FILL = { normal: 'bg-primary', warning: 'bg-state-needs', danger: 'bg-destructive' };

export function AccountsTable({ rows, now, checking, reading, readingSkills, onOpen }: {
  rows: readonly ToolRow[]; now: number; checking: boolean; reading: boolean; readingSkills: boolean; onOpen: (row: ToolRow) => void;
}) {
  const [sort, setSort] = useState<Sort>({ key: 'limit', descending: true });
  const cell = 'px-3 py-2.5 align-top first:pl-4 last:pr-4';
  const missing = reading ? '…' : NOT_REPORTED;
  return (
    <div role="region" aria-label="AI accounts" tabIndex={0} className="overflow-x-auto rounded-card border border-border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <table className="w-full min-w-[64rem] text-sm">
        <thead className="border-b border-border text-left text-xs text-muted-foreground">
          <tr>
            {COLUMNS.map(({ key, name, right }) => {
              const on = sort.key === key;
              const Arrow = sort.descending ? ArrowDown : ArrowUp;
              return (
                <th key={key} scope="col" aria-sort={on ? (sort.descending ? 'descending' : 'ascending') : undefined} className={cn('px-3 py-2 font-medium first:pl-4 last:pr-4', right && 'text-right')}>
                  <button type="button" onClick={() => setSort({ key, descending: on ? !sort.descending : startsDescending(key) })}
                    className={cn('inline-flex items-center gap-1 rounded-sm outline-none', right ? 'text-right' : 'text-left', 'hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', on && 'text-foreground')}>
                    {name}{on && <Arrow aria-hidden="true" className="size-3" />}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {sortRows(rows, sort, now).map((row) => {
            const { id, name, usage, account, skills } = row;
            const window = tightestWindow(account, now);
            const tone = window ? windowTone(window) : 'normal';
            const share = usage && formatShare(usage);
            const checked = checkedText(row, now);
            return (
              <tr key={id} data-usage-tool={id}>
                <th scope="row" className={cn(cell, 'text-left font-medium')}>
                  <span className="flex items-start gap-2">
                    <AgentSign agent={id} size="md" />
                    <span>
                      <button type="button" aria-label={`${name} details`} onClick={() => onOpen(row)}
                        className="block rounded-sm text-left underline decoration-border underline-offset-4 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring">{name}</button>
                      <StatusWord row={row} now={now} checking={checking} />
                    </span>
                  </span>
                </th>
                <td className={cn(cell, 'whitespace-nowrap')}><Plan row={row} checking={checking} />{checked && <Sub>Checked {checked}</Sub>}</td>
                <td className={cn(cell, 'min-w-44')}>
                  {window ? <>
                    <span className={cn('tabular-nums', tone === 'danger' ? 'font-medium text-destructive' : tone === 'warning' && 'font-medium text-state-needs')}>{window.usedPercent}% used</span>
                    <div className="my-1"><Meter thin share={window.usedPercent!} className={FILL[tone]} /></div>
                    <Sub>{window.label}{window.resetsAt !== null && `, resets in ${formatIn(window.resetsAt, now)}`}</Sub>
                  </> : <Muted>{isWaiting(row, checking) ? 'Checking…' : NOT_REPORTED}</Muted>}
                  {account?.problem && <Sub>{account.problem}</Sub>}
                </td>
                <td className={cn(cell, 'whitespace-nowrap text-right tabular-nums')}>
                  {usage && usage.cacheRead !== null ? formatTokens(usage.cacheRead) : usage && !usage.calls ? '0' : <Muted>{missing}</Muted>}
                  {share && <Sub>{share} of input</Sub>}
                  {usage?.cacheWrite ? <Sub>{formatTokens(usage.cacheWrite)} newly cached</Sub> : null}
                </td>
                <td className={cn(cell, 'whitespace-nowrap text-right tabular-nums')}>
                  {usage ? `${formatTokens(usage.input)} / ${formatTokens(usage.output)}` : <Muted>{missing}</Muted>}
                  {usage?.reasoning ? <Sub>{formatTokens(usage.reasoning)} reasoning</Sub> : null}
                </td>
                <td className={cn(cell, 'whitespace-nowrap text-right tabular-nums')}>
                  {usage ? usage.sessions.toLocaleString() : <Muted>{missing}</Muted>}
                  {usage?.calls ? <Sub>{usage.calls.toLocaleString()} calls</Sub> : null}
                  {usage?.subagents ? <Sub>+{usage.subagents.toLocaleString()} subagents</Sub> : null}
                </td>
                <td className={cn(cell, 'whitespace-nowrap text-right tabular-nums')}>
                  {skills ? skills.length : <Muted>{readingSkills ? '…' : NOT_REPORTED}</Muted>}
                  {skills?.length ? <Sub>~{formatTokens(skillTokens(skills, 'indexTokens'))} index tokens</Sub> : null}
                </td>
                <td className={cn(cell, 'break-words')}>{usage?.models[0]?.model ?? <Muted>{usage && !usage.calls ? 'None' : missing}</Muted>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
