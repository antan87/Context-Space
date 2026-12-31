import type { ReactNode } from 'react';
import { allTokens, type UsageRange } from '../../../../src/shared/token-usage.js';
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { limitsWithoutWindows } from '../chat/chatLimits.js';
import { LimitRow } from '../chat/UsagePanel.js';
import { NOT_REPORTED, Plan, StatusWord } from './parts.js';
import { checkedText, formatShare, formatTokens, isWaiting, kindParts, RANGE_NAMES, skillTokens, TOKEN_KINDS, type ToolRow } from './tokenUsage.js';

/** Every limit of one tool, or why there is none. */
export function Limits({ row, now, checking }: { row: ToolRow; now: number; checking: boolean }) {
  const { account } = row;
  const windows = account?.limits?.windows ?? [];
  return <>
    {account?.problem && <p className="text-xs text-muted-foreground">{account.problem}</p>}
    {windows.map((window, index) => <LimitRow key={`${window.label}-${index}`} window={window} now={now} resetNote="Check again for new numbers." />)}
    {!account?.problem && !windows.length && (
      <p className="text-xs text-muted-foreground">
        {isWaiting(row, checking) ? 'Checking…' : account?.limits ? limitsWithoutWindows(row.name, account.limits, now, 'Check again for new numbers.') : 'Limits and reset times: not reported.'}
      </p>
    )}
  </>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-2"><h3 className="text-sm font-semibold">{title}</h3>{children}</section>;
}

function Facts({ facts }: { facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
      {facts.map(([name, value]) => <div key={name} className="flex justify-between gap-3"><dt className="text-muted-foreground">{name}</dt><dd className="text-right tabular-nums">{value}</dd></div>)}
    </dl>
  );
}

export function ToolDetails({ row, open, onClose, range, now, checking }: {
  row: ToolRow | undefined; open: boolean; onClose: () => void; range: UsageRange; now: number; checking: boolean;
}) {
  const usage = row?.usage;
  const total = usage ? allTokens(usage) : 0;
  const count = (value: number | null) => (value === null ? NOT_REPORTED : value.toLocaleString());
  return (
    <Dialog open={open && Boolean(row)} onOpenChange={(next) => { if (!next) onClose(); }}>
      {row && (
        <DialogPopup>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><AgentSign agent={row.id} size="md" />{row.name}</DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <StatusWord row={row} now={now} checking={checking} />
              <span className="text-xs">Plan: <Plan row={row} checking={checking} /></span>
              <span className="text-xs">Last checked: {checkedText(row, now) ?? 'not reported'}</span>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-6">
            <Section title="Limits"><Limits row={row} now={now} checking={checking} /></Section>
            <Section title={`Tokens in ${RANGE_NAMES[range]}`}>
              {!usage ? <p className="text-xs text-muted-foreground">Not reported.</p> : !total ? <p className="text-xs text-muted-foreground">Nothing in this time.</p> : <>
                <div aria-hidden="true" className="flex h-2 gap-0.5 overflow-hidden rounded-sm">
                  {TOKEN_KINDS.map(({ key, colour }) => usage[key] ? <div key={key} className={cn('basis-0', colour)} style={{ flexGrow: usage[key] }} /> : null)}
                </div>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  {kindParts(usage).map(({ key, name, value, colour }) => (
                    <li key={key} className="flex items-center gap-1.5">
                      <span aria-hidden="true" className={cn('size-2.5 rounded-sm', colour)} />
                      <span className="text-muted-foreground">{name.charAt(0).toUpperCase() + name.slice(1)}</span>
                      <span className="tabular-nums">{value}</span>
                    </li>
                  ))}
                </ul>
                <Facts facts={[
                  ['Cache hit rate', formatShare(usage) ?? NOT_REPORTED], ['Reasoning', usage.reasoning === null ? NOT_REPORTED : formatTokens(usage.reasoning)],
                  ['Sessions', count(usage.sessions)], ['Subagents', count(usage.subagents)], ['Model calls', count(usage.calls)],
                ]} />
              </>}
            </Section>
            {usage && usage.models.length > 0 && (
              <Section title="Models"><Facts facts={usage.models.map(({ model, calls }) => [model, `${calls.toLocaleString()} calls`])} /></Section>
            )}
            <Section title="Global skills">
              {row.skills ? (
                <p className="text-xs text-muted-foreground">
                  {row.skills.length ? `${row.skills.length} skills, about ${skillTokens(row.skills, 'indexTokens').toLocaleString()} index tokens and ${skillTokens(row.skills, 'fullTokens').toLocaleString()} if every file is opened.` : 'None found.'}
                </p>
              ) : <p className="text-xs text-muted-foreground">Not reported.</p>}
            </Section>
          </DialogPanel>
        </DialogPopup>
      )}
    </Dialog>
  );
}
