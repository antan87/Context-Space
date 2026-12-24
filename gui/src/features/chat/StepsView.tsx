import { useLayoutEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, CircleDashed, CircleStop, CircleX, Copy, LoaderCircle } from 'lucide-react';
import type { ConversationActivity, StepOutput } from '../../../../src/agent/conversation-types.js';
import { IconButton } from '../../design/index.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';
import { dashboardSessionFetch } from '../terminal/client.js';
import { fileName, formatElapsed, stepLabel, stepRows, stepSeconds, turnWork, type StepRow } from './chatWork.js';
import { conversationPath, useConversationView } from './useConversationView.js';
import { useNow } from './useNow.js';

const statusLabel = { pending: 'Queued', in_progress: 'Running', completed: 'Done', failed: 'Failed', stopped: 'Stopped' };

/** A step's status as a small sign: named for screen readers and in its tooltip. */
function StatusSign({ status }: { status: ConversationActivity['status'] }) {
  const label = statusLabel[status];
  const sign = {
    pending: <CircleDashed className="size-3.5" />,
    in_progress: <LoaderCircle className="size-3.5 text-primary motion-safe:animate-spin" />,
    completed: <Check className="size-3.5" />,
    failed: <CircleX className="size-3.5 text-destructive" />,
    stopped: <CircleStop className="size-3.5" />,
  }[status];
  return <span role="img" aria-label={label} title={label} data-step-status={status} className="inline-flex shrink-0 items-center text-muted-foreground">{sign}</span>;
}

/** Text from a terminal, with a button to copy it. With `follow`, the newest lines stay in view until the person scrolls up. */
function TerminalText({ text, copyLabel, follow = false }: { text: string; copyLabel: string; follow?: boolean }) {
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (follow && atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text, follow]);
  return (
    <div className="relative rounded-md border border-border bg-background">
      <pre ref={box} tabIndex={follow ? 0 : undefined} aria-label={follow ? 'Output' : undefined} role={follow ? 'region' : undefined}
        onScroll={({ currentTarget: { scrollTop, clientHeight, scrollHeight } }) => { atEnd.current = scrollTop + clientHeight >= scrollHeight - 24; }}
        className="max-h-64 overflow-auto whitespace-pre-wrap py-2 pr-9 pl-3 text-xs leading-[18px] text-foreground [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{text}</pre>
      <IconButton size="sm" label={copied ? 'Copied' : copyLabel} icon={copied ? <Check /> : <Copy />} className="absolute top-1 right-1"
        onClick={() => void safeCopyToClipboard(text).then((done) => { setCopied(done); if (done) setTimeout(() => setCopied(false), 1500); })} />
    </div>
  );
}

/** What a step wrote. It is asked for only while the step is open, and again when there is more. */
function Output({ path, version, running }: { path: string; version: number; running: boolean }) {
  const { data, isError } = useQuery({
    queryKey: ['step-output', path, version],
    queryFn: async ({ signal }): Promise<StepOutput | null> => {
      const response = await dashboardSessionFetch(path, { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Could not load the output.');
      return await response.json() as StepOutput;
    },
    enabled: version > 0,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 10_000,
    retry: 1,
  });
  const note = (text: string) => <p className="text-xs text-muted-foreground">{text}</p>;
  if (!version) return running ? note('No output yet.') : null;
  if (isError) return note('Could not load the output.');
  if (data === undefined) return null;
  if (data === null) return note('The output is no longer kept.');
  if (!data.text) return note(running ? 'No output yet.' : 'No output.');
  return <>
    {data.cut && note('Only the last part of the output is kept.')}
    <TerminalText text={data.text} copyLabel="Copy the output" follow />
  </>;
}

function Step({ row, now, outputPath }: { row: StepRow; now: number; outputPath?: string }) {
  const [open, setOpen] = useState(false);
  const [first] = row.steps as [ConversationActivity];
  const reads = row.steps.length > 1;
  const paths = [...new Set(row.steps.flatMap((step) => step.paths))];
  const label = reads ? `Read ${paths.length} ${paths.length === 1 ? 'file' : 'files'}` : stepLabel(first);
  const command = !reads && first.tool === 'execute' && first.title.trim() ? first.title : null;
  // Only what the row does not say already is worth opening.
  const more = command !== null || (!reads && Boolean(first.output)) || paths.length > 1 || paths.some((path) => !label.includes(path)) || (!reads && first.title.trim() !== '' && first.title.trim() !== label);
  const seconds = reads ? undefined : stepSeconds(first, now);
  const line = <>
    <StatusSign status={first.status} />
    <span className="min-w-0 truncate text-foreground" title={label}>{label}</span>
    {reads && <span className="hidden min-w-0 flex-1 truncate sm:block">{paths.slice(0, 2).map(fileName).join(', ')}{paths.length > 2 && ` and ${paths.length - 2} more`}</span>}
    {first.status === 'failed' && <span className="shrink-0 text-destructive">failed</span>}
    {first.status === 'stopped' && <span className="shrink-0">stopped</span>}
    {seconds !== undefined && seconds > 0 && <span className="ml-auto shrink-0 pl-2 text-xs tabular-nums">{formatElapsed(seconds)}</span>}
  </>;
  const shape = 'flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] leading-5 text-muted-foreground';
  return (
    <li>
      {more ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className={`${shape} group hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent`}>
          {line}
          <ChevronRight aria-hidden="true" className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${seconds ? '' : 'ml-auto'} ${open ? 'rotate-90' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}`} />
        </button>
      ) : <div className={shape}>{line}</div>}
      {open && more && (
        <div className="space-y-2 py-2 pr-2 pl-7.5" data-step-detail="">
          {command !== null && <TerminalText text={command} copyLabel="Copy the command" />}
          {command === null && !reads && first.title.trim() !== label && paths.length === 0 && <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">{first.title}</p>}
          {paths.length > 0 && <ul className="space-y-0.5 font-mono text-xs break-all text-muted-foreground">{paths.map((path) => <li key={path}>{path}</li>)}</ul>}
          {!reads && outputPath && (command !== null || first.output) && <Output path={outputPath} version={first.output ?? 0} running={first.status === 'in_progress' || first.status === 'pending'} />}
        </div>
      )}
    </li>
  );
}

/** What an agent did in one turn, beside the chat: a short line per step, and the command behind it on request. */
export function StepsView({ workspaceId, turnKey }: { workspaceId: string; turnKey: string | null }) {
  const { snapshot, known, connection } = useConversationView(conversationPath(workspaceId));
  const turns = snapshot ? turnWork(snapshot.entries, snapshot.room?.entryMeta) : [];
  const turn = turns.find((item) => item.key === turnKey) ?? turns.at(-1);
  /** Where a step's output is; it goes by the step's entry in the chat, because an agent can use its own ids again. */
  const outputPath = (step: ConversationActivity) => {
    const entryId = snapshot?.room?.entryMeta[snapshot.entries.indexOf(step)]?.entryId;
    return entryId && `${conversationPath(workspaceId)}/steps/${entryId}/output`;
  };
  const running = connection === 'open' && Boolean(turn?.steps.some((step) => step.status === 'in_progress' || step.status === 'pending'));
  const now = useNow(running);
  // Between two steps, or while the connection is away, the agent can still be at work on this turn.
  const agent = snapshot?.room?.participants.find((participant) => participant.id === turn?.participantId);
  const status = agent?.status ?? snapshot?.status;
  const ended = !turn?.latest || (status !== 'working' && status !== 'stopping');
  if (!turn) return <p role="status" className="text-sm text-muted-foreground">{known ? 'No steps yet. They show here when an agent reads files or runs commands.' : 'Opening the steps…'}</p>;
  const failed = turn.steps.filter((step) => step.status === 'failed').length;
  const count = `${turn.steps.length} ${turn.steps.length === 1 ? 'step' : 'steps'}`;
  return (
    <div className="mx-auto max-w-[80ch]">
      <p className="mb-2 px-2 text-xs text-muted-foreground">
        {[turn.agentLabel, count, failed > 0 && `${failed} failed`, ended && turn.seconds !== undefined && `worked for ${formatElapsed(turn.seconds)}`].filter(Boolean).join(' · ')}
      </p>
      <ul key={turn.key} aria-label="Steps">
        {stepRows(turn.steps).map((row) => <Step key={row.key} row={row} now={now} outputPath={outputPath(row.steps[0]!)} />)}
      </ul>
    </div>
  );
}
