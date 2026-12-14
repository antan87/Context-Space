export type ConversationAgent = 'claude' | 'codex';

export interface ConversationCommand {
  invocation: string;
  description: string;
  kind: 'workspace' | 'command' | 'plugin';
  clash: boolean;
}

export interface ConversationPermission {
  kind: 'permission';
  requestId: string;
  operation: 'command' | 'edit' | 'tool' | 'access' | 'network' | 'other';
  detailKind: 'command' | 'text';
  detail: string;
  fileCount?: number;
  command?: string;
  allowOnce: boolean;
  scope: 'once' | 'turn';
  unknown: boolean;
  status: 'waiting' | 'allowed' | 'denied' | 'not-run' | 'stopped';
  text?: string;
}

const permissionAction: Record<Exclude<ConversationPermission['operation'], 'edit'>, string> = {
  command: 'to run a command',
  tool: 'to use a tool',
  access: 'for more access',
  network: 'to reach the internet',
  other: 'for permission',
};

export function permissionHeading(
  entry: Pick<ConversationPermission, 'operation' | 'status' | 'fileCount' | 'detail' | 'unknown'>,
  name: string,
): string {
  const verb = entry.status === 'waiting' ? 'asks' : 'asked';
  if (entry.operation === 'edit') {
    const count = entry.fileCount ?? (entry.unknown ? 0 : entry.detail.split('\n').filter(Boolean).length);
    return `${name} ${verb} to change ${count > 1 ? `${count} files` : 'a file'}`;
  }
  return `${name} ${verb} ${permissionAction[entry.operation]}`;
}

export type ConversationEntry =
  | ConversationPermission
  | { kind: 'user' | 'agent' | 'notice'; text: string }
  | { kind: 'activity'; id: string; title: string; status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'stopped'; paths: string[] };

export interface ConversationModel {
  current: string;
  options: { value: string; label: string }[];
}

export interface ConversationSnapshot {
  id: string;
  agent: ConversationAgent;
  status: 'starting' | 'ready' | 'working' | 'stopping' | 'changing-model' | 'ended';
  entries: ConversationEntry[];
  commands: ConversationCommand[] | null;
  model: ConversationModel | null;
  turnId?: string;
  memoryTokens: number | null;
}
