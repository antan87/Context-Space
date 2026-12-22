/** How long a hidden screen's data is kept, so showing that screen again within the hour starts from what it last knew. */
const KEEP_WHILE_HIDDEN_MS = 60 * 60_000;

/**
 * Query options for a screen that stays mounted while hidden, such as the chat of a workspace you left.
 * `enabled: false` alone only stops new reads: the hidden screen still counts as a reader, so a read already under way
 * keeps one of the browser's few connections to its end. Unsubscribing lets the query cancel it, unless another screen
 * still needs the same data. The server may still finish work it has started.
 */
export const readWhileShown = (shown: boolean) => ({ subscribed: shown, gcTime: KEEP_WHILE_HIDDEN_MS });
