import { useId, useRef, useState } from 'react';
import { Check, ExternalLink, LoaderCircle } from 'lucide-react';
import type { ConversationSignIn } from '../../../../src/agent/conversation-types.js';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { Button } from '../../design/index.js';

/** The page opens in the person's own browser, never inside the app: the sign-in is between them and that site. */
function openPage(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** An agent asks the person to open a web page, such as the sign-in of one of its MCP servers. */
export function ConversationSignInCard({ entry, agent, name, disabled, onAnswer }: {
  entry: ConversationSignIn;
  agent: string;
  name: string;
  disabled: boolean;
  onAnswer: (decision: 'accept' | 'decline') => Promise<boolean>;
}) {
  const titleId = useId();
  const answering = useRef(false);
  const [pending, setPending] = useState(false);

  async function answer(decision: 'accept' | 'decline') {
    if (disabled || answering.current || entry.status !== 'waiting') return;
    // Opened inside the click itself, so the browser does not block it as a pop-up.
    if (decision === 'accept' && entry.url) openPage(entry.url);
    answering.current = true;
    setPending(true);
    if (!await onAnswer(decision)) {
      answering.current = false;
      setPending(false);
    }
  }

  const host = <span className="font-mono [overflow-wrap:anywhere]">{entry.host}</span>;
  return (
    <article aria-labelledby={titleId} className="flex w-full flex-col rounded-card border border-border bg-card px-3.5 py-2 text-card-foreground">
      <h3 id={titleId} className="flex items-center gap-1.5 text-xs font-semibold">
        <HarnessIcon harness={agent} className="size-3.5 shrink-0" />
        <span>{name} {entry.status === 'waiting' ? 'asks' : 'asked'} you to sign in</span>
      </h3>
      <p className="mt-2 text-sm [overflow-wrap:anywhere]">{entry.message}</p>
      {entry.status === 'waiting' && (
        <>
          <p className="mt-1 text-xs text-muted-foreground">
            Opens {host} in your browser. You sign in on that site; ContextSpace doesn't see your password.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={disabled || pending || !entry.url} onClick={() => void answer('accept')}>
              <ExternalLink aria-hidden="true" className="size-3.5" />
              Open sign-in page
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled || pending} onClick={() => void answer('decline')}>Cancel</Button>
          </div>
        </>
      )}
      {entry.status === 'opened' && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <p role="status" className="flex items-center gap-1.5">
            <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 motion-safe:animate-spin" />
            <span>Finish signing in on {host} in your browser.</span>
          </p>
          {entry.url && (
            <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs" onClick={() => openPage(entry.url!)}>
              Open again
            </Button>
          )}
        </div>
      )}
      {entry.status === 'finished' && (
        <p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Check aria-hidden="true" className="size-3.5 shrink-0 text-success" />
          <span>{name} says the sign-in is over. Send /mcp to see whether the server connected.</span>
        </p>
      )}
      {(entry.status === 'cancelled' || entry.status === 'withdrawn' || entry.status === 'stopped') && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {entry.status === 'cancelled' ? 'You cancelled the sign-in.'
            : entry.status === 'withdrawn' ? `${name} stopped waiting for this sign-in.`
              : 'The conversation ended before the sign-in was over.'}
        </p>
      )}
    </article>
  );
}
