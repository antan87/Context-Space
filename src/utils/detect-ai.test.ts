import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { detectAIAssistants } from './detect-ai.js';
import { HARNESSES, HARNESS_IDS } from '../harnesses/registry.js';

vi.mock('execa');

describe('detectAIAssistants', () => {
  let bin: string;
  let claude: string;
  let codex: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    bin = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-detect-ai-'));
    const ext = process.platform === 'win32' ? '.exe' : '';
    claude = path.join(bin, `claude${ext}`);
    codex = path.join(bin, `codex${ext}`);
    await Promise.all([claude, codex].map((file) => fs.writeFile(file, '', { mode: 0o755 })));
    vi.stubEnv('CLAUDE_CODE_EXECUTABLE', claude);
    vi.stubEnv('CODEX_PATH', codex);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(bin, { recursive: true, force: true });
  });

  it('should detect claude and antigravity when commands exit with 0', async () => {
    vi.mocked(execa).mockImplementation((command: any, args?: any, options?: any): any => {
      if (command === claude || command === 'agy') {
        return Promise.resolve({ exitCode: 0 } as any);
      }
      return Promise.resolve({ exitCode: 1 } as any);
    });

    const result = await detectAIAssistants();

    expect(result).toEqual([
      { name: 'claude', displayName: 'Claude Code', detected: true, command: claude, launch: { args: [], path: expect.any(String) } },
      { name: 'antigravity', displayName: 'Antigravity', detected: true, command: 'agy' },
      { name: 'codex', displayName: 'OpenAI Codex', detected: false },
      { name: 'copilot', displayName: 'GitHub Copilot', detected: false },
      { name: 'cursor', displayName: 'Cursor', detected: false },
      { name: 'pi', displayName: 'Pi', detected: false },
    ]);
  });

  it('should handle failures gracefully and set detected to false', async () => {
    vi.mocked(execa).mockRejectedValue(new Error('Spawn error'));

    const result = await detectAIAssistants();

    expect(result).toEqual([
      { name: 'claude', displayName: 'Claude Code', detected: false },
      { name: 'antigravity', displayName: 'Antigravity', detected: false },
      { name: 'codex', displayName: 'OpenAI Codex', detected: false },
      { name: 'copilot', displayName: 'GitHub Copilot', detected: false },
      { name: 'cursor', displayName: 'Cursor', detected: false },
      { name: 'pi', displayName: 'Pi', detected: false },
    ]);
  });

  it('reports one result per registry harness, in registry order, named by its setup name', async () => {
    vi.mocked(execa).mockResolvedValue({ exitCode: 1 } as any);

    const result = await detectAIAssistants();

    expect(result.map((r) => r.name)).toEqual([...HARNESS_IDS]);
    expect(result.map((r) => r.displayName)).toEqual(HARNESS_IDS.map((id) => HARNESSES[id].setupName));
  });

  it('probes each harness binary, and the separate detection binary Cursor declares', async () => {
    vi.mocked(execa).mockResolvedValue({ exitCode: 1 } as any);

    await detectAIAssistants();

    const probed = vi.mocked(execa).mock.calls.map(([command]) => command).sort();
    expect(probed).toEqual([claude, codex, 'agy', 'copilot', 'cursor', 'cursor-agent', 'pi'].sort());
  });

  it('gives copilot a launch command only when the copilot CLI is present', async () => {
    vi.mocked(execa).mockImplementation((command: any): any => {
      if (command === 'copilot') return Promise.resolve({ exitCode: 0 } as any);
      return Promise.resolve({ exitCode: 1 } as any);
    });

    const result = await detectAIAssistants();

    const copilot = result.find((r) => r.name === 'copilot');
    expect(copilot).toEqual({ name: 'copilot', displayName: 'GitHub Copilot', detected: true, command: 'copilot' });
  });

  it('launches Cursor via cursor-agent, not the GUI cursor binary', async () => {
    vi.mocked(execa).mockImplementation((command: any): any => {
      // Only the GUI binary exists; the terminal agent CLI does not.
      if (command === 'cursor') return Promise.resolve({ exitCode: 0 } as any);
      return Promise.resolve({ exitCode: 1 } as any);
    });

    const result = await detectAIAssistants();

    const cursor = result.find((r) => r.name === 'cursor');
    // Detected (offered as an option) but not launchable as a terminal session.
    expect(cursor).toEqual({ name: 'cursor', displayName: 'Cursor', detected: true });
  });

  it('sets cursor command to cursor-agent when that CLI is present', async () => {
    vi.mocked(execa).mockImplementation((command: any): any => {
      if (command === 'cursor' || command === 'cursor-agent') {
        return Promise.resolve({ exitCode: 0 } as any);
      }
      return Promise.resolve({ exitCode: 1 } as any);
    });

    const result = await detectAIAssistants();

    const cursor = result.find((r) => r.name === 'cursor');
    expect(cursor).toEqual({ name: 'cursor', displayName: 'Cursor', detected: true, command: 'cursor-agent' });
  });

  it('detects pi and provides its launch command', async () => {
    vi.mocked(execa).mockImplementation((command: any): any => {
      if (command === 'pi') return Promise.resolve({ exitCode: 0 } as any);
      return Promise.resolve({ exitCode: 1 } as any);
    });

    const result = await detectAIAssistants();

    const pi = result.find((r) => r.name === 'pi');
    expect(pi).toEqual({ name: 'pi', displayName: 'Pi', detected: true, command: 'pi' });
  });
});

it('Astra 2 offers a Codex executable override outside PATH in the Start Work picker', async () => {
  vi.stubEnv('PATH', '');
  vi.stubEnv('CODEX_PATH', process.execPath);
  vi.stubEnv('CLAUDE_CODE_EXECUTABLE', 'missing-claude-test-override');
  try {
    vi.mocked(execa).mockImplementation((command: string) =>
      Promise.resolve({ exitCode: command === process.execPath ? 0 : 1 }) as never);
    expect((await detectAIAssistants()).find(({ name }) => name === 'codex')).toMatchObject({
      detected: true, command: process.execPath,
    });
    expect(execa).toHaveBeenCalledWith(process.execPath, ['--version'], expect.objectContaining({ shell: false }));
  } finally {
    vi.unstubAllEnvs();
  }
});
