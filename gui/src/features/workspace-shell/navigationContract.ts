type NavigationIntent = 'close' | 'back' | 'escape';
type NavigationScope = 'inline' | 'destination' | 'none';
type NavigationAction = 'dismiss-inline' | 'return-to-conversation' | 'step-back' | 'none';
type FocusReason = 'navigation' | 'background';

/** Inner controls can claim Escape in capture or consume it before navigation handles it. */
export function escapeReachesNavigation(key: string, defaultPrevented: boolean, claimedByInnerControl: boolean): boolean {
  return key === 'Escape' && !defaultPrevented && !claimedByInnerControl;
}

/**
 * Use the innermost open scope. A Back action delegates to that scope's existing trail, including its
 * revision, file, line and scroll state. At the start of the trail, explicit Back may be left to the caller
 * (including browser Back). A scope with a Back control that exits, like Review, can opt into that fallback.
 */
export function navigationAction(intent: NavigationIntent, {
  scope, canGoBack = false, closeWhenBackIsUnavailable = false,
}: {
  scope: NavigationScope;
  canGoBack?: boolean;
  closeWhenBackIsUnavailable?: boolean;
}): NavigationAction {
  if (scope === 'none') return 'none';
  if (intent !== 'close' && canGoBack) return 'step-back';
  if (intent === 'back' && !closeWhenBackIsUnavailable) return 'none';
  return scope === 'inline' ? 'dismiss-inline' : 'return-to-conversation';
}

/** Background updates leave focus alone. Navigation restores it only if the closing surface still held it or it was lost. */
export function shouldRestoreFocus(reason: FocusReason, focusWasLost: boolean): boolean {
  return reason === 'navigation' && focusWasLost;
}

/** The caller supplies the visible, focusable controls (for example a workspace menu button when the opener is folded away). */
export function focusReturnTarget<T>(
  reason: FocusReason, focusWasLost: boolean, opener: T | null, fallback: T | null, isAvailable: (target: T) => boolean,
): T | null {
  if (!shouldRestoreFocus(reason, focusWasLost)) return null;
  if (opener !== null && isAvailable(opener)) return opener;
  return fallback !== null && isAvailable(fallback) ? fallback : null;
}
