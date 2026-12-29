import { useRef, useState } from 'react';
import { Plug } from 'lucide-react';
import type { ConversationCommand, ConversationMcpProblem } from '../../../../src/agent/conversation-types.js';
import { Button, IconButton, Popover, PopoverPopup, PopoverTrigger } from '../../design/index.js';
import { cn } from '../../lib/utils.js';

/** The agent's own `/mcp` command, when it lists one (Claude's and Codex's bridges do). */
function findMcpCommand(commands: readonly ConversationCommand[] | null | undefined): ConversationCommand | undefined {
  return commands?.find((command) => command.kind === 'command' && command.invocation.replace(/^[/$]/, '').toLowerCase() === 'mcp');
}

/** The agent reports these as the session starts and never says when one recovers, so the words keep to that time. */
function problemText(problem: ConversationMcpProblem): string {
  const words = problem.status === 'needs-auth' ? 'Needed a sign-in at the start' : 'Not working at the start';
  return problem.detail ? `${words}: ${problem.detail}` : words;
}

function Row({ name, source, state, text }: { name: string; source: string; state: 'ok' | 'bad'; text: string }) {
  return (
    <li className="flex gap-2 text-xs">
      <span aria-hidden="true" className={cn('mt-1 size-2 shrink-0 rounded-full', state === 'bad' ? 'bg-warning' : 'bg-muted-foreground/40')} />
      <span className="min-w-0">
        <b className="font-semibold">{name}</b>
        <span className="block text-muted-foreground [overflow-wrap:anywhere]">{source} · {text}</span>
      </span>
    </li>
  );
}

/**
 * What the agent can use beyond files and the terminal: the ContextSpace server the chat hands it, and the person's
 * own servers. Only what the agent reported is shown as a fact; a server that is set up may still be offline, so
 * nothing is called connected from settings alone. Checking and signing in to the person's own servers runs the
 * agent's `/mcp` command, whose answer shows in the conversation (a sign-in then asks in the chat).
 */
export function McpServers({ name, commands, problems, canRun, busyReason, onRun }: {
  name: string;
  commands: readonly ConversationCommand[] | null;
  problems: readonly ConversationMcpProblem[] | undefined;
  /** Whether a command can be sent now. */
  canRun: boolean;
  /** Why it can't, said to the person. */
  busyReason?: string;
  onRun: (text: string) => void;
}) {
  const mcp = findMcpCommand(commands);
  const ours = problems?.find((problem) => problem.contextSpace);
  const theirs = problems?.filter((problem) => !problem.contextSpace) ?? [];
  const bad = (problems ?? []).length;
  const label = bad ? `MCP servers, ${bad} with a problem at the start` : 'MCP servers';
  const [open, setOpen] = useState(false);
  // Focus starts on the heading, so the panel opens at its top rather than scrolled to the first button.
  const heading = useRef<HTMLHeadingElement>(null);
  // The answer shows in the conversation, so the panel gets out of its way.
  const run = (text: string) => {
    setOpen(false);
    onRun(text);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={
        <IconButton type="button" size="sm" className="shrink-0" label={label} icon={
          <span className="relative">
            <Plug className="size-4" aria-hidden="true" />
            {bad > 0 && <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning" />}
          </span>
        } />
      } />
      <PopoverPopup side="top" initialFocus={heading} className="max-h-96 w-80 max-w-[calc(100vw-32px)] overflow-auto p-3">
        <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold outline-none">MCP servers for {name}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          What {name} reported when this conversation started. A server that is set up can still be offline.
        </p>
        <ul aria-label="Servers" className="mt-3 space-y-2">
          <Row name="ContextSpace" source="Added for this workspace" state={ours ? 'bad' : 'ok'}
            text={ours ? problemText(ours) : 'No problem reported'} />
          {theirs.map((problem) => (
            <Row key={problem.server} name={problem.server} source={`From your ${name} settings`} state="bad" text={problemText(problem)} />
          ))}
        </ul>
        <section aria-label="Your own servers" className="mt-3 border-t border-border pt-3">
          <h4 className="text-xs font-semibold">Your own servers</h4>
          {mcp ? (
            <>
              <p className="mt-1 text-xs text-muted-foreground">
                {name} checks them when you ask. The answer, and any sign-in, shows in the chat.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={!canRun} onClick={() => run(mcp.invocation)}>Check</Button>
                <Button type="button" size="sm" variant="outline" disabled={!canRun}
                  onClick={() => run(`${mcp.invocation} reconnect`)}>Reconnect and sign in</Button>
              </div>
              {!canRun && busyReason && <p className="mt-1 text-xs text-muted-foreground">{busyReason}</p>}
            </>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              {name} doesn't check them from the chat. Check and sign in to them in {name}'s own terminal, with /mcp.
            </p>
          )}
        </section>
      </PopoverPopup>
    </Popover>
  );
}
