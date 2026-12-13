/**
 * Puts the keyboard in the terminal of a workspace's chat after Show chat. The terminal of the session that is selected in the deck gets it
 * (not the first one on the page). It is asked once, after the chat has had a frame to appear, and only while the keyboard is still where
 * the press of the button left it (on that button, on the page, or in Review that has just made way): if the person has put it anywhere
 * else meanwhile, a field, another button or the terminal itself, it is left there.
 */
export function focusChatTerminal(workspace: string): void {
  const pressed = document.activeElement;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const active = document.activeElement;
    const whereItWasLeft = !active || active === document.body || active === pressed || !active.isConnected || Boolean(active.closest('[data-code-window-backdrop]'));
    if (!whereItWasLeft) return;
    const pane = document.querySelector<HTMLElement>(`[data-workspace-pane="${CSS.escape(workspace)}"]`);
    if (!pane || pane.getClientRects().length === 0) return;
    const input = pane.querySelector<HTMLElement>('[data-testid="terminal-pane"][data-primary="true"] .xterm-helper-textarea')
      ?? pane.querySelector<HTMLElement>('.xterm-helper-textarea');
    input?.focus({ preventScroll: true });
  }));
}
