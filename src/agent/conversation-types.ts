export type ConversationAgent = 'claude' | 'codex';

export interface ConversationCommand {
  invocation: string;
  description: string;
  kind: 'workspace' | 'command' | 'plugin';
  clash: boolean;
}

export type ConversationEntry =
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
