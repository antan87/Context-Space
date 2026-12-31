import { isChatToggleKey } from '../../lib/keys/chatToggleKey.js';
import { reviewOriginLabels, type ReviewOrigin } from './reviewHistory.js';
import type { LineRange } from '../../lib/content/lineNotes.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BellRing, MessageSquare, Maximize2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/utils.js';
import { useDockRect } from '../../lib/places/dockPlacement.js';
import { WorkspaceFileView } from './WorkspaceFileView.js';
import { resolveCodeWindowOpener, setCodeWindowMounted, setCodeWindowOpen, type OpenerTarget, type WorkspaceFile } from '../workspace-shell/openRequests.js';
import { escapeReachesNavigation, shouldRestoreFocus } from '../workspace-shell/navigationContract.js';
import { chatLayout, type ReviewChatPlacement } from '../../lib/places/chatLayout.js';
import { harnessName } from '../../components/icons/HarnessIcon.js';
import { Button } from '../../design/index.js';
import type { Feature } from '../../types.js';
import type { CommitStepLink } from '../board/commitContext.js';
import { visibleMatch } from './visibleMatch.js';
import { CodeSection } from './CodeSection.js';
import { indexInSequence, sameCommit, type CommitOpen, type CommitRef } from './commitsMode.js';
import { parseCommitNodeId } from '../board/boardActions.js';


export interface CodeWindowProps {
  workspaceFile?: WorkspaceFile;
  /** The commit the window was asked to open on (Commits mode), with the commits of the row it came from. */
  commitOpen?: CommitOpen;
  fileRequestId: number;
  /** Area name shown in the Review breadcrumb when opened from an Area. */
  area?: string;
  /** Where closing Review returns the person (`board` or `terminal`). */
  returnTo?: ReviewOrigin;
  /** Navigates to a plan step on the Board and closes Review. */
  onOpenStep?: (step: CommitStepLink) => void;
  ws: Feature;
  open: boolean;
  /** Where the keyboard returns on close; when it is gone, the Board's Review button. */
  opener: HTMLElement | null;
  openerTarget?: OpenerTarget | null;
  /** The workspace content the window covers: both panes in Split. */
  cover: HTMLElement | null;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
  /** Types a line into the AI session; true when one took it. */
  askAI: (message: string, onSaved?: () => void) => Promise<boolean>;
  askInCLI?: (path: string, range: LineRange) => void | Promise<unknown>;
  /** How Review and the chat share the screen: side by side, Review alone by choice, or one at a time where they do not fit. */
  chatPlacement: ReviewChatPlacement;
  /** The open chat input request waiting on the user for this workspace, if any. */
  chatWaiting?: { harness: string } | null;
  /** Brings the chat back and puts the keyboard in its terminal. Where the two do not fit, Review closes after it (its file and place are kept). */
  onShowChat: () => void;
  onClose: (options?: { keepEntry?: boolean }) => void;
}

/** The main button of the drawn card of a commit (on a canvas, or in an Area's story), when it is on screen and can take the keyboard. */
function findCommitCard(commit: CommitRef): HTMLElement | null {
  for (const node of document.querySelectorAll<HTMLElement>('.react-flow__node-commit[data-id], [data-board-node][data-node-type="commit"][data-id]')) {
    const parsed = parseCommitNodeId(node.getAttribute('data-id') ?? '');
    if (!parsed || !sameCommit(parsed, commit) || node.closest('[inert], [hidden]')) continue;
    const button = node.querySelector<HTMLElement>('[data-card-main]');
    if (button && button.isConnected && !button.hasAttribute('disabled') && button.getClientRects().length > 0) return button;
  }
  return null;
}

/** What a key belongs to when it is typed in it: a field, so Escape there is the field's. The editor is not one (it is checked on its own). */
const isField = (target: EventTarget | null) => target instanceof HTMLElement
  && !target.closest('.monaco-editor')
  && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.closest('.xterm') !== null);

/** Anything open that takes Escape for itself: a menu, a dialog, the editor's find box, suggestions or context menu. */
const OWNS_ESCAPE = '[data-slot="menu-popup"], [data-slot="select-popup"], [data-slot="popover-popup"], [aria-label="Conversation"] [aria-expanded="true"], [role="dialog"], [role="menu"], .find-widget.visible, .monaco-menu-container, .suggest-widget.visible, .parameter-hints-widget.visible';

/** An open list, menu or dialog has the keyboard, itself or through the button that opened it. Taking it away would close it. */
const popupHoldsKeyboard = () => Boolean(document.activeElement?.closest('[data-slot$="-popup"][data-open], [aria-haspopup][aria-expanded="true"]'));

/**
 * The Review page over the workspace content (full-frame below WorkspaceHeader in Board, Split and phone widths).
 * It stays mounted once opened (hidden and inert while closed), so the chosen file and its scroll survive a close.
 */
export default function CodeWindow({ workspaceFile, commitOpen, fileRequestId, area, returnTo = 'board', onOpenStep, ws, open, opener, openerTarget, cover, showToast, askAI, askInCLI, chatPlacement, chatWaiting, onShowChat, onClose }: CodeWindowProps) {
  const rect = useDockRect(cover);
  const panel = useRef<HTMLDivElement>(null);
  const skipFocusReturn = useRef(false);
  const shownCommit = useRef<CommitRef | null>(null);
  const rememberShownCommit = useCallback((commit: CommitRef | null) => { shownCommit.current = commit; }, []);
  const wasOpen = useRef(false);
  const workspace = ws.branchName;

  const handleClose = useCallback(() => {
    skipFocusReturn.current = false;
    onClose();
  }, [onClose]);
  // Back and Escape first let the open file step back (an unchanged file returns to the diff it came from); only then does Review close.
  const backStep = useRef<(() => boolean) | null>(null);
  const registerBackStep = useCallback((step: (() => boolean) | null) => { backStep.current = step; }, []);
  const [backsToChange, setBacksToChange] = useState(false);
  const goBack = useCallback(() => { if (!backStep.current?.()) handleClose(); }, [handleClose]);

  // Layout effects, so the page around Review moves to make room for it in the same frame it appears in.
  useLayoutEffect(() => {
    setCodeWindowOpen(workspace, open);
    return () => setCodeWindowOpen(workspace, false);
  }, [workspace, open]);
  useLayoutEffect(() => {
    setCodeWindowMounted(workspace, true);
    return () => setCodeWindowMounted(workspace, false);
  }, [workspace]);

  // "Full width" lasts as long as this Review is open: closing it, another workspace or a reload give the chat back as it was.
  useEffect(() => () => chatLayout.setReviewFull(false), [open, workspace]);

  // The agent asked something while its chat is not on screen: say so here, so the answer is one press away.
  const waiting = chatWaiting ?? undefined;
  const chatOnScreen = chatPlacement === 'beside';
  const showChat = useCallback(() => {
    // Where the two do not fit, Review makes way for the chat; the keyboard goes to the terminal, not back to what opened Review.
    if (chatPlacement === 'apart') skipFocusReturn.current = true;
    onShowChat();
    if (chatPlacement === 'apart') onClose({ keepEntry: true });
  }, [chatPlacement, onShowChat, onClose]);
  // Where Review and the chat do not fit side by side, Ctrl+` is this same Show chat (the page leaves the key to Review then)
  useEffect(() => {
    if (!open || chatPlacement !== 'apart') return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (!isChatToggleKey(event)) return;
      event.preventDefault();
      showChat();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, chatPlacement, showChat]);

  // The keyboard goes into Review when it opens, and back to what opened it when it closes. Review can take a while to load: what the
  // person opened meanwhile keeps the keyboard.
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      skipFocusReturn.current = false;
      const frame = requestAnimationFrame(() => { if (!popupHoldsKeyboard()) panel.current?.focus({ preventScroll: true }); });
      return () => cancelAnimationFrame(frame);
    }
    if (!wasOpen.current) return undefined;
    wasOpen.current = false;
    if (skipFocusReturn.current) return undefined;
    // [ and ] may have moved to another commit of the row Review was opened from: the keyboard goes to that commit's card when it is drawn.
    const shown = shownCommit.current;
    const sequence = commitOpen?.sequence;
    const shownCard = shown && sequence && indexInSequence(sequence, shown) >= 0 ? findCommitCard(shown) : null;
    const opened = resolveCodeWindowOpener(opener, openerTarget);
    // The keyboard returns to the control that opened Review (a card's note marker) while it is still on the card of the commit Review shows
    const openedOnShown = Boolean(shown && opened && opened.isConnected && (() => {
      const parsed = parseCommitNodeId(opened.closest('.react-flow__node-commit[data-id], [data-board-node][data-node-type="commit"][data-id]')?.getAttribute('data-id') ?? '');
      return parsed ? sameCommit(parsed, shown) : false;
    })());
    const target = openedOnShown ? opened : (shownCard ?? opened);
    // The keyboard goes back only if it was lost with Review: on the page itself, or still inside the window that just closed. Where the
    // person has already put it (a field, the terminal), it stays.
    const held = document.activeElement;
    const restore = !held || held === document.body || Boolean(held.closest('[data-code-window-backdrop]'));
    if (!shouldRestoreFocus('navigation', restore) || !target) return undefined;
    target.focus({ preventScroll: true });
    // Closing Review can give the chat its place back, and the terminal then takes the keyboard by itself as it comes into view. That
    // is not the person's choice: the first such grab, with no press or key from the person since, hands the keyboard back. The watch is
    // only there when this close put the keyboard back, and ends as soon as it moves to any other control.
    let acted = false;
    const act = () => { acted = true; stop(); };
    const stop = () => {
      window.removeEventListener('pointerdown', act, true);
      window.removeEventListener('keydown', act, true);
      document.removeEventListener('focusin', grabbed, true);
    };
    const grabbed = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      stop();
      if (!event.target.classList.contains('xterm-helper-textarea')) return;
      if (acted) return;
      (openedOnShown ? resolveCodeWindowOpener(opener, openerTarget) : (shownCard && shown ? findCommitCard(shown) : null) ?? resolveCodeWindowOpener(opener, openerTarget))?.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', act, true);
    window.addEventListener('keydown', act, true);
    document.addEventListener('focusin', grabbed, true);
    return stop;
  }, [open, opener, openerTarget, commitOpen]);

  // Escape closes Review, unless a menu, dialog, editor widget, filter or form field inside Review has a use for it first.
  const blocked = useRef(false);
  useEffect(() => {
    if (!open) return undefined;
    const onCapture = (event: KeyboardEvent) => {
      blocked.current = event.key === 'Escape' && (visibleMatch(OWNS_ESCAPE) || isField(event.target));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!escapeReachesNavigation(event.key, event.defaultPrevented, blocked.current)) return;
      setTimeout(() => {
        if (!event.defaultPrevented) {
          goBack();
        }
      }, 0);
    };
    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, goBack]);

  const ask = useCallback(async (message: string, onSaved?: () => void) => {
    skipFocusReturn.current = true;
    let sent = false;
    try {
      sent = await askAI(message, onSaved);
    } finally {
      if (!sent) skipFocusReturn.current = false;
    }
    if (sent) {
      // The person should see the draft in the chat.
      onClose();
    }
    return sent;
  }, [askAI, onClose]);

  const askLines = useCallback(async (path: string, range: LineRange) => {
    skipFocusReturn.current = true;
    const drafted = Boolean(await askInCLI?.(path, range));
    if (drafted) onClose();
    else skipFocusReturn.current = false;
    return drafted;
  }, [askInCLI, onClose]);

  const openStep = useCallback((step: CommitStepLink) => {
    skipFocusReturn.current = true;
    onOpenStep?.(step);
    onClose();
  }, [onOpenStep, onClose]);

  const originText = reviewOriginLabels[returnTo];
  const backText = backsToChange ? 'Change' : originText;
  const backAria = `Back to the ${backsToChange ? 'change' : originText}`;
  const backTitle = `${backAria} (Esc)`;

  const backAction = (
    <button
      type="button"
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={backAria}
      title={backTitle}
      onClick={goBack}
    >
      <span aria-hidden="true">← </span>
      {/* A narrow pane keeps the arrow; the name stays in the label and tooltip so "Repo files" fits beside it. */}
      <span className="hidden @[48rem]:inline">{backText}</span>
      <kbd
        aria-hidden="true"
        className="hidden @[52rem]:inline-flex items-center rounded border border-border bg-muted px-1 py-0.5 font-mono text-xs font-medium leading-none text-muted-foreground"
      >
        Esc
      </kbd>
    </button>
  );

  // With the waiting line above (its own Show chat), the toolbar does not offer a second one.
  const waitingLine = open && Boolean(waiting) && !chatOnScreen;
  const chatButton = waitingLine ? null : chatOnScreen ? (
    <Button type="button" size="sm" variant="outline" className="shrink-0 gap-1 px-0 @[32rem]:px-2 w-7 @[32rem]:w-auto" data-testid="review-chat-toggle" aria-label="Full width"
      title="Hide the chat and give Review the whole width" onClick={() => chatLayout.setReviewFull(true)}>
      <Maximize2 className="size-3.5" aria-hidden="true" /><span className="hidden @[32rem]:inline">Full width</span>
    </Button>
  ) : (
    <Button type="button" size="sm" variant="outline" className="shrink-0 gap-1 px-0 @[32rem]:px-2 w-7 @[32rem]:w-auto" data-testid="review-chat-toggle" aria-label="Show chat"
      title={chatPlacement === 'apart' ? 'Go to the chat. Review keeps your file and place' : 'Bring the chat back beside Review'} onClick={showChat}>
      <MessageSquare className="size-3.5" aria-hidden="true" /><span className="hidden @[32rem]:inline">Show chat</span>
    </Button>
  );

  const breadcrumb = (
    <nav
      aria-label="Breadcrumb"
      data-testid="review-breadcrumb"
      className="hidden @[44rem]:flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden whitespace-nowrap text-xs text-muted-foreground"
    >
      <span className="shrink-0">{originText}</span>
      {area && (
        <>
          <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">›</span>
          <span className="min-w-0 truncate">{area}</span>
        </>
      )}
      <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">›</span>
      <span className="shrink-0 font-medium text-foreground">Review</span>
    </nav>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      data-code-window-backdrop=""
      hidden={!open}
      inert={open ? undefined : true}
      className={cn(
        'fixed z-30 flex bg-background animate-fade-in',
        !rect && 'hidden',
      )}
      style={rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : undefined}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role="region"
        aria-label="Review"
        data-code-window=""
        className="@container flex h-full w-full min-h-0 flex-col overflow-hidden rounded-none border-0 bg-background outline-hidden"
      >
        {waitingLine && waiting && (
          <div role="status" data-testid="review-waiting" className="flex shrink-0 items-center gap-2 border-b border-border bg-warning/10 px-3 py-1.5 text-xs text-foreground">
            <BellRing className="size-3.5 shrink-0 text-warning-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{harnessName(waiting.harness)} is waiting for your answer</span>
            <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={showChat}>Show chat</Button>
          </div>
        )}
        {workspaceFile && open && <WorkspaceFileView file={workspaceFile} requestId={fileRequestId} backAction={backAction} breadcrumb={breadcrumb} onAskInCLI={askInCLI ? askLines : undefined} />}
        <div style={{ display: workspaceFile ? 'none' : 'contents' }} hidden={!!workspaceFile} inert={workspaceFile ? true : undefined}>
        <CodeSection
          ws={ws}
          active={open && !workspaceFile}
          autoSelect
          requestId={fileRequestId}
          onShownCommit={rememberShownCommit}
          commitOpen={commitOpen}
          area={area}
          returnTo={returnTo}
          onOpenStep={openStep}
          backAction={backAction}
          registerBackStep={registerBackStep}
          onBackToChange={setBacksToChange}
          breadcrumb={breadcrumb}
          showToast={showToast}
          onAskInCLI={askInCLI ? askLines : undefined}
          onAskAI={ask}
          panelActions={chatButton}
        />
        </div>
      </div>
    </div>,
    document.body,
  );
}
