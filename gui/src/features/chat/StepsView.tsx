import { useLayoutEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bot, Check, ChevronLeft, ChevronRight, CircleAlert, CircleDashed, CircleStop, CircleX, Copy } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ConversationActivity, ConversationSubagent, StepOutput } from '../../../../src/agent/conversation-types.js';
import { isLeftRunning } from '../../../../src/agent/conversation-types.js';
import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { RunningRing } from '../../components/icons/RunningRing.js';
import { IconButton } from '../../design/index.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';
import { dashboardSessionFetch } from '../../lib/requests/terminals.js';
import { goToSteps, stepsReturnSection, stepsReturnToReview } from '../../lib/places/chatRoute.js';
import { fileName, helperName, helperNow, helperSeconds, helperWork, isAtWork, rowLabel, stepFailed, stepRows, stepSeconds, turnWork, workCount, type StepRow } from './chatWork.js';
import { conversationPath, useConversationView } from './useConversationView.js';
import { useNow } from './useNow.js';
import { formatElapsed } from '../../lib/time.js';

const queued = { label: 'Queued', sign: <CircleDashed className="size-3.5" /> };
const running = { label: 'Running', sign: <RunningRing size={14} /> };
const done = { label: 'Done', sign: <Check className="size-3.5" /> };
const signs: Record<ConversationActivity['status'] | ConversationSubagent['status'], typeof done> = {
  pending: queued, in_progress: running, completed: done, running, done, idle: done,
  'needs-input': { label: 'Waiting for your answer', sign: <CircleAlert className="size-3.5 text-state-needs" /> },
  failed: { label: 'Failed', sign: <CircleX className="size-3.5 text-destructive" /> },
  stopped: { label: 'Stopped', sign: <CircleStop className="size-3.5" /> },
  unknown: { label: 'Not known', sign: <CircleDashed className="size-3.5" /> },
};

/** The status of a step or a helper as a small sign: named for screen readers and in its tooltip. */
function StatusSign({ status }: { status: keyof typeof signs }) {
  const { label, sign } = signs[status];
  return <span role="img" aria-label={label} title={label} data-step-status={status} className="inline-flex h-5 shrink-0 items-center text-muted-foreground">{sign}</span>;
}

/** How long something took, at the end of its row. Under a second says nothing. */
function Took({ seconds }: { seconds: number | undefined }) {
  return seconds ? <span className="ml-auto shrink-0 pl-2 text-xs leading-5 tabular-nums">{formatElapsed(seconds)}</span> : null;
}

/** How a step's tests came out and how long it took, or while they run, how long that was the last time. With little room only what matters most stays. */
function Result({ step: { tests, lastSeconds }, seconds }: { step: ConversationActivity; seconds: number | undefined }) {
  if (!tests && !lastSeconds && !seconds) return null;
  const both = tests && tests.failed > 0 && tests.passed > 0;
  return (
    <span className="ml-auto shrink-0 pl-2 text-xs leading-5 tabular-nums">
      {tests && tests.failed > 0 && <span className="text-destructive">{tests.failed.toLocaleString('en-US')} failed</span>}
      {tests && tests.passed > 0 && <span className={both ? 'hidden @md:inline' : undefined}>{both && ' · '}{tests.passed.toLocaleString('en-US')} passed</span>}
      {!tests && lastSeconds && <span className="hidden @md:inline">last time {formatElapsed(lastSeconds)}{seconds ? ' · ' : ''}</span>}
      {seconds ? <>{tests && ' · '}<span className={tests || lastSeconds ? 'text-foreground' : undefined}>{formatElapsed(seconds)}</span></> : null}
    </span>
  );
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
function Output({ path, version, running, background }: { path: string; version: number; running: boolean; background: boolean }) {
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
  // Claude sends what a command in the background wrote when it ends, Codex also before that.
  if (!version) return running ? note(background ? 'No output yet. It can come only when the command ends.' : 'No output yet.') : null;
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
  const [first] = row.steps;
  const reads = row.steps.length > 1;
  const paths = [...new Set(row.steps.flatMap((step) => step.paths))];
  const label = rowLabel(row);
  const command = !reads && first.tool === 'execute' && first.title.trim() ? first.title : null;
  // Only what the row does not say already is worth opening.
  const more = command !== null || (!reads && Boolean(first.output)) || paths.length > 1 || paths.some((path) => !label.includes(path)) || (!reads && first.title.trim() !== '' && first.title.trim() !== label);
  const seconds = reads ? undefined : stepSeconds(first, now);
  const line = <>
    <StatusSign status={stepFailed(first) ? 'failed' : first.status} />
    <span className="min-w-0 truncate text-foreground" title={label}>{label}</span>
    {reads && <span className="hidden min-w-0 flex-1 truncate sm:block">{paths.slice(0, 2).map(fileName).join(', ')}{paths.length > 2 && ` and ${paths.length - 2} more`}</span>}
    {first.status === 'failed' && !first.tests?.failed && <span className="shrink-0 text-destructive">failed</span>}
    {first.status === 'stopped' && <span className="shrink-0">stopped</span>}
    {isLeftRunning(first) && <span className="shrink-0">in the background</span>}
    {!reads && <Result step={first} seconds={seconds} />}
  </>;
  const shape = 'flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] leading-5 text-muted-foreground';
  return (
    <li>
      {more ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className={`${shape} group hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent`}>
          {line}
          <ChevronRight aria-hidden="true" className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${!reads && (seconds || first.tests || first.lastSeconds) ? '' : 'ml-auto'} ${open ? 'rotate-90' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}`} />
        </button>
      ) : <div className={shape}>{line}</div>}
      {open && more && (
        <div className="space-y-2 py-2 pr-2 pl-7.5" data-step-detail="">
          {command !== null && <TerminalText text={command} copyLabel="Copy the command" />}
          {command === null && !reads && first.title.trim() !== label && paths.length === 0 && <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">{first.title}</p>}
          {paths.length > 0 && <ul className="space-y-0.5 font-mono text-xs break-all text-muted-foreground">{paths.map((path) => <li key={path}>{path}</li>)}</ul>}
          {!reads && outputPath && (command !== null || first.output) && <Output path={outputPath} version={first.output ?? 0} running={first.status === 'in_progress' || first.status === 'pending'} background={isLeftRunning(first)} />}
        </div>
      )}
    </li>
  );
}

/** A helper among the steps of the agent that started it: which one it is, and under that what it is doing or came to. */
function HelperRow({ helper, now, onOpen }: { helper: ConversationSubagent; now: number; onOpen: () => void }) {
  const tone = helper.status === 'needs-input' ? 'text-state-needs' : helper.status === 'failed' ? 'text-destructive' : '';
  return (
    <li>
      <button type="button" onClick={onOpen} data-helper-row={helper.sessionId}
        className="flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1 text-left text-[13px] leading-5 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <StatusSign status={helper.status} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-foreground" title={helperName(helper)}>{helperName(helper)}</span>
            <span role="img" aria-label="Helper" title="Helper" className="inline-flex shrink-0"><Bot className="size-3.5" /></span>
            {helper.description && <span className="max-w-[45%] shrink-0 truncate text-xs" title={helper.description}>{helper.description}</span>}
          </span>
          <span className={`block truncate text-xs leading-[18px] ${tone}`}>{helperNow(helper)}</span>
        </span>
        <Took seconds={helperSeconds(helper, now)} />
        <ChevronRight aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" />
      </button>
    </li>
  );
}

const LONG_TASK = 320;

/** What the helper was asked. Agents write long tasks, so a long one starts as its first lines. */
function HelperTask({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const long = text.length > LONG_TASK || text.split('\n').length > 4;
  return (
    <div className="mb-3 pr-2 pl-7.5 text-xs leading-[18px]">
      <p className={`break-words whitespace-pre-wrap text-foreground ${long && !whole ? 'line-clamp-4' : ''}`}><span className="text-muted-foreground">Task: </span>{text}</p>
      {long && (
        <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)}
          className="min-h-6 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {whole ? 'Show less' : 'Show the whole task'}
        </button>
      )}
    </div>
  );
}

/** One helper: what it was asked, what it answered, and its own steps. */
function HelperView({ helper, now, outputPath, onBack }: {
  helper: ConversationSubagent; now: number; outputPath: (outputId: string) => string; onBack: () => void;
}) {
  const { steps, task, answer } = helperWork(helper);
  return <>
    <button type="button" onClick={onBack} data-helper-back=""
      className="mb-1.5 ml-1 inline-flex min-h-6 items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ChevronLeft className="size-3.5" aria-hidden="true" />All steps
    </button>
    <div className="flex min-h-7 min-w-0 items-center gap-2 px-2 text-muted-foreground">
      <StatusSign status={helper.status} />
      <h3 className="min-w-0 truncate text-sm font-semibold text-foreground" title={helperName(helper)}>{helperName(helper)}</h3>
      <Took seconds={helperSeconds(helper, now)} />
    </div>
    <p className="mb-2.5 pr-2 pl-7.5 text-xs break-words text-muted-foreground">
      {[helper.description, helper.model, workCount({ steps, helpers: [] })].filter(Boolean).join(' · ')}
    </p>
    {(helper.status === 'needs-input' || helper.status === 'failed') && (
      <p className={`mb-2.5 pr-2 pl-7.5 text-xs break-words whitespace-pre-wrap ${helper.status === 'failed' ? 'text-destructive' : 'text-state-needs'}`}>{helperNow(helper)}</p>
    )}
    {task && <HelperTask text={task} />}
    {answer && (
      <section aria-label="Answer" className="mr-2 mb-3.5 ml-7.5 rounded-card border border-border bg-card px-3 py-2.5">
        <p className="mb-1 text-xs text-muted-foreground">Answer</p>
        <ChatMarkdown content={answer} />
      </section>
    )}
    {helper.truncated && <p className="mb-1 pl-7.5 text-xs text-muted-foreground">It did a lot, so not all of it is kept.</p>}
    <ul aria-label={`Steps of ${helperName(helper)}`}>
      {stepRows(steps).map((row) => <Step key={row.steps[0].outputId} row={row} now={now} outputPath={outputPath(row.steps[0].outputId)} />)}
    </ul>
  </>;
}

/** What an agent did in one turn, beside the chat: a short line per step, and the command behind it on request. A helper it started opens in the same place. */
export function StepsView({ workspaceId, turnKey, helperId }: { workspaceId: string; turnKey: string | null; helperId: string | null }) {
  const { snapshot, known, connection } = useConversationView(conversationPath(workspaceId));
  const location = useLocation();
  const navigate = useNavigate();
  const turns = snapshot ? turnWork(snapshot.entries, snapshot.room?.entryMeta, snapshot.subagents) : [];
  const turn = turns.find((item) => item.key === turnKey) ?? turns.at(-1);
  const helper = turn?.helpers.find(({ sessionId }) => sessionId === helperId);
  const outputPath = (outputId: string) => `${conversationPath(workspaceId)}/steps/${outputId}/output`;
  /** A step's output goes by the step's entry in the chat, because an agent can use its own ids again. */
  const entryOutput = (step: ConversationActivity) => {
    const entryId = snapshot?.room?.entryMeta[snapshot.entries.indexOf(step)]?.entryId;
    return entryId && outputPath(entryId);
  };
  const working = connection === 'open' && Boolean(turn && (turn.helpers.some(isAtWork)
    || turn.steps.some((step) => step.status === 'in_progress' || step.status === 'pending')));
  const now = useNow(working);

  const view = useRef<HTMLDivElement>(null);
  /** Empty for the list, and not known before the chat is loaded. */
  const opened = turn && (helper?.sessionId ?? '');
  const shown = useRef(opened);
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = opened;
    // The button that was pressed is gone. Someone who writes in the chat meanwhile stays there.
    if (before === undefined || opened === undefined || before === opened || (document.activeElement && document.activeElement !== document.body)) return;
    const next = opened ? view.current?.querySelector<HTMLElement>('[data-helper-back]')
      : [...view.current?.querySelectorAll<HTMLElement>('[data-helper-row]') ?? []].find((row) => row.dataset.helperRow === before);
    next?.focus();
  }, [opened]);

  // Between two steps, or while the connection is away, the agent can still be at work on this turn.
  const agent = snapshot?.room?.participants.find((participant) => participant.id === turn?.participantId);
  const status = agent?.status ?? snapshot?.status;
  const ended = !turn?.helpers.some(isAtWork) && (!turn?.latest || (status !== 'working' && status !== 'stopping'));
  if (!turn) return <p role="status" className="text-sm text-muted-foreground">{known ? 'No steps yet. They show here when an agent reads files or runs commands.' : 'Opening the steps…'}</p>;
  const open = (sessionId?: string) => goToSteps(navigate, workspaceId, turn.key, stepsReturnSection(location.state), stepsReturnToReview(location.state), sessionId);
  const failed = turn.steps.filter(stepFailed).length + turn.helpers.filter(({ status }) => status === 'failed').length;
  return (
    <div ref={view} className="@container mx-auto max-w-[80ch]">
      {helper ? <HelperView key={helper.sessionId} helper={helper} now={now} outputPath={outputPath} onBack={() => open()} /> : <>
        <p className="mb-2 px-2 text-xs text-muted-foreground">
          {[turn.agentLabel, workCount(turn), failed > 0 && `${failed} failed`, ended && turn.seconds !== undefined && `worked for ${formatElapsed(turn.seconds)}`].filter(Boolean).join(' · ')}
        </p>
        <ul key={turn.key} aria-label="Steps">
          {stepRows(turn.parts).map((row) => 'helper' in row
            ? <HelperRow key={row.key} helper={row.helper} now={now} onOpen={() => open(row.key)} />
            : <Step key={row.key} row={row} now={now} outputPath={entryOutput(row.steps[0])} />)}
        </ul>
      </>}
    </div>
  );
}
