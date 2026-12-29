import { checkAntigravityReviewRegistrations } from '../../antigravity-mcp.js';
import { detectAntigravityCliStatus, resolveDirectExecutable, withCleanPathEnv } from '../../../harnesses/cliAvailability.js';
import { HARNESSES } from '../../../harnesses/registry.js';
import { failed, runProbe } from '../launch.js';
import type { ChatHarness } from '../types.js';
import { runAntigravityUsage } from './antigravity-usage.js';

const { binary } = HARNESSES.antigravity;
const loginCommand = binary;

export const antigravity: ChatHarness = {
  name: 'Antigravity',
  loginCommand,
  permissionNote: 'Antigravity uses your own Antigravity settings. With "always proceed" it runs commands without asking.',
  editMode: { from: 'default', to: 'accept-edits' },
  skillPrefix: '/',
  async find({ resolveDirect = resolveDirectExecutable, probe = runProbe, ...lookup }) {
    const resolved = resolveDirect(binary, lookup);
    if (!resolved) return failed(detectAntigravityCliStatus({ hasBinary: false, platform: lookup.platform }));
    const env = withCleanPathEnv(lookup.env ?? process.env, resolved.path, lookup.platform ?? process.platform);
    const launch = { ...resolved.launch, env };
    const help = await probe(launch, ['acp', '--help']);
    if (!help.error && help.exitCode === 0) return {
      ok: true, launch: { ...launch, args: [...launch.args, 'acp'] },
    };
    if (/\b(?:unknown|unrecognized|invalid|unexpected)\b[^\n]*\bacp\b|\bacp\b[^\n]*\b(?:not supported|not (?:a )?(?:valid|recognized))\b/i.test(
      `${help.stdout}\n${help.stderr ?? ''}`,
    )) return {
      ok: false,
      failure: {
        issue: 'outdated',
        message: 'Your installed Antigravity is too old for chat. Update Antigravity, then try again.',
        recoveryCommand: 'agy update',
      },
    };
    return failed({
      usable: false, setupIssue: 'probe-failed',
      message: 'ContextSpace could not verify Antigravity ACP support. Check it in a terminal, then try again.',
      recoveryCommand: 'agy acp --help',
    });
  },
  mcp: {
    beforeReviewer: (launch, cwd) => checkAntigravityReviewRegistrations(launch.command, cwd),
  },
  explainError(error) {
    if (typeof error !== 'object' || error === null || !('code' in error)) return;
    if (error.code === -32000 && error instanceof Error && /^Authentication required\b/i.test(error.message)) return {
      issue: 'signed-out',
      message: `Antigravity is not signed in. Sign in with \`${loginCommand}\`, then try again.`,
      recoveryCommand: loginCommand,
    };
    if (error.code === -32002) return { issue: 'session-missing', message: 'This Antigravity session could not be found.' };
  },
  accountQuota: {
    mode: 'cli',
    read: (launch, options) => runAntigravityUsage(launch, { ...options, loginCommand }),
  },
  quotaReply: (reply) => reply === 'Individual quota reached'
    ? 'Antigravity reached its individual quota. Try again when the limit resets.' : undefined,
};
