import { Fragment, useEffect, useId, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  CircleDashed,
  CircleStop,
  CircleX,
  Eye,
  LoaderCircle,
} from 'lucide-react';
import type {
  ConversationActivity,
  ConversationSubagent,
  ConversationSubagentStatus,
} from '../../../../src/agent/conversation-types.js';
import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { AgentSign } from './AgentSign.js';
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  IconButton,
} from '../../design/index.js';
import { formatElapsed } from './chatWork.js';
import { RunningSign } from './RunningSign.js';

function helperLabel(helper: ConversationSubagent): string {
  return helper.title.trim() || helper.description?.trim().split('\n')[0]?.slice(0, 80) || 'Helper task';
}

function helperStatusText(status: ConversationSubagentStatus): string {
  switch (status) {
    case 'running': return 'Running';
    case 'needs-input': return 'Needs input';
    case 'done': return 'Done';
    case 'failed': return 'Failed';
    case 'stopped': return 'Stopped';
    case 'idle': return 'Idle';
    case 'unknown': return 'Status unknown';
  }
}

function HelperStatusIcon({ status }: { status: ConversationSubagentStatus }) {
  const label = helperStatusText(status);
  const icon = status === 'running'
    ? <LoaderCircle className="size-3.5 shrink-0 text-primary motion-safe:animate-spin" aria-hidden="true" />
    : status === 'needs-input'
      ? <AlertCircle className="size-3.5 shrink-0 text-state-needs" aria-hidden="true" />
      : status === 'done'
        ? <Check className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        : status === 'failed'
          ? <CircleX className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
          : status === 'stopped'
            ? <CircleStop className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            : <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  return (
    <span role="img" aria-label={label} title={label} data-helper-status={status} className="inline-flex shrink-0 items-center">
      {icon}
    </span>
  );
}

function TraceActivityIcon({ status }: { status: ConversationActivity['status'] }) {
  const label = status === 'in_progress'
    ? 'Running'
    : status === 'pending'
      ? 'Queued'
      : status === 'completed'
        ? 'Done'
        : status === 'failed'
          ? 'Failed'
          : 'Stopped';
  const icon = status === 'pending'
    ? <CircleDashed className="size-3.5" aria-hidden="true" />
    : status === 'in_progress'
      ? <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
      : status === 'completed'
        ? <Check className="size-3.5" aria-hidden="true" />
        : status === 'failed'
          ? <CircleX className="size-3.5 text-destructive" aria-hidden="true" />
          : <CircleStop className="size-3.5" aria-hidden="true" />;
  return <span role="img" aria-label={label} title={label} className="inline-flex shrink-0 items-center">{icon}</span>;
}

function summaryText(helpers: readonly ConversationSubagent[]): ReactNode {
  const count = `${helpers.length} ${helpers.length === 1 ? 'helper' : 'helpers'}`;
  const needsInput = helpers.filter((h) => h.status === 'needs-input').length;
  const failed = helpers.filter((h) => h.status === 'failed').length;
  const running = helpers.filter((h) => h.status === 'running').length;
  const stopped = helpers.filter((h) => h.status === 'stopped').length;
  const done = helpers.filter((h) => h.status === 'done').length;
  const parts: string[] = [];
  if (needsInput > 0) parts.push(`${needsInput} needs input`);
  if (failed > 0) parts.push(`${failed} failed`);
  if (parts.length === 0 && running === 0) {
    if (done === helpers.length) parts.push('done');
    else if (done > 0) parts.push(`${done} done`);
    else if (stopped > 0) parts.push(`${stopped} stopped`);
  }
  const words = [count, ...parts].join(' · ');
  return running > 0 ? <>{words} · <RunningSign count={running} /></> : words;
}

function useLiveNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function elapsedSeconds(helper: ConversationSubagent, now: number): number {
  const end = helper.endedAt ?? (helper.status === 'running' || helper.status === 'needs-input' ? now : helper.updatedAt);
  return Math.max(0, Math.floor((end - helper.startedAt) / 1_000));
}

export function SubagentHelpersBar({
  helpers,
  open,
  onToggle,
  onOpenTrace,
}: {
  helpers: readonly ConversationSubagent[];
  open: boolean;
  onToggle: () => void;
  onOpenTrace: (sessionId: string) => void;
}) {
  const listId = useId();
  const hasRunning = helpers.some((h) => h.status === 'running' || h.status === 'needs-input');
  const now = useLiveNow(hasRunning);

  if (helpers.length === 0) return null;

  return (
    <div className="px-1 text-xs text-muted-foreground" data-subagent-helpers="">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={onToggle}
        className="-mx-1 inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-0.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight className={`size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        <span className="truncate">{summaryText(helpers)}</span>
      </button>
      {open && (
        <ul id={listId} className="mt-1 space-y-1 border-l border-border pl-3">
          {helpers.map((helper) => {
            const label = helperLabel(helper);
            const detail = helper.finding || helper.latestAction || (helper.status === 'running' ? '' : helperStatusText(helper.status));
            const elapsed = formatElapsed(elapsedSeconds(helper, now));
            return (
              <li key={helper.sessionId} className="flex items-center gap-2 rounded-sm py-0.5">
                <HelperStatusIcon status={helper.status} />
                <button
                  type="button"
                  onClick={() => onOpenTrace(helper.sessionId)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="min-w-0 max-w-56 truncate font-medium text-foreground">{label}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{detail}</span>
                </button>
                <span className="shrink-0 tabular-nums text-muted-foreground">{elapsed}</span>
                <IconButton
                  type="button"
                  size="xs"
                  label={`Open trace for ${label}`}
                  icon={<Eye className="size-3" aria-hidden="true" />}
                  onClick={() => onOpenTrace(helper.sessionId)}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function SubagentTraceDialog({
  helper,
  onOpenChange,
}: {
  helper: ConversationSubagent | null;
  onOpenChange: (open: boolean) => void;
}) {
  const active = Boolean(helper && (helper.status === 'running' || helper.status === 'needs-input'));
  const now = useLiveNow(active);

  return (
    <Dialog open={helper !== null} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        {helper && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 pr-8 text-base">
                <HelperStatusIcon status={helper.status} />
                <span className="truncate">{helperLabel(helper)}</span>
              </DialogTitle>
              <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <AgentSign agent={helper.participantHarness} />
                <span>{helper.participantLabel}</span>
                {helper.status !== 'running' && <span>· {helperStatusText(helper.status)}</span>}
                <span className="tabular-nums">· {formatElapsed(elapsedSeconds(helper, now))}</span>
              </p>
              <p className="text-xs text-muted-foreground">
                Read-only helper trace. Questions and approvals stay in the main conversation.
              </p>
            </DialogHeader>
            <DialogPanel className="max-h-[65vh] space-y-3 text-sm">
              {helper.description && (
                <div className="rounded-card border border-border bg-muted/40 p-2.5 text-xs text-foreground">
                  <p className="mb-1 font-medium text-muted-foreground">Task</p>
                  <p className="whitespace-pre-wrap break-words">{helper.description}</p>
                </div>
              )}
              {helper.error && (
                <p role="alert" className="rounded-card border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
                  {helper.error}
                </p>
              )}
              {helper.truncated && (
                <p role="status" className="text-xs text-state-needs">
                  Earlier trace entries were trimmed to keep the chat responsive.
                </p>
              )}
              {helper.trace.length === 0 ? (
                <p className="text-xs text-muted-foreground">No helper steps reported yet.</p>
              ) : (
                <ol className="space-y-2.5" aria-label="Helper trace">
                  {helper.trace.map((entry, idx) => (
                    <Fragment key={`${entry.kind}-${entry.createdAt}-${idx}`}>
                      {entry.kind === 'activity' ? (
                        <li className="flex items-start gap-2 text-xs">
                          <span className="mt-0.5"><TraceActivityIcon status={entry.status} /></span>
                          <span className="min-w-0 flex-1">
                            <span className={`block break-words ${entry.status === 'failed' ? 'text-destructive' : 'text-foreground'}`}>
                              {entry.title || 'Helper step'}
                            </span>
                            {entry.paths.length > 0 && (
                              <span className="block break-all font-mono text-muted-foreground">{entry.paths.join(' · ')}</span>
                            )}
                          </span>
                        </li>
                      ) : entry.kind === 'thought' ? (
                        <li className="border-l-2 border-border pl-3 text-xs italic text-muted-foreground">
                          <p className="whitespace-pre-wrap break-words">{entry.text}</p>
                        </li>
                      ) : entry.kind === 'task' ? (
                        <li className="rounded-card border border-border bg-card p-2.5 text-xs">
                          <p className="mb-1 font-medium text-muted-foreground">Assigned task</p>
                          <p className="whitespace-pre-wrap break-words text-foreground">{entry.text}</p>
                        </li>
                      ) : (
                        <li className="rounded-card border border-border bg-card p-2.5">
                          <p className="mb-1 text-xs font-medium text-muted-foreground">
                            {entry.kind === 'finding' ? 'Finding' : 'Output'}
                          </p>
                          <ChatMarkdown content={entry.text} />
                        </li>
                      )}
                    </Fragment>
                  ))}
                </ol>
              )}
            </DialogPanel>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
