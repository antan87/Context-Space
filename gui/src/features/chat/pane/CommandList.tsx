import { BookOpen } from 'lucide-react';
import type { ConversationCommand } from '../../../../../src/agent/conversation-types.js';
import { IconButton, Popover, PopoverPopup, PopoverTrigger } from '../../../design/index.js';

const GROUPS = [
  { kind: 'workspace', label: 'Workspace skills' },
  { kind: 'command', label: 'Agent commands' },
  { kind: 'plugin', label: 'Plugins' },
] as const;

/** The skills and commands the agent in focus can be asked for by name. */
export function CommandList({ commands }: { commands: ConversationCommand[] | null }) {
  return (
    <Popover>
      <PopoverTrigger render={<IconButton type="button" size="sm" label="Skills and commands" icon={<BookOpen className="size-4" aria-hidden="true" />} className="shrink-0" />} />
      <PopoverPopup side="top" className="max-h-72 w-80 max-w-[calc(100vw-32px)] overflow-auto p-3">
        {!commands && <p className="text-sm text-muted-foreground">The agent has not reported its skills and commands yet.</p>}
        {commands && GROUPS.map(({ kind, label }) => {
          const rows = commands.filter((command) => command.kind === kind);
          return (
            <section key={kind} aria-label={label} className="mb-3 last:mb-0">
              <h3 className="mb-1 text-xs font-semibold">{label}</h3>
              {rows.length ? (
                <ul className="space-y-2">
                  {rows.map((command, index) => (
                    <li key={index} className="text-xs">
                      <code className="break-all">{command.invocation}</code>
                      {command.clash && <span className="ml-2 text-muted-foreground">Name clash</span>}
                      <p className="text-muted-foreground">{command.description}</p>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-xs text-muted-foreground">None reported</p>}
            </section>
          );
        })}
      </PopoverPopup>
    </Popover>
  );
}
