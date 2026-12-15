import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  buildHarnessCliCommand,
  buildHarnessContinueCommand,
  launchWorkspaceTerminal,
  formatTerminalTitle,
  escapePsSingleQuote,
  escapePosixSingleQuote,
  detachChild,
} from './terminal-launch.js';
import { execa, execaSync } from 'execa';
import { TERMINAL_TITLE_PREFIX } from '../core/constants.js';
import { findExecutable, resolveInstalledAgent } from '../agent/cliAvailability.js';

vi.mock('execa');
vi.mock('../agent/cliAvailability.js', { spy: true });

describe('terminal-launch utility', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('CLAUDE_CODE_EXECUTABLE', undefined);
    vi.stubEnv('CODEX_PATH', undefined);
    vi.mocked(findExecutable).mockReturnValue(null);
    vi.mocked(resolveInstalledAgent).mockImplementation((agent) => {
      const executable = `/Tools & Agents/${agent}`;
      return { executable, launch: { command: executable, args: [], shell: false }, path: '', status: { usable: true } };
    });
  });

  afterEach(() => vi.unstubAllEnvs());

  describe('escaping helpers', () => {
    it('escapes single quotes for PowerShell', () => {
      expect(escapePsSingleQuote("C:\\Bob's Workspace\\repo")).toBe("C:\\Bob''s Workspace\\repo");
      expect(escapePsSingleQuote('C:\\‘Bob’s Workspace’\\repo')).toBe('C:\\‘‘Bob’’s Workspace’’\\repo');
    });

    it('escapes single quotes for POSIX shell', () => {
      expect(escapePosixSingleQuote("/home/bob's-workspace/repo")).toBe("/home/bob'\\''s-workspace/repo");
    });
  });

  describe('formatTerminalTitle', () => {
    it('formats a clean title with workspace, assistant, and short session ID', () => {
      const title = formatTerminalTitle('/home/user/workspaces/my-feature', {
        assistant: 'antigravity',
        sessionId: '3a14e9f7-628b-4d51-87b4-1065a7df4921',
      });
      expect(title).toBe(`${TERMINAL_TITLE_PREFIX} my-feature [antigravity] (3a14e9f7)`);
    });

    it('respects and sanitizes custom title when provided', () => {
      const title = formatTerminalTitle('/home/user/workspaces/my-feature', {
        title: 'Custom Title $; rm -rf /',
      });
      expect(title).toBe('Custom Title  rm -rf');
    });

    it('handles root workspace path gracefully', () => {
      const title = formatTerminalTitle('/', { assistant: 'claude' });
      expect(title).toBe(`${TERMINAL_TITLE_PREFIX} Workspace [claude]`);
    });
  });

  describe('buildHarnessCliCommand', () => {
    it('builds start commands for known assistants', () => {
      expect(buildHarnessCliCommand('antigravity')).toBe('agy');
      expect(buildHarnessCliCommand('claude', undefined, 'linux')).toBe("'/Tools & Agents/claude'");
      expect(buildHarnessCliCommand('codex', undefined, 'linux')).toBe("'/Tools & Agents/codex'");
      expect(buildHarnessCliCommand('copilot')).toBe('copilot');
      expect(buildHarnessCliCommand('cursor')).toBe('cursor-agent');
      expect(buildHarnessCliCommand('pi')).toBe('pi');
    });

    it('continues the most recent Pi session through its CLI', () => {
      expect(buildHarnessContinueCommand('pi')).toBe('pi --continue');
    });

    it('builds resume commands when a valid UUID or safe session ID is provided', () => {
      const uuid = '3a14e9f7-628b-4d51-87b4-1065a7df4921';
      expect(buildHarnessCliCommand('antigravity', uuid)).toBe(`agy --conversation ${uuid}`);
      expect(buildHarnessCliCommand('claude', uuid, 'linux')).toBe(`'/Tools & Agents/claude' '--resume' '${uuid}'`);
      expect(buildHarnessCliCommand('codex', uuid, 'linux')).toBe(`'/Tools & Agents/codex' 'resume' '${uuid}'`);
      expect(buildHarnessCliCommand('copilot', uuid)).toBe(`copilot --resume ${uuid}`);
      expect(buildHarnessCliCommand('cursor', uuid)).toBe(`cursor-agent --resume ${uuid}`);
      expect(buildHarnessCliCommand('pi', uuid)).toBe(`pi --session ${uuid}`);

      // Safe alphanumeric Copilot / ACP session IDs
      const copilotId = 'ses_copilot-123456_abc';
      expect(buildHarnessCliCommand('copilot', copilotId)).toBe(`copilot --resume ${copilotId}`);
    });

    it('throws on invalid session format with shell metacharacters', () => {
      expect(() => buildHarnessCliCommand('claude', 'invalid; rm -rf /')).toThrow('Invalid session format');
      expect(() => buildHarnessCliCommand('copilot', 'bad session && echo hi')).toThrow('Invalid session format');
    });

    it('throws on unsupported assistant', () => {
      expect(() => buildHarnessCliCommand('unsupported-ai')).toThrow('Unsupported assistant');
    });

    describe.each(['linux', 'win32'] as const)('interactive commands on %s', (platform) => {
      const sessionId = 'session-123';

      it.each([
        { agent: 'claude', resume: '--resume' },
        { agent: 'codex', resume: 'resume' },
      ])('uses the bare $agent command when the install is on PATH', ({ agent, resume }) => {
        const entrypoint = platform === 'win32' ? `C:\\Tools\\${agent}.cmd` : `/tools/${agent}`;
        vi.mocked(findExecutable).mockReturnValue(entrypoint);

        expect(buildHarnessCliCommand(agent, undefined, platform)).toBe(agent);
        expect(buildHarnessCliCommand(agent, sessionId, platform)).toBe(`${agent} ${resume} ${sessionId}`);
        expect(buildHarnessContinueCommand(agent, platform)).toBe(`${agent} ${resume}`);
        expect(resolveInstalledAgent).not.toHaveBeenCalled();
      });

      it.each([
        { agent: 'claude', resume: '--resume' },
        { agent: 'codex', resume: 'resume' },
      ])('uses the bare $agent command when the install is missing', ({ agent, resume }) => {
        vi.mocked(resolveInstalledAgent).mockReturnValue({
          executable: null, launch: null, path: '',
          status: { usable: false, setupIssue: 'missing-cli', message: `Install ${agent}` },
        });

        expect(buildHarnessCliCommand(agent, undefined, platform)).toBe(agent);
        expect(buildHarnessCliCommand(agent, sessionId, platform)).toBe(`${agent} ${resume} ${sessionId}`);
        expect(buildHarnessContinueCommand(agent, platform)).toBe(`${agent} ${resume}`);
      });

      it.each([
        { agent: 'claude', override: 'CLAUDE_CODE_EXECUTABLE', resume: '--resume' },
        { agent: 'codex', override: 'CODEX_PATH', resume: 'resume' },
      ])('quotes the absolute $agent override even when it is on PATH', ({ agent, override, resume }) => {
        const executable = platform === 'win32' ? `C:\\Bob's Tools\\${agent}.exe` : `/Bob's Tools/${agent}`;
        const quotedCommand = platform === 'win32' ? `& 'C:\\Bob''s Tools\\${agent}.exe'` : `'/Bob'\\''s Tools/${agent}'`;
        vi.stubEnv(override, executable);
        vi.mocked(findExecutable).mockReturnValue(executable);
        vi.mocked(resolveInstalledAgent).mockReturnValue({
          executable, launch: { command: executable, args: [], shell: false }, path: '', status: { usable: true },
        });

        expect(buildHarnessCliCommand(agent, undefined, platform)).toBe(quotedCommand);
        expect(buildHarnessCliCommand(agent, sessionId, platform)).toBe(`${quotedCommand} '${resume}' '${sessionId}'`);
        expect(buildHarnessContinueCommand(agent, platform)).toBe(`${quotedCommand} '${resume}'`);
      });
    });
  });

  describe('launchWorkspaceTerminal', () => {
    it('throws on relative workspace path', async () => {
      await expect(launchWorkspaceTerminal('relative/path')).rejects.toThrow('must be an absolute directory');
    });

    it('launches in Windows Terminal (wt.exe) as a tab when available on Windows', async () => {
      const mockUnref = vi.fn();
      vi.mocked(execaSync).mockImplementation((_cmd: any, args?: any) => {
        if (Array.isArray(args) && args[0] === 'wt.exe') return { exitCode: 0 } as any;
        if (Array.isArray(args) && args[0] === 'pwsh.exe') return { exitCode: 0 } as any;
        return { exitCode: 1 } as any;
      });
      vi.mocked(execa).mockResolvedValue({ exitCode: 0, unref: mockUnref } as any);

      const res = await launchWorkspaceTerminal("C:\\workspaces\\bob's-app", {
        assistant: 'antigravity',
        sessionId: '3a14e9f7-628b-4d51-87b4-1065a7df4921',
      }, 'win32');

      expect(res.success).toBe(true);
      expect(res.command).toBe('agy --conversation 3a14e9f7-628b-4d51-87b4-1065a7df4921');
      expect(execa).toHaveBeenCalledWith(
        'wt.exe',
        [
          '-w', '0',
          'nt',
          '-d', "C:\\workspaces\\bob's-app",
          '--title', `${TERMINAL_TITLE_PREFIX} bobs-app [antigravity] (3a14e9f7)`,
          'pwsh.exe', '-ExecutionPolicy', 'Bypass', '-NoExit', '-EncodedCommand', expect.any(String),
        ],
        expect.objectContaining({ detached: true, stdio: 'ignore', windowsHide: false }),
      );
      expect(mockUnref).toHaveBeenCalled();
    });

    it('falls back to PowerShell Start-Process when wt.exe fails or is absent on Windows', async () => {
      vi.mocked(execaSync).mockImplementation((_cmd: any, args?: any) => {
        if (Array.isArray(args) && args[0] === 'wt.exe') return { exitCode: 0 } as any;
        if (Array.isArray(args) && args[0] === 'pwsh.exe') return { exitCode: 0 } as any;
        return { exitCode: 1 } as any;
      });
      // wt.exe returns exit code 1 (e.g. window 0 not found)
      vi.mocked(execa).mockImplementation((cmd: any) => {
        if (cmd === 'wt.exe') {
          return Promise.resolve({ exitCode: 1 } as any);
        }
        return Promise.resolve({ exitCode: 0 } as any);
      });

      const res = await launchWorkspaceTerminal("C:\\workspaces\\bob's-app", {
        assistant: 'antigravity',
        sessionId: '3a14e9f7-628b-4d51-87b4-1065a7df4921',
      }, 'win32');

      expect(res.success).toBe(true);
      expect(res.command).toBe('agy --conversation 3a14e9f7-628b-4d51-87b4-1065a7df4921');
      expect(execa).toHaveBeenCalledWith(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', expect.stringContaining('Start-Process')],
        { reject: false, stdio: 'ignore', windowsHide: false },
      );
    });

    it('falls back to cmd.exe start with the resolved harness inside the encoded script', async () => {
      const mockUnref = vi.fn();
      const executable = "C:\\Bob’s & Tools %LOCALAPPDATA%\\codex.exe";
      vi.stubEnv('CODEX_PATH', executable);
      vi.mocked(resolveInstalledAgent).mockReturnValue({
        executable, launch: { command: executable, args: [], shell: false }, path: '', status: { usable: true },
      });
      vi.mocked(execaSync).mockImplementation((_cmd: any, args?: any) => {
        if (Array.isArray(args) && args[0] === 'wt.exe') return { exitCode: 1 } as any;
        if (Array.isArray(args) && args[0] === 'pwsh.exe') return { exitCode: 0 } as any;
        return { exitCode: 1 } as any;
      });
      vi.mocked(execa).mockImplementation((cmd: any) => {
        if (cmd === 'powershell.exe') {
          return Promise.resolve({ exitCode: 1 } as any);
        }
        return { unref: mockUnref, catch: vi.fn() } as any;
      });

      const res = await launchWorkspaceTerminal("C:\\workspaces\\bob's-app", {
        assistant: 'codex',
        sessionId: '3a14e9f7-628b-4d51-87b4-1065a7df4921',
      }, 'win32');

      expect(res.success).toBe(true);
      expect(res.command).toBe("& 'C:\\Bob’’s & Tools %LOCALAPPDATA%\\codex.exe' 'resume' '3a14e9f7-628b-4d51-87b4-1065a7df4921'");
      expect(execa).toHaveBeenCalledWith(
        'cmd.exe',
        ['/d', '/c', 'start', '""', 'pwsh.exe', '-ExecutionPolicy', 'Bypass', '-NoExit', '-EncodedCommand', '%CONTEXTSPACE_TERMINAL_ENCODED_COMMAND%'],
        expect.objectContaining({
          detached: true, shell: false, windowsHide: false,
          env: { CONTEXTSPACE_TERMINAL_ENCODED_COMMAND: expect.stringMatching(/^[A-Za-z0-9+/]+={0,2}$/) },
        }),
      );
      const fallback = vi.mocked(execa).mock.calls.find(([command]) => command === 'cmd.exe');
      const payload = (fallback?.[2] as { env: Record<string, string> }).env.CONTEXTSPACE_TERMINAL_ENCODED_COMMAND;
      expect(Buffer.from(payload, 'base64').toString('utf16le')).toContain(res.command);
      expect(mockUnref).toHaveBeenCalled();
    });

    it('Astra 2 launches Terminal.app with the resolved Codex command and resume arguments', async () => {
      const mockUnref = vi.fn();
      vi.mocked(execa).mockReturnValue({ unref: mockUnref, catch: vi.fn() } as any);

      const res = await launchWorkspaceTerminal('/Users/user/workspace', {
        assistant: 'codex',
        sessionId: '3a14e9f7-628b-4d51-87b4-1065a7df4921',
      }, 'darwin');

      expect(res.success).toBe(true);
      expect(res.command).toBe("'/Tools & Agents/codex' 'resume' '3a14e9f7-628b-4d51-87b4-1065a7df4921'");
      expect(execa).toHaveBeenCalledWith(
        '/usr/bin/osascript',
        ['-e', expect.stringContaining("'/Tools & Agents/codex' 'resume' '3a14e9f7-628b-4d51-87b4-1065a7df4921'")],
        expect.objectContaining({ detached: true, stdio: 'ignore' }),
      );
      expect(vi.mocked(execa).mock.calls[0]?.[1]?.[1]).toContain('tell application "Terminal" to do script');
      expect(mockUnref).toHaveBeenCalled();
    });

    it('searches and launches terminal emulator on Linux (e.g. ptyxis or xfce4-terminal)', async () => {
      const mockUnref = vi.fn();
      vi.mocked(execaSync).mockImplementation((_cmd: any, args?: any) => {
        if (Array.isArray(args) && (args[0] === 'ptyxis' || args[0] === 'gnome-terminal' || args[0] === 'konsole')) return { exitCode: 1 } as any;
        if (Array.isArray(args) && args[0] === 'xfce4-terminal') return { exitCode: 0 } as any;
        return { exitCode: 1 } as any;
      });
      vi.mocked(execa).mockReturnValue({ unref: mockUnref, catch: vi.fn() } as any);

      const res = await launchWorkspaceTerminal('/home/user/workspace', {
        assistant: 'claude',
      }, 'linux');

      expect(res.success).toBe(true);
      expect(res.command).toBe("'/Tools & Agents/claude'");
      expect(execa).toHaveBeenCalledWith(
        'xfce4-terminal',
        ['--tab', '--working-directory', '/home/user/workspace', '--title', `${TERMINAL_TITLE_PREFIX} workspace [claude]`, '-e', expect.stringMatching(/\/Tools & Agents\/claude.*; exec bash/)],
        expect.objectContaining({ detached: true, stdio: 'ignore' }),
      );
      expect(mockUnref).toHaveBeenCalled();
    });

    it('launches ptyxis as a tab on Linux when available', async () => {
      const mockUnref = vi.fn();
      vi.mocked(execaSync).mockImplementation((_cmd: any, args?: any) => {
        if (Array.isArray(args) && args[0] === 'ptyxis') return { exitCode: 0 } as any;
        return { exitCode: 1 } as any;
      });
      vi.mocked(execa).mockReturnValue({ unref: mockUnref, catch: vi.fn() } as any);

      const res = await launchWorkspaceTerminal('/home/user/workspace', {
        assistant: 'antigravity',
        sessionId: '3a14e9f7-628b-4d51-87b4-1065a7df4921',
      }, 'linux');

      expect(res.success).toBe(true);
      expect(res.command).toBe('agy --conversation 3a14e9f7-628b-4d51-87b4-1065a7df4921');
      expect(execa).toHaveBeenCalledWith(
        'ptyxis',
        [
          '--tab',
          '--working-directory', '/home/user/workspace',
          '-T', `${TERMINAL_TITLE_PREFIX} workspace [antigravity] (3a14e9f7)`,
          '--', 'bash', '-c',
          expect.stringContaining('agy --conversation 3a14e9f7-628b-4d51-87b4-1065a7df4921; exec bash'),
        ],
        expect.objectContaining({ detached: true, stdio: 'ignore' }),
      );
      expect(mockUnref).toHaveBeenCalled();
    });
  });

  describe('detachChild', () => {
    it('calls unref when available directly on child', () => {
      const unref = vi.fn();
      detachChild({ unref });
      expect(unref).toHaveBeenCalledTimes(1);
    });

    it('calls nodeChildProcess.unref when available (Execa 9 shape)', () => {
      const nodeUnref = vi.fn();
      detachChild({ nodeChildProcess: { unref: nodeUnref } });
      expect(nodeUnref).toHaveBeenCalledTimes(1);
    });

    it('calls catch to suppress unhandled promise rejection', () => {
      const catchFn = vi.fn();
      detachChild({ catch: catchFn });
      expect(catchFn).toHaveBeenCalledTimes(1);
    });

    it('tolerates null, undefined, and objects without detachment methods', () => {
      expect(() => detachChild(null)).not.toThrow();
      expect(() => detachChild(undefined)).not.toThrow();
      expect(() => detachChild({})).not.toThrow();
    });
  });
});
