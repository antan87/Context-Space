import { dashboardSessionFetch } from '../../lib/requests/terminals.js';

export class ConversationActionError extends Error {
  field?: string;
  readonly reported: boolean;
  constructor(message: string, field?: string, reported = false) {
    super(message);
    this.field = field;
    this.reported = reported;
  }
}

export async function postConversationAction(path: string, id: string | null, body: Record<string, unknown>) {
  const response = await dashboardSessionFetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, ...body }),
  });
  const result = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    throw new ConversationActionError(
      typeof result?.error === 'string' ? result.error : 'The app could not reach the conversation.',
      typeof result?.field === 'string' ? result.field : undefined,
      result?.reported === true,
    );
  }
  return result;
}
