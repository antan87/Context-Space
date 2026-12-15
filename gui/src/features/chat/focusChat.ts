/**
 * Puts the keyboard in the workspace conversation or selected terminal after Show chat.
 * It is asked once, after the chat has had a frame to appear, and only while the keyboard is still where
 * the press of the button left it (on that button, on the page, or in Review that has just made way): if the person has put it anywhere
 * else meanwhile, a field, another button or the terminal itself, it is left there.
 */
export function focusWorkspaceChat(workspace: string): void {
  const pressed = document.activeElement;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const active = document.activeElement;
    const whereItWasLeft = !active || active === document.body || active === pressed || !active.isConnected || Boolean(active.closest('[data-code-window-backdrop]'));
    if (!whereItWasLeft) return;
    const pane = document.querySelector<HTMLElement>(`[data-workspace-pane="${CSS.escape(workspace)}"]`);
    if (!pane || pane.getClientRects().length === 0) return;
    const inputs = pane.querySelectorAll<HTMLElement>('[data-conversation-agent]:not(:disabled), [data-testid="terminal-pane"][data-primary="true"] .xterm-helper-textarea');
    const draft = pane.querySelector<HTMLElement>('[data-conversation-composer]');
    const input = draft?.getClientRects().length ? draft : [...inputs].find((element) => element.getClientRects().length > 0);
    (input ?? pane.querySelector<HTMLElement>('[data-conversation-picker]'))?.focus({ preventScroll: true });
  }));
}
