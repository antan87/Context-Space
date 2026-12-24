import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { cn } from '../../lib/utils.js';
import { harnessLook, PLAIN_SIGN } from '../../harnesses/catalogue.js';

const SIZES = {
  sm: { tile: 'size-4 rounded-sm', mark: 'size-3' },
  md: { tile: 'size-5 rounded-md', mark: 'size-3.5' },
  lg: { tile: 'size-6 rounded-md', mark: 'size-4' },
};

/**
 * The one sign of an agent in the chat: its logo on a filled tile in its own colour. A bare logo in the text colour
 * looks the same for Claude and Codex at a glance. Never smaller than 16px, and its name stands beside it.
 */
export function AgentSign({ agent, size = 'sm', className }: { agent: string; size?: keyof typeof SIZES; className?: string }) {
  const { tile, mark } = SIZES[size];
  return (
    <span aria-hidden="true" data-agent-sign={agent} className={cn('inline-flex shrink-0 items-center justify-center', tile, (harnessLook(agent) ?? PLAIN_SIGN).sign, className)}>
      <HarnessIcon harness={agent} className={mark} />
    </span>
  );
}
