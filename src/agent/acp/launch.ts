import { execFile } from 'node:child_process';
import type { CliStatus, InstalledAgent } from '../../harnesses/cliAvailability.js';
import { resolveInstalledAgent, withCleanPathEnv } from '../../harnesses/cliAvailability.js';
import type { Found, Launch, LookupContext, ProbeResult } from './types.js';

export function runProbe(launch: Launch, args: string[]): Promise<ProbeResult> {
  const command = launch.shell ? `"${launch.command}"` : launch.command;
  return new Promise((resolve) => {
    execFile(command, [...launch.args, ...args], {
      env: launch.env,
      encoding: 'utf8',
      timeout: 5_000,
      killSignal: 'SIGKILL',
      windowsHide: true,
      shell: launch.shell,
    }, (error, stdout, stderr) => {
      const exitCode = error ? (typeof error.code === 'number' ? error.code : null) : 0;
      resolve({ exitCode, stdout, stderr, error: error && exitCode === null ? error.message : undefined });
    });
  });
}

export function failed(status: CliStatus): Found {
  return {
    ok: false,
    failure: {
      issue: status.setupIssue ?? 'probe-failed',
      message: status.message ?? 'NexusFlow could not verify the installed CLI.',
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
        ? 'The ACP bridge is missing from the NexusFlow installation (MODULE_NOT_FOUND).'
        : code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || code === 'ERR_INVALID_PACKAGE_CONFIG'
          ? `The installed ACP bridge package could not be loaded (${code}).`
          : 'NexusFlow could not locate its ACP bridge.';
      return failed({ usable: false, message: `${problem} Reinstall NexusFlow, then try again.` });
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
    return failed({ usable: false, message: 'NexusFlow could not prepare the ACP launch. Check the CLI and app installation, then try again.' });
  }
}
