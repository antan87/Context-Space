import { runProcessProbe } from '../../utils/process-probe.js';
import type { CliStatus, InstalledAgent } from '../../harnesses/cliAvailability.js';
import { resolveInstalledAgent, withCleanPathEnv } from '../../harnesses/cliAvailability.js';
import type { Found, Launch, LookupContext, ProbeResult } from './types.js';

const PROBE_ENV_KEYS = [
  'PATH', 'Path', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
  'CLAUDE_CODE_EXECUTABLE', 'CODEX_PATH',
] as const;

const inFlightProbes = new Map<string, Promise<ProbeResult>>();

function probeKey(launch: Launch, args: string[]): string {
  return JSON.stringify([
    launch.command,
    launch.args,
    args,
    Boolean(launch.shell),
    ...PROBE_ENV_KEYS.map((key) => launch.env?.[key] ?? ''),
  ]);
}

export function runProbe(launch: Launch, args: string[]): Promise<ProbeResult> {
  const key = probeKey(launch, args);
  const existing = inFlightProbes.get(key);
  if (existing) return existing;

  const pending = runProcessProbe(launch.command, [...launch.args, ...args], {
    env: launch.env,
    shell: launch.shell,
    timeoutMs: 5_000,
  }).then(({ exitCode, stdout, stderr, error }) => ({
    exitCode,
    stdout,
    stderr,
    error,
  })).finally(() => {
    inFlightProbes.delete(key);
  });

  inFlightProbes.set(key, pending);
  return pending;
}

export function failed(status: CliStatus): Found {
  return {
    ok: false,
    failure: {
      issue: status.setupIssue ?? 'probe-failed',
      message: status.message ?? 'ContextSpace could not verify the installed CLI.',
      recoveryCommand: status.recoveryCommand,
    },
  };
}

export async function findBridged(
  agent: InstalledAgent,
  executableVar: string,
  bridgeEntry: () => string,
  ctx: LookupContext,
  checkSignIn?: (launch: Launch, probe: typeof runProbe) => Promise<CliStatus>,
): Promise<Found> {
  const { resolveInstalled = resolveInstalledAgent, probe = runProbe, bridgeArgs, ...lookup } = ctx;
  const env = lookup.env ?? process.env;
  const platform = lookup.platform ?? process.platform;
  try {
    const found = resolveInstalled(agent, lookup);
    if (!found.executable || !found.launch || !found.status.usable) return failed(found.status);
    const cliEnv = withCleanPathEnv(env, found.path, platform);
    if (checkSignIn) {
      const status = await checkSignIn({ ...found.launch, env: cliEnv }, probe);
      if (!status.usable) return failed(status);
    }
    let args: string[];
    try {
      args = bridgeArgs ?? [bridgeEntry()];
    } catch (error) {
      // Node's resolution errors can include local paths and require stacks.
      const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
      const problem = code === 'MODULE_NOT_FOUND'
        ? 'The ACP bridge is missing from the ContextSpace installation (MODULE_NOT_FOUND).'
        : code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || code === 'ERR_INVALID_PACKAGE_CONFIG'
          ? `The installed ACP bridge package could not be loaded (${code}).`
          : 'ContextSpace could not locate its ACP bridge.';
      return failed({ usable: false, message: `${problem} Reinstall ContextSpace, then try again.` });
    }
    return {
      ok: true,
      launch: {
        command: process.execPath,
        args,
        shell: false,
        env: {
          ...cliEnv,
          [executableVar]: found.executable,
          ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
      },
    };
  } catch {
    return failed({ usable: false, message: 'ContextSpace could not prepare the ACP launch. Check the CLI and app installation, then try again.' });
  }
}
