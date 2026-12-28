import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  canOpenCodexSessionInWorkspace,
  canTransferClaudeSessionInWorkspace,
  getClaudeProjectFolderName,
  getAntigravityDir,
  isCanonicalPathWithin,
  isNoiseUserRecord,
  claudeRecordText,
  codexMessageText,
  codexSessionId,
  isCodexSessionId,
  isInjectedContextText,
  isCodexInjectedMessage,
  getSessionTranscript,
  findSessions,
  findActiveAssistants,
  clearSessionFinderCache,
  openCopilotDb,
  extractRecordUsage,
  type CopilotSessionRow,
  type CopilotTurnCountRow,
  type CopilotTranscriptTurnRow,
} from './session-finder.js';

describe('getClaudeProjectFolderName', () => {
  it('matches Claude Code encoding for a Windows path (colon, backslash, dot, underscore)', () => {
    expect(getClaudeProjectFolderName('C:\\Users\\anton.patron\\Git\\workspaces\\improve_las'))
      .toBe('C--Users-anton-patron-Git-workspaces-improve-las');
  });

  it('maps each separator to its own dash without collapsing runs', () => {
    // `C:\` is three non-alphanumerics (colon + backslash) around the drive → `C--`.
    expect(getClaudeProjectFolderName('C:\\Git')).toBe('C--Git');
  });

  it('encodes a POSIX path', () => {
    expect(getClaudeProjectFolderName('/home/a.b/Git/my_repo'))
      .toBe('-home-a-b-Git-my-repo');
  });

  it('preserves case', () => {
    expect(getClaudeProjectFolderName('C:\\Git\\NexusFlow')).toBe('C--Git-NexusFlow');
  });
});

describe('isNoiseUserRecord', () => {
  const mk = (text: string, extra: any = {}) => ({ type: 'user', message: { content: text }, ...extra });

  it('flags meta records', () => {
    expect(isNoiseUserRecord({ isMeta: true, message: { content: 'anything' } }, 'anything')).toBe(true);
  });

  it('flags local-command caveats and slash-command wrappers', () => {
    expect(isNoiseUserRecord(mk('<local-command-caveat>Caveat: ...'), '<local-command-caveat>Caveat: ...')).toBe(true);
    expect(isNoiseUserRecord(mk('<command-name>/plan</command-name>'), '<command-name>/plan</command-name>')).toBe(true);
    expect(isNoiseUserRecord(mk('<local-command-stdout>done</local-command-stdout>'), '<local-command-stdout>done</local-command-stdout>')).toBe(true);
  });

  it('flags empty text and tool-result-only content', () => {
    expect(isNoiseUserRecord(mk(''), '')).toBe(true);
    expect(isNoiseUserRecord({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }, '')).toBe(true);
  });

  it('accepts a real typed prompt', () => {
    expect(isNoiseUserRecord(mk('Please refactor the auth module'), 'Please refactor the auth module')).toBe(false);
  });
});

describe('claudeRecordText', () => {
  it('reads string content', () => {
    expect(claudeRecordText({ message: { content: 'hello' } })).toBe('hello');
  });
  it('joins text blocks from array content', () => {
    expect(claudeRecordText({ message: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } })).toBe('a b');
  });
});

describe('codexMessageText', () => {
  it('joins the text parts of a response_item message payload', () => {
    expect(codexMessageText({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello ' }, { type: 'input_text', text: 'world' }] }))
      .toBe('hello world');
  });
  it('handles string content', () => {
    expect(codexMessageText({ content: 'plain' })).toBe('plain');
  });
});

describe('codexSessionId', () => {
  it('uses session_meta.payload.id instead of the timestamped rollout filename', () => {
    expect(codexSessionId({
      type: 'session_meta',
      payload: { id: '0199a213-81c0-7800-8aa1-bbab2a035a53', cwd: '/repo' },
    })).toBe('0199a213-81c0-7800-8aa1-bbab2a035a53');
  });

  it('ignores unrelated or empty records', () => {
    expect(codexSessionId({ type: 'turn_context', payload: { id: 'wrong' } })).toBeNull();
    expect(codexSessionId({ type: 'session_meta', payload: { id: '' } })).toBeNull();
    expect(codexSessionId({ type: 'session_meta', payload: { id: 'thread-name' } })).toBeNull();
  });
});

describe('isCodexSessionId', () => {
  it('accepts only complete UUIDs', () => {
    expect(isCodexSessionId('0199a213-81c0-7800-8aa1-bbab2a035a53')).toBe(true);
    expect(isCodexSessionId('53')).toBe(false);
    expect(isCodexSessionId('0199a213-81c0-7800-8aa1-bbab2a035a53; whoami')).toBe(false);
  });
});

describe('Codex Desktop workspace authorization', () => {
  const sessionId = '0199a213-81c0-7800-8aa1-bbab2a035a53';
  let codexHome = '';
  let workspacePath = '';
  let previousCodexHome: string | undefined;

  beforeEach(async () => {
    previousCodexHome = process.env.CODEX_HOME;
    codexHome = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-codex-authorization-'));
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-workspace-'));
    process.env.CODEX_HOME = codexHome;
    await fs.mkdir(path.join(codexHome, 'sessions'), { recursive: true });
  });

  afterEach(async () => {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    await fs.rm(codexHome, { recursive: true, force: true });
    await fs.rm(workspacePath, { recursive: true, force: true });
  });

  it('requires a matching session_meta cwd inside the canonical workspace', async () => {
    await fs.writeFile(
      path.join(codexHome, 'sessions', 'rollout.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: sessionId, cwd: workspacePath } }),
    );

    await expect(canOpenCodexSessionInWorkspace(workspacePath, [], sessionId)).resolves.toBe(true);
  });

  it('rejects a fuzzy transcript mention when session_meta has no cwd', async () => {
    await fs.writeFile(
      path.join(codexHome, 'sessions', 'old-rollout.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: sessionId } }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: workspacePath },
        }),
      ].join('\n'),
    );

    await expect(canOpenCodexSessionInWorkspace(workspacePath, [], sessionId)).resolves.toBe(false);
  });

  it('keeps POSIX path authorization case-sensitive', () => {
    expect(isCanonicalPathWithin('/workspaces/NexusFlow', '/workspaces/nexusflow/repo', 'linux'))
      .toBe(false);
  });

  it('matches Windows canonical paths case-insensitively', () => {
    expect(isCanonicalPathWithin('C:\\Workspaces\\NexusFlow', 'c:\\workspaces\\nexusflow\\repo', 'win32'))
      .toBe(true);
  });
});

describe('Claude Desktop transfer authorization', () => {
  const sessionId = '0199a213-81c0-7800-8aa1-bbab2a035a53';
  let claudeConfigDir = '';
  let workspacePath = '';
  let outsidePath = '';
  let previousClaudeConfigDir: string | undefined;

  beforeEach(async () => {
    previousClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
    claudeConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-claude-authorization-'));
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-workspace-'));
    outsidePath = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-outside-'));
    process.env.CLAUDE_CONFIG_DIR = claudeConfigDir;
    await fs.mkdir(
      path.join(claudeConfigDir, 'projects', getClaudeProjectFolderName(workspacePath)),
      { recursive: true },
    );
  });

  afterEach(async () => {
    if (previousClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousClaudeConfigDir;
    await fs.rm(claudeConfigDir, { recursive: true, force: true });
    await fs.rm(workspacePath, { recursive: true, force: true });
    await fs.rm(outsidePath, { recursive: true, force: true });
  });

  it('requires the exact UUID and a canonical recorded cwd in the workspace', async () => {
    await fs.writeFile(
      path.join(claudeConfigDir, 'projects', getClaudeProjectFolderName(workspacePath), `${sessionId}.jsonl`),
      JSON.stringify({ type: 'user', sessionId, cwd: workspacePath }),
    );

    await expect(canTransferClaudeSessionInWorkspace(workspacePath, [], sessionId)).resolves.toBe(true);
  });

  it('rejects a lossy-folder collision whose recorded cwd is outside the workspace', async () => {
    await fs.writeFile(
      path.join(claudeConfigDir, 'projects', getClaudeProjectFolderName(workspacePath), `${sessionId}.jsonl`),
      JSON.stringify({ type: 'user', sessionId, cwd: outsidePath }),
    );

    await expect(canTransferClaudeSessionInWorkspace(workspacePath, [], sessionId)).resolves.toBe(false);
    await expect(canTransferClaudeSessionInWorkspace(workspacePath, [], `${sessionId}; whoami`)).resolves.toBe(false);
  });
});

describe('Codex transcript identity', () => {
  const targetId = '0199a213-81c0-7800-8aa1-bbab2a035a53';
  const otherId = '0199a213-81c0-7800-8aa1-bbab2a035a54';
  let codexHome = '';
  let previousCodexHome: string | undefined;

  beforeEach(async () => {
    previousCodexHome = process.env.CODEX_HOME;
    codexHome = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-codex-sessions-'));
    process.env.CODEX_HOME = codexHome;
    await fs.mkdir(path.join(codexHome, 'sessions'), { recursive: true });
  });

  afterEach(async () => {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    await fs.rm(codexHome, { recursive: true, force: true });
  });

  it('verifies session_meta even when another rollout filename has the requested suffix', async () => {
    const sessionsDir = path.join(codexHome, 'sessions');
    await fs.writeFile(
      path.join(sessionsDir, `rollout-timestamp-${targetId}.jsonl`),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: otherId } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: 'wrong' } }),
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(sessionsDir, 'renamed-rollout.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: targetId } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: 'correct' } }),
      ].join('\n'),
    );

    await expect(getSessionTranscript('codex', targetId)).resolves.toEqual([
      { role: 'assistant', content: 'correct', timestamp: undefined },
    ]);
  });

  it('rejects partial or attacker-controlled ids before scanning files', async () => {
    await expect(getSessionTranscript('codex', '53')).rejects.toThrow(/Invalid Codex session id/);
  });
});

describe('isInjectedContextText', () => {
  it('flags Codex and Copilot injected context', () => {
    expect(isInjectedContextText('<environment_context>\n  <cwd>...')).toBe(true);
    expect(isInjectedContextText('<user_instructions>do X</user_instructions>')).toBe(true);
    expect(isInjectedContextText('<system_reminder> Custom instructions')).toBe(true);
  });
  it('does not flag a real prompt', () => {
    expect(isInjectedContextText('Refactor the auth module')).toBe(false);
  });
  it("leaves Codex's AGENTS.md heading to the Codex check, so a Copilot prompt that quotes one is kept", () => {
    expect(isInjectedContextText('# AGENTS.md instructions for /home/me/ws\n\n<INSTRUCTIONS>\nx')).toBe(false);
  });
});

describe('isCodexInjectedMessage', () => {
  const agents = '# AGENTS.md instructions for /home/me/ws\n\n<INSTRUCTIONS>\n# Repo guidance';
  const withProvenance = (...types: string[]) => ({ role: 'user', internal_chat_message_metadata_passthrough: { content_item_metadata: types.map((type) => ({ provenance: { type } })) } });
  it("flags Codex's AGENTS.md and harness context by its provenance, so a saved conversation is named by the first real message", () => {
    expect(isCodexInjectedMessage(withProvenance('agents_md', 'harness'), agents)).toBe(true);
  });
  it('keeps a message the person typed, even when it quotes an AGENTS.md block', () => {
    expect(isCodexInjectedMessage(withProvenance('user'), `${agents}\n\nReview the block above`)).toBe(false);
    expect(isCodexInjectedMessage(withProvenance('agents_md', 'user'), agents)).toBe(false);
  });
  it('falls back to the text in older rollouts without provenance', () => {
    expect(isCodexInjectedMessage({ role: 'user' }, agents)).toBe(true);
    expect(isCodexInjectedMessage({ role: 'user' }, '# AGENTS.md instructions for C:\\Users\\me\\ws\r\n\r\n<INSTRUCTIONS>\r\nx')).toBe(true);
    expect(isCodexInjectedMessage({ role: 'user' }, '<environment_context>\n  <cwd>x</cwd>')).toBe(true);
    expect(isCodexInjectedMessage({ role: 'user' }, '# AGENTS.md instructions for the new repo: please write them')).toBe(false);
    expect(isCodexInjectedMessage({ role: 'user' }, 'Refactor the auth module')).toBe(false);
  });
});

describe('getAntigravityDir', () => {
  const origAg = process.env.ANTIGRAVITY_CLI_HOME;
  const origGemini = process.env.GEMINI_CLI_HOME;

  afterEach(() => {
    if (origAg === undefined) delete process.env.ANTIGRAVITY_CLI_HOME;
    else process.env.ANTIGRAVITY_CLI_HOME = origAg;
    if (origGemini === undefined) delete process.env.GEMINI_CLI_HOME;
    else process.env.GEMINI_CLI_HOME = origGemini;
  });

  it('prefers ANTIGRAVITY_CLI_HOME when set', () => {
    process.env.ANTIGRAVITY_CLI_HOME = '/custom/ag-home';
    process.env.GEMINI_CLI_HOME = '/custom/gemini-home';
    expect(getAntigravityDir()).toBe('/custom/ag-home');
  });

  it('supports GEMINI_CLI_HOME when ANTIGRAVITY_CLI_HOME is unset', () => {
    delete process.env.ANTIGRAVITY_CLI_HOME;
    process.env.GEMINI_CLI_HOME = '/custom/gemini-home';
    expect(getAntigravityDir()).toBe(path.join('/custom/gemini-home', 'antigravity-cli'));
  });

  it('handles GEMINI_CLI_HOME already pointing to antigravity-cli directory', () => {
    delete process.env.ANTIGRAVITY_CLI_HOME;
    process.env.GEMINI_CLI_HOME = path.join('/custom/gemini-home', 'antigravity-cli');
    expect(getAntigravityDir()).toBe(path.join('/custom/gemini-home', 'antigravity-cli'));
  });

  it('falls back to default homedir location when no env vars are set', () => {
    delete process.env.ANTIGRAVITY_CLI_HOME;
    delete process.env.GEMINI_CLI_HOME;
    expect(getAntigravityDir()).toBe(path.join(os.homedir(), '.gemini', 'antigravity-cli'));
  });
});

describe('JSON error boundaries and malformed lines resilience', () => {
  let tempDir = '';
  let workspaceDir = '';
  let prevAg: string | undefined;
  let prevClaude: string | undefined;
  let prevCodex: string | undefined;

  beforeEach(async () => {
    clearSessionFinderCache();
    prevAg = process.env.ANTIGRAVITY_CLI_HOME;
    prevClaude = process.env.CLAUDE_CONFIG_DIR;
    prevCodex = process.env.CODEX_HOME;

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-json-resilience-'));
    workspaceDir = path.join(tempDir, 'workspace');
    await fs.mkdir(workspaceDir, { recursive: true });

    process.env.ANTIGRAVITY_CLI_HOME = path.join(tempDir, 'ag');
    process.env.CLAUDE_CONFIG_DIR = path.join(tempDir, 'claude');
    process.env.CODEX_HOME = path.join(tempDir, 'codex');

    await fs.mkdir(process.env.ANTIGRAVITY_CLI_HOME, { recursive: true });
    await fs.mkdir(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
    await fs.mkdir(path.join(process.env.CODEX_HOME, 'sessions'), { recursive: true });
  });

  afterEach(async () => {
    clearSessionFinderCache();
    if (prevAg === undefined) delete process.env.ANTIGRAVITY_CLI_HOME;
    else process.env.ANTIGRAVITY_CLI_HOME = prevAg;
    if (prevClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prevClaude;
    if (prevCodex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodex;

    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('continues parsing Claude session files despite malformed JSON lines', async () => {
    const claudeFolder = getClaudeProjectFolderName(workspaceDir);
    const claudeProjDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', claudeFolder);
    await fs.mkdir(claudeProjDir, { recursive: true });

    const sessionId = '0199a213-81c0-7800-8aa1-bbab2a035a99';
    await fs.writeFile(
      path.join(claudeProjDir, `${sessionId}.jsonl`),
      [
        '{ INVALID JSON LINE }',
        JSON.stringify({ type: 'user', sessionId, timestamp: '2026-08-19T08:00:00.000Z', message: { content: 'Valid prompt' } }),
        'CORRUPTED TEXT',
        JSON.stringify({ type: 'assistant', sessionId, timestamp: '2026-08-19T08:01:00.000Z', message: { content: 'Valid response' } }),
      ].join('\n'),
    );

    const sessions = await findSessions(workspaceDir);
    expect(sessions.find((s) => s.id === sessionId)).toBeDefined();
    expect(sessions.find((s) => s.id === sessionId)?.title).toBe('Valid prompt');

    const transcript = await getSessionTranscript('claude', sessionId);
    expect(transcript).toHaveLength(2);
    expect(transcript[0].content).toBe('Valid prompt');
    expect(transcript[1].content).toBe('Valid response');
  });

  it('loads only the requested history source while preserving the combined listing', async () => {
    const claudeId = '0199a213-81c0-7800-8aa1-bbab2a035a91';
    const workspaceId = '0199a213-81c0-7800-8aa1-bbab2a035a92';
    const claudeProjDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', getClaudeProjectFolderName(workspaceDir));
    await fs.mkdir(claudeProjDir, { recursive: true });
    await fs.writeFile(path.join(claudeProjDir, `${claudeId}.jsonl`), JSON.stringify({
      type: 'user', sessionId: claudeId, cwd: workspaceDir, timestamp: '2026-08-19T08:00:00.000Z',
      message: { content: 'Claude prompt' },
    }));
    const workspaceSessionsDir = path.join(workspaceDir, '.sessions');
    await fs.mkdir(workspaceSessionsDir, { recursive: true });
    await fs.writeFile(path.join(workspaceSessionsDir, `${workspaceId}.jsonl`), JSON.stringify({
      sessionId: workspaceId, provider: 'codex', userPrompt: 'Workspace prompt', timestamp: '2026-08-19T09:00:00.000Z',
    }));

    expect((await findSessions(workspaceDir, [], 'claude')).map(session => session.id)).toEqual([claudeId]);
    expect((await findSessions(workspaceDir, [], 'workspace')).map(session => session.id)).toEqual([workspaceId]);
    expect((await findSessions(workspaceDir, [], 'codex')).map(session => session.id)).toEqual([]);
    expect((await findSessions(workspaceDir)).map(session => session.id)).toEqual([workspaceId, claudeId]);
  });

  it('with newest, reads Claude history from the most recently active and stops once it has enough', async () => {
    const claudeProjDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', getClaudeProjectFolderName(workspaceDir));
    await fs.mkdir(claudeProjDir, { recursive: true });
    const ids = ['0199a213-81c0-7800-8aa1-bbab2a035b01', '0199a213-81c0-7800-8aa1-bbab2a035b02', '0199a213-81c0-7800-8aa1-bbab2a035b03'];
    for (const [index, id] of ids.entries()) {
      const file = path.join(claudeProjDir, `${id}.jsonl`);
      await fs.writeFile(file, JSON.stringify({ type: 'user', sessionId: id, cwd: workspaceDir, timestamp: '2026-08-19T08:00:00.000Z', message: { content: `Prompt ${index}` } }));
      // The last one written is the most recently active.
      await fs.utimes(file, new Date(2026, 7, 19, 8, index), new Date(2026, 7, 19, 8, index));
    }
    expect((await findSessions(workspaceDir, [], 'claude')).length).toBe(3);
    expect((await findSessions(workspaceDir, [], 'claude', { newest: 1 })).map((session) => session.id)).toEqual([ids[2]]);
  });

  it('continues parsing Antigravity transcript despite malformed JSON lines', async () => {
    const convId = '0199a213-81c0-7800-8aa1-bbab2a035a98';
    const brainLogDir = path.join(process.env.ANTIGRAVITY_CLI_HOME!, 'brain', convId, '.system_generated', 'logs');
    await fs.mkdir(brainLogDir, { recursive: true });

    await fs.writeFile(
      path.join(brainLogDir, 'transcript.jsonl'),
      [
        '{ MALFORMED JSON }',
        JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>Build feature X</USER_REQUEST>', timestamp: '2026-08-19T08:00:00.000Z' }),
        'INVALID LINE',
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Feature built.', timestamp: '2026-08-19T08:01:00.000Z' }),
      ].join('\n'),
    );

    const transcript = await getSessionTranscript('antigravity', convId);
    expect(transcript).toHaveLength(2);
    expect(transcript[0].content).toBe('Build feature X');
    expect(transcript[1].content).toBe('Feature built.');
  });

  describe('findActiveAssistants', () => {
    it('returns empty array when no assistants have sessions', async () => {
      const active = await findActiveAssistants(workspaceDir);
      expect(active).toEqual([]);
    });

    it('detects active Antigravity session and ignores unrelated workspaces', async () => {
      const agHistoryPath = path.join(process.env.ANTIGRAVITY_CLI_HOME!, 'history.jsonl');
      await fs.writeFile(
        agHistoryPath,
        [
          JSON.stringify({ conversationId: 'conv-other', workspace: '/some/other/workspace' }),
          JSON.stringify({ conversationId: 'conv-target', workspace: workspaceDir }),
        ].join('\n'),
      );

      const active = await findActiveAssistants(workspaceDir);
      expect(active).toContain('antigravity');

      const activeOther = await findActiveAssistants('/completely/unrelated/path');
      expect(activeOther).not.toContain('antigravity');
    });

    it('detects active Claude session in projects directory', async () => {
      const claudeFolder = getClaudeProjectFolderName(workspaceDir);
      const claudeProjDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', claudeFolder);
      await fs.mkdir(claudeProjDir, { recursive: true });
      await fs.writeFile(path.join(claudeProjDir, 'session-123.jsonl'), '{"type":"user"}');

      const active = await findActiveAssistants(workspaceDir);
      expect(active).toContain('claude');
    });

    it('detects active Codex session matching workspace cwd', async () => {
      const codexSessionsDir = path.join(process.env.CODEX_HOME!, 'sessions');
      await fs.writeFile(
        path.join(codexSessionsDir, 'rollout-2026.jsonl'),
        [
          JSON.stringify({ type: 'session_meta', payload: { id: '0199a213-81c0-7800-8aa1-bbab2a035a53', cwd: workspaceDir } }),
          JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: 'hello' } }),
        ].join('\n'),
      );

      const active = await findActiveAssistants(workspaceDir);
      expect(active).toContain('codex');
    });

    it('returns deduplicated list of active assistants when multiple harnesses are active', async () => {
      // 1. Antigravity
      const agHistoryPath = path.join(process.env.ANTIGRAVITY_CLI_HOME!, 'history.jsonl');
      await fs.writeFile(
        agHistoryPath,
        [
          JSON.stringify({ conversationId: 'conv-1', workspace: workspaceDir }),
          JSON.stringify({ conversationId: 'conv-2', workspace: workspaceDir }),
        ].join('\n'),
      );

      // 2. Claude
      const claudeFolder = getClaudeProjectFolderName(workspaceDir);
      const claudeProjDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', claudeFolder);
      await fs.mkdir(claudeProjDir, { recursive: true });
      await fs.writeFile(path.join(claudeProjDir, 'session-abc.jsonl'), '{"type":"user"}');

      const active = await findActiveAssistants(workspaceDir);
      expect(active).toHaveLength(2);
      expect(active).toContain('antigravity');
      expect(active).toContain('claude');
    });

    it('leverages caching and detects updates when new sessions are added', async () => {
      const agHistoryPath = path.join(process.env.ANTIGRAVITY_CLI_HOME!, 'history.jsonl');
      await fs.writeFile(
        agHistoryPath,
        JSON.stringify({ conversationId: 'conv-cache', workspace: workspaceDir }) + '\n',
      );

      const first = await findActiveAssistants(workspaceDir);
      expect(first).toContain('antigravity');

      // Second check: cache hit
      const second = await findActiveAssistants(workspaceDir);
      expect(second).toContain('antigravity');

      // Add a Claude session: should immediately detect both
      const claudeFolder = getClaudeProjectFolderName(workspaceDir);
      const claudeProjDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', claudeFolder);
      await fs.mkdir(claudeProjDir, { recursive: true });
      await fs.writeFile(path.join(claudeProjDir, 'session-new.jsonl'), '{"type":"user"}');

      const third = await findActiveAssistants(workspaceDir);
      expect(third).toHaveLength(2);
      expect(third).toContain('antigravity');
      expect(third).toContain('claude');
    });

    const codexRollout = (cwd: string) => [
      JSON.stringify({ type: 'session_meta', payload: { id: '0199a213-81c0-7800-8aa1-bbab2a035a53', cwd } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: 'hello' } }),
    ].join('\n') + '\n';

    it('detects a Codex session started in a new date folder after the cache is warm', async () => {
      const codexSessionsDir = path.join(process.env.CODEX_HOME!, 'sessions');
      const earlierDay = path.join(codexSessionsDir, '2026', '09', '01');
      await fs.mkdir(earlierDay, { recursive: true });
      await fs.writeFile(path.join(earlierDay, 'rollout-2026-09-01T10-00-00-a.jsonl'), codexRollout('/some/unrelated/project'));
      // Whole seconds, so restoring the time below reproduces the exact mtime.
      const rootTime = new Date('2026-09-01T00:00:00Z');
      await fs.utimes(codexSessionsDir, rootTime, rootTime);

      expect(await findActiveAssistants(workspaceDir)).not.toContain('codex');

      // Codex only touches the day folder; the sessions root keeps its mtime.
      const newDay = path.join(codexSessionsDir, '2026', '09', '02');
      await fs.mkdir(newDay, { recursive: true });
      await fs.writeFile(path.join(newDay, 'rollout-2026-09-02T10-00-00-b.jsonl'), codexRollout(workspaceDir));
      await fs.utimes(codexSessionsDir, rootTime, rootTime);

      expect(await findActiveAssistants(workspaceDir)).toContain('codex');
    });

    it('reads a session header that is longer than the first read', async () => {
      // Real session_meta lines carry base instructions (~20 KB); make this one exceed 32 KB.
      await fs.writeFile(
        path.join(process.env.CODEX_HOME!, 'sessions', 'rollout-2026-09-06T10-00-00-long.jsonl'),
        JSON.stringify({ type: 'session_meta', payload: { id: '0199a213-81c0-7800-8aa1-bbab2a035a53', cwd: workspaceDir, instructions: 'x'.repeat(40_000) } }) + '\n',
      );

      expect(await findActiveAssistants(workspaceDir)).toContain('codex');
    });

    it('rechecks a Codex rollout whose session header was not written yet', async () => {
      const rollout = path.join(process.env.CODEX_HOME!, 'sessions', 'rollout-2026-09-03T10-00-00-c.jsonl');
      await fs.writeFile(rollout, '');

      expect(await findActiveAssistants(workspaceDir)).not.toContain('codex');

      await fs.appendFile(rollout, codexRollout(workspaceDir));

      expect(await findActiveAssistants(workspaceDir)).toContain('codex');
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'serves unchanged Codex rollouts from the cache without rereading them',
      async () => {
        const rollout = path.join(process.env.CODEX_HOME!, 'sessions', 'rollout-2026-09-04T10-00-00-d.jsonl');
        await fs.writeFile(rollout, codexRollout(workspaceDir));
        expect(await findActiveAssistants(workspaceDir)).toContain('codex');

        // An unreadable file can only still be detected through the cache.
        await fs.chmod(rollout, 0o000);
        try {
          expect(await findActiveAssistants(workspaceDir)).toContain('codex');
        } finally {
          await fs.chmod(rollout, 0o644);
        }
      },
    );

    it('forgets a Codex rollout once it is deleted', async () => {
      const rollout = path.join(process.env.CODEX_HOME!, 'sessions', 'rollout-2026-09-05T10-00-00-e.jsonl');
      await fs.writeFile(rollout, codexRollout(workspaceDir));
      expect(await findActiveAssistants(workspaceDir)).toContain('codex');

      await fs.rm(rollout);

      expect(await findActiveAssistants(workspaceDir)).not.toContain('codex');
    });
  });

  describe('findSessions transcript cache', () => {
    const claudeRecord = (sessionId: string, cwd: string, text: string, i: number) => JSON.stringify({
      type: i % 2 === 0 ? 'user' : 'assistant', sessionId, cwd, isSidechain: false,
      timestamp: new Date(Date.UTC(2026, 8, 1, 10, 0, i)).toISOString(),
      message: { role: i % 2 === 0 ? 'user' : 'assistant', content: text },
    }) + '\n';

    async function writeClaudeSession(sessionId: string, turns: number) {
      const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', getClaudeProjectFolderName(workspaceDir));
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, `${sessionId}.jsonl`);
      await fs.writeFile(file, Array.from({ length: turns }, (_, i) => claudeRecord(sessionId, workspaceDir, `turn ${i}`, i)).join(''));
      return file;
    }

    it('serves an unchanged transcript from the cache without reading it again', async () => {
      const sessionId = '11111111-1111-4111-8111-111111111111';
      const file = await writeClaudeSession(sessionId, 4);
      // Whole seconds, so restoring the time below reproduces the exact mtime.
      const pinned = new Date('2026-09-01T00:00:00Z');
      await fs.utimes(file, pinned, pinned);
      const first = await findSessions(workspaceDir, [], 'claude');
      expect(first[0]?.title).toBe('turn 0');

      // Same size and mtime, different bytes: only a cache hit still reports the old title.
      const content = await fs.readFile(file, 'utf8');
      await fs.writeFile(file, content.replace('turn 0', 'TURN 0'));
      await fs.utimes(file, pinned, pinned);

      expect(await findSessions(workspaceDir, [], 'claude')).toEqual(first);
    });

    it('re-parses a transcript as soon as it grows', async () => {
      const sessionId = '22222222-2222-4222-8222-222222222222';
      const file = await writeClaudeSession(sessionId, 2);
      expect((await findSessions(workspaceDir, [], 'claude'))[0]?.messageCount).toBe(2);

      await fs.appendFile(file, claudeRecord(sessionId, workspaceDir, 'another turn', 2));

      expect((await findSessions(workspaceDir, [], 'claude'))[0]?.messageCount).toBe(3);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'does not open a rollout again once its cwd is known to belong elsewhere',
      async () => {
        const sessionsDir = path.join(process.env.CODEX_HOME!, 'sessions');
        const other = path.join(sessionsDir, 'rollout-2026-09-01T10-00-00-other.jsonl');
        await fs.writeFile(other, JSON.stringify({ type: 'session_meta', payload: { id: '0199a213-81c0-7800-8aa1-bbab2a035a51', cwd: '/some/unrelated/project' } }) + '\n');
        expect(await findSessions(workspaceDir, [], 'codex')).toEqual([]);

        await fs.chmod(other, 0o000);
        try {
          await expect(findSessions(workspaceDir, [], 'codex')).resolves.toEqual([]);
        } finally {
          await fs.chmod(other, 0o644);
        }
      },
    );

    it('still matches an older rollout without a recorded cwd by its content', async () => {
      const sessionsDir = path.join(process.env.CODEX_HOME!, 'sessions');
      await fs.writeFile(path.join(sessionsDir, 'rollout-2026-01-01T10-00-00-legacy.jsonl'), [
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: `work in ${workspaceDir}` } }),
        JSON.stringify({ type: 'session_meta', payload: { id: '0199a213-81c0-7800-8aa1-bbab2a035a52' } }),
      ].join('\n') + '\n');

      const sessions = await findSessions(workspaceDir, [], 'codex');
      expect(sessions.map((s) => s.id)).toEqual(['0199a213-81c0-7800-8aa1-bbab2a035a52']);
      expect(await findSessions(workspaceDir, [], 'codex')).toEqual(sessions);
    });
  });

  describe('Copilot SQLite session store queries', () => {
    it('returns null when copilot db path does not exist', async () => {
      const db = await openCopilotDb('/non/existent/path/session-store.db');
      expect(db).toBeNull();
    });

    it('queries strongly typed session and turn rows from a Copilot SQLite store', async () => {
      const { DatabaseSync } = await import('node:sqlite');
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-test-'));
      const dbPath = path.join(tempDir, 'session-store.db');

      try {
        const sqlite = new DatabaseSync(dbPath);
        sqlite.exec(`
          CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            cwd TEXT,
            summary TEXT,
            created_at TEXT,
            updated_at TEXT
          );
          CREATE TABLE turns (
            session_id TEXT,
            turn_index INTEGER,
            user_message TEXT,
            assistant_response TEXT,
            timestamp TEXT
          );
        `);

        sqlite.prepare(`
          INSERT INTO sessions (id, cwd, summary, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `).run('copilot-sess-1', '/repo/path', 'Copilot test session', '2026-10-24T12:00:00Z', '2026-10-24T12:05:00Z');

        sqlite.prepare(`
          INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp)
          VALUES (?, ?, ?, ?, ?)
        `).run('copilot-sess-1', 0, 'how do I test this?', 'Use vitest', '2026-10-24T12:01:00Z');

        sqlite.close();

        const copilotDb = await openCopilotDb(dbPath);
        expect(copilotDb).not.toBeNull();
        if (!copilotDb) return;

        try {
          const sessions = copilotDb.prepare<CopilotSessionRow>(
            'SELECT id, cwd, summary, created_at, updated_at FROM sessions'
          ).all();
          expect(sessions).toHaveLength(1);
          expect(sessions[0].id).toBe('copilot-sess-1');
          expect(sessions[0].cwd).toBe('/repo/path');
          expect(sessions[0].summary).toBe('Copilot test session');

          const counted = copilotDb.prepare<CopilotTurnCountRow>(
            `SELECT
               SUM(CASE WHEN TRIM(COALESCE(user_message, '')) != '' THEN 1 ELSE 0 END)
               + SUM(CASE WHEN TRIM(COALESCE(assistant_response, '')) != '' THEN 1 ELSE 0 END) AS n
             FROM turns WHERE session_id = ?`
          ).get('copilot-sess-1');
          expect(counted?.n).toBe(2);

          const turns = copilotDb.prepare<CopilotTranscriptTurnRow>(
            'SELECT user_message, assistant_response, timestamp FROM turns WHERE session_id = ? ORDER BY turn_index'
          ).all('copilot-sess-1');
          expect(turns).toHaveLength(1);
          expect(turns[0].user_message).toBe('how do I test this?');
          expect(turns[0].assistant_response).toBe('Use vitest');
        } finally {
          copilotDb.close();
        }
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    it('discovers Copilot sessions, active assistants, and loads transcripts via COPILOT_DB_PATH', async () => {
      const { DatabaseSync } = await import('node:sqlite');
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-discovery-'));
      const dbPath = path.join(tempDir, 'session-store.db');
      const workspaceDir = path.join(tempDir, 'repo');
      await fs.mkdir(workspaceDir, { recursive: true });

      try {
        const sqlite = new DatabaseSync(dbPath);
        sqlite.exec(`
          CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            cwd TEXT,
            summary TEXT,
            created_at TEXT,
            updated_at TEXT
          );
          CREATE TABLE turns (
            session_id TEXT,
            turn_index INTEGER,
            user_message TEXT,
            assistant_response TEXT,
            timestamp TEXT
          );
        `);

        sqlite.prepare(`
          INSERT INTO sessions (id, cwd, summary, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `).run('c0011002-1234-4000-8000-123456789abc', workspaceDir, 'Copilot Feature Discussion', '2026-10-24T10:00:00Z', '2026-10-24T10:30:00Z');

        sqlite.prepare(`
          INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp)
          VALUES (?, ?, ?, ?, ?)
        `).run('c0011002-1234-4000-8000-123456789abc', 0, 'Implement typed store', 'Done with strong typing', '2026-10-24T10:01:00Z');

        sqlite.close();

        vi.stubEnv('COPILOT_DB_PATH', dbPath);
        clearSessionFinderCache();

        // 1. findSessions
        const sessions = await findSessions(workspaceDir, [], 'copilot');
        expect(sessions).toHaveLength(1);
        expect(sessions[0].id).toBe('c0011002-1234-4000-8000-123456789abc');
        expect(sessions[0].assistant).toBe('copilot');
        expect(sessions[0].title).toBe('Copilot Feature Discussion');
        expect(sessions[0].messageCount).toBe(2);

        // 2. findActiveAssistants
        const assistants = await findActiveAssistants(workspaceDir);
        expect(assistants).toContain('copilot');

        // 3. getSessionTranscript
        const transcript = await getSessionTranscript('copilot', 'c0011002-1234-4000-8000-123456789abc');
        expect(transcript).toHaveLength(2);
        expect(transcript[0].role).toBe('user');
        expect(transcript[0].content).toBe('Implement typed store');
        expect(transcript[1].role).toBe('assistant');
        expect(transcript[1].content).toBe('Done with strong typing');
      } finally {
        vi.unstubAllEnvs();
        clearSessionFinderCache();
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe('extractRecordUsage cost formats', () => {
    it('extracts total_cost_usd from snake_case record or rawUsage', () => {
      // Record-level total_cost_usd without usage object
      const r1 = extractRecordUsage({ type: 'result', total_cost_usd: 0.042 });
      expect(r1.usage?.costUsdEstimate).toBe(0.042);

      // rawUsage total_cost_usd
      const r2 = extractRecordUsage({ usage: { input_tokens: 100, output_tokens: 50, total_cost_usd: 0.015 } });
      expect(r2.usage?.inputTokens).toBe(100);
      expect(r2.usage?.outputTokens).toBe(50);
      expect(r2.usage?.costUsdEstimate).toBe(0.015);
    });

    it('extracts top-level Antigravity token fields from PLANNER_RESPONSE and CHECKPOINT records', () => {
      const planner = extractRecordUsage({
        type: 'PLANNER_RESPONSE',
        input_tokens: 19605,
        output_tokens: 939,
        cache_read_tokens: 1200,
        thinking_tokens: 450,
      });
      expect(planner.usage).toEqual({
        inputTokens: 19605,
        outputTokens: 939,
        cachedInputTokens: 1200,
        cacheReadInputTokens: 1200,
        reasoningOutputTokens: 450,
        totalTokens: 20544,
      });

      const checkpoint = extractRecordUsage({
        type: 'CHECKPOINT',
        input_tokens: 451502,
        output_tokens: 6822,
        cache_read_tokens: 0,
      });
      expect(checkpoint.usage).toEqual({
        inputTokens: 451502,
        outputTokens: 6822,
        cachedInputTokens: 0,
        cacheReadInputTokens: 0,
        totalTokens: 458324,
      });

      expect(extractRecordUsage({
        type: 'PLANNER_RESPONSE',
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
      }).usage).toBeUndefined();
    });

    it('keeps nested usage precedence over top-level token fields', () => {
      const nested = extractRecordUsage({
        input_tokens: 999,
        usage: { input_tokens: 10, output_tokens: 20 },
      });
      expect(nested.usage).toEqual({ inputTokens: 10, outputTokens: 20, totalTokens: 30 });
    });

    it('accumulates top-level token fields across Antigravity transcripts in findSessions', async () => {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-usage-'));
      const workspaceDir = path.join(tempDir, 'workspace');
      const convId = '0199a213-81c0-7800-8aa1-bbab2a035c01';
      const brainLogDir = path.join(tempDir, 'brain', convId, '.system_generated', 'logs');
      await fs.mkdir(workspaceDir, { recursive: true });
      await fs.mkdir(brainLogDir, { recursive: true });
      await fs.writeFile(
        path.join(tempDir, 'history.jsonl'),
        JSON.stringify({ conversationId: convId, workspace: workspaceDir, display: 'Check usage', timestamp: '2026-12-26T10:00:00.000Z' }) + '\n',
      );
      await fs.writeFile(
        path.join(brainLogDir, 'transcript.jsonl'),
        [
          JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>Check usage</USER_REQUEST>', timestamp: '2026-12-26T10:00:00.000Z' }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Checking', input_tokens: 1000, output_tokens: 200, cache_read_tokens: 300, timestamp: '2026-12-26T10:00:05.000Z' }),
          JSON.stringify({ type: 'CHECKPOINT', input_tokens: 5000, output_tokens: 400, cache_read_tokens: 0, timestamp: '2026-12-26T10:00:10.000Z' }),
        ].join('\n'),
      );
      try {
        vi.stubEnv('ANTIGRAVITY_CLI_HOME', tempDir);
        clearSessionFinderCache();
        const sessions = await findSessions(workspaceDir, [], 'antigravity');
        expect(sessions).toHaveLength(1);
        expect(sessions[0]?.usage).toEqual({
          inputTokens: 6000,
          outputTokens: 600,
          cachedInputTokens: 300,
          cacheReadInputTokens: 300,
          totalTokens: 6600,
        });
      } finally {
        vi.unstubAllEnvs();
        clearSessionFinderCache();
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe('getSessionTranscript robustness on corrupted transcripts', () => {
    it('handles invalid timestamp strings in Codex transcript without crashing with RangeError', async () => {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-corrupted-ts-'));
      const codexSessionsDir = path.join(tempDir, 'sessions');
      await fs.mkdir(codexSessionsDir, { recursive: true });

      const sessionId = '018f1234-abcd-7000-8000-000000000001';
      const rolloutFile = path.join(codexSessionsDir, `session-${sessionId}.jsonl`);
      const lines = [
        JSON.stringify({ type: 'session_meta', payload: { id: sessionId, cwd: tempDir } }),
        // Unparseable timestamp that would throw RangeError in new Date(ts).toISOString()
        JSON.stringify({ type: 'response_item', timestamp: 'not-a-valid-date-string', payload: { type: 'message', role: 'user', content: 'hello' } }),
        // Numeric NaN or out of range timestamp
        JSON.stringify({ type: 'response_item', timestamp: NaN, payload: { type: 'message', role: 'assistant', content: 'hi' } }),
      ];
      await fs.writeFile(rolloutFile, lines.join('\n'), 'utf-8');

      try {
        vi.stubEnv('CODEX_HOME', tempDir);
        clearSessionFinderCache();

        const transcript = await getSessionTranscript('codex', sessionId);
        expect(transcript).toHaveLength(2);
        expect(transcript[0].role).toBe('user');
        expect(transcript[0].content).toBe('hello');
        expect(transcript[0].timestamp).toBeUndefined();
        expect(transcript[1].role).toBe('assistant');
        expect(transcript[1].content).toBe('hi');
        expect(transcript[1].timestamp).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
        clearSessionFinderCache();
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });
});
