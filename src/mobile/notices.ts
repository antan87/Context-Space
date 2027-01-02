/**
 * @module mobile/notices
 * What the app itself said in a chat, such as that another agent took over. Only sentences that are known here go to a
 * phone: others can hold an error, a path or a sign-in link.
 */

import type { PhoneNotice } from '../shared/phone-chats.js';
import type { OpenChat } from './chats.js';

const MAX_NOTICES = 40;
const MAX_CHARS = 300;

const SAFE: readonly RegExp[] = [
  /^.+ reached its .+\. .+ takes over\.$/,
  /^Continued after the .+ reset\.$/,
  /^Did not continue: .+ is still reached\.$/,
  /^Agent-to-agent limit reached \(\d+\/\d+ hops\)\./,
  /^Paused the queue because .+\.$/,
  /^Dropped a queued message because .+\.$/,
  /^Couldn't (?:switch|set effort) to .+; still .+\.$/,
  /^Couldn't confirm (?:effort|the switch to) .+\.$/,
  /^The agent did not finish stopping\.$/,
];
/** What stands behind the colon is left out: it can be any error. */
const WITHOUT_REASON = /^(Will not continue at the reset|Could not continue|Paused the queue): /;

function safe(text: string): string | undefined {
  const reason = WITHOUT_REASON.exec(text);
  if (reason) return `${reason[1]}.`;
  return text.length <= MAX_CHARS && !text.includes('://') && SAFE.some((known) => known.test(text)) ? text : undefined;
}

/** `shown` are the messages on the phone: a notice goes under one of those. */
export function noticesOf({ entries, room }: OpenChat, shown: readonly { readonly id: string }[]): PhoneNotice[] {
  const ids = new Set(shown.map(({ id }) => id));
  const notices: PhoneNotice[] = [];
  let after: string | null = null;
  entries.forEach(({ kind, text = '' }, index) => {
    const meta = room?.entryMeta[index];
    if (!meta) return;
    if (ids.has(meta.entryId)) after = meta.entryId;
    const said = kind === 'notice' ? safe(text.trim()) : undefined;
    // Before the first message that is shown, it belongs to one that is too long ago for the phone.
    if (said && (after !== null || !shown.length)) notices.push({ id: meta.entryId, after, text: said, at: meta.createdAt });
  });
  return notices.slice(-MAX_NOTICES);
}
