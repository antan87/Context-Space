import type { RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable';
import { describePermission, fullPermission } from '../describe-permission.js';
import type { ChatHarness } from './types.js';

type PermissionHarness = Pick<ChatHarness, 'turnLongAllowIds'> | undefined;
type PermissionRequest = Pick<RequestPermissionRequest, 'toolCall' | 'options' | '_meta'>;

export interface PermissionPlan {
  readonly allow?: { readonly optionId: string; readonly scope: 'once' | 'turn' };
  readonly deny?: { readonly optionId: string };
  readonly unavailableReason?: string;
  readonly denyUnavailableReason?: string;
}

function oneTimeAllow(request: PermissionRequest) {
  return request.options.find(option => option.kind === 'allow_once');
}

function allowScope(harness: PermissionHarness, optionId: string | undefined) {
  return optionId !== undefined && harness?.turnLongAllowIds?.includes(optionId) ? 'turn' : 'once';
}

export function planPermission(
  request: PermissionRequest,
  harness: PermissionHarness,
  describedSafely: boolean,
): PermissionPlan {
  const { options } = request;
  const ids = new Map<string, number>();
  for (const { optionId } of options) ids.set(optionId, (ids.get(optionId) ?? 0) + 1);

  const reject = options.find(option => option.kind === 'reject_once' && ids.get(option.optionId) === 1);
  const denial = reject ? { deny: { optionId: reject.optionId } } : {
    denyUnavailableReason: options.some(option => option.kind === 'reject_once')
      ? 'the agent gave its one-time No the same id as a different option'
      : 'the agent offered no one-time No',
  };
  const allow = oneTimeAllow(request);
  if (!allow) return {
    ...denial,
    unavailableReason: options.some(option => option.kind === 'allow_always')
      ? 'the agent only offered a permanent permission, and Allow covers one request.'
      : 'the agent did not offer a one-time permission.',
  };
  if (ids.get(allow.optionId) !== 1) return {
    ...denial,
    unavailableReason: 'the agent gave its one-time permission the same id as a different option, so the request was cancelled.',
  };
  if (!describedSafely) return {
    ...denial,
    unavailableReason: 'the agent did not describe what would be allowed.',
  };
  return { ...denial, allow: { optionId: allow.optionId, scope: allowScope(harness, allow.optionId) } };
}

export function preparePermission(
  request: PermissionRequest,
  harness: PermissionHarness,
  earlierTool?: Parameters<typeof describePermission>[1],
) {
  // The turn-long id identifies an access request even if its profile is missing.
  const turnAccess = allowScope(harness, oneTimeAllow(request)?.optionId) === 'turn';
  const description = describePermission(request, earlierTool, turnAccess);
  const plan = planPermission(request, harness, !description.unknown);
  const full = fullPermission(request, description);
  const card = {
    ...description,
    allowOnce: Boolean(plan.allow),
    scope: plan.allow?.scope ?? (turnAccess ? 'turn' as const : 'once' as const),
    ...(full === undefined ? {} : { full }),
  };
  return { plan, card };
}
