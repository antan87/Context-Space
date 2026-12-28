/** What the backup agent is told when it takes over from an agent that a usage limit stopped. */
/** Long requests are cut: the agent also gets the latest messages of the chat, and the plan is in the workspace. */
const MAX_REQUEST = 4_000;
const MAX_FILES = 20;

export interface Handover {
  /** The agent the limit stopped, as the chat names it. */
  from: string;
  /** The limit's own name, such as "Five-hour limit"; null when the agent did not name one. */
  limit: string | null;
  /** The last thing it was asked, or null when the chat has no such message. */
  request: string | null;
  /** The agent that asked it, as the chat names it; left out when the person did. */
  askedBy?: string;
  /** The request came with files, which are sent along. */
  attached?: boolean;
  /** The files the stopped agent changed lately, newest last. */
  files: readonly string[];
}

export const limitWords = (limit: string | null): string => limit?.toLowerCase() ?? 'usage limit';

/** Sent as the person's message, so the chat shows exactly what the agent was told. */
export function handoverMessage({ from, limit, request, askedBy, attached, files }: Handover): string {
  const cut = request && request.length > MAX_REQUEST ? `${request.slice(0, MAX_REQUEST)}…` : request;
  const shown = files.slice(-MAX_FILES);
  return [
    `${from} reached its ${limitWords(limit)} and stopped. Take over and finish its work.`,
    ...(cut ? [`The last request${askedBy ? `, from ${askedBy},` : ''} was:\n\n${cut.split('\n').map((line) => `> ${line}`).join('\n')}`] : []),
    ...(attached ? ['The files that came with the request are attached.'] : []),
    ...(shown.length ? [`${from} changed these files lately:\n${shown.map((file) => `- ${file}`).join('\n')}`] : []),
    `First read the workspace instructions and the plan, and look at the changes that are not committed: ${from} may have stopped in the middle of one. Keep its work, do not start over. If nothing was left unfinished, just say so.`,
  ].join('\n\n');
}
