import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AccountUsage, ConversationLimitWindow } from '../../../../src/agent/conversation-types.js';
import { hasReset, limitAttention } from '../../../../src/agent/usage-limits.js';
import type { GlobalSkill, GlobalSkillsReport } from '../../../../src/shared/global-skills.js';
import { allTokens, cacheShare, type TokenTotals, type TokenUsage, type TokenUsageReport, type UsageRange } from '../../../../src/shared/token-usage.js';
import { HARNESSES_IN_ORDER, type HarnessId } from '../../harnesses/catalogue.js';
import { agoText } from '../plan/whatsNew.js';
import { dashboardSessionFetch } from '../../lib/requests/terminals.js';

export const RANGE_NAMES: Record<UsageRange, string> = { '24h': '24 hours', '7d': '7 days', '30d': '30 days' };

/** Read from the tools' own logs on this computer. The page keeps showing the last answer while another range is read. */
export function useTokenUsage(range: UsageRange) {
  return useQuery({
    queryKey: ['token-usage', range],
    queryFn: async ({ signal }): Promise<TokenUsageReport> => {
      const response = await dashboardSessionFetch(`/api/usage/tokens?range=${range}`, { signal });
      if (!response.ok) throw new Error('Could not read the token counts.');
      return response.json();
    },
    placeholderData: keepPreviousData, refetchInterval: 60_000, staleTime: 30_000, retry: false,
  });
}

/** The skills every tool loads in all workspaces. Read from files, so it needs no tool to run. */
export function useGlobalSkills() {
  return useQuery({
    queryKey: ['global-skills'],
    queryFn: async ({ signal }): Promise<GlobalSkillsReport> => {
      const response = await dashboardSessionFetch('/api/usage/skills', { signal });
      if (!response.ok) throw new Error('Could not read the skills.');
      return response.json();
    },
    staleTime: 60_000, retry: false,
  });
}

export interface ToolRow {
  id: HarnessId;
  name: string;
  /** Its colour in the chart, from its place in the list, so that hiding a tool never changes another's. */
  colour: string;
  installed: boolean;
  /** The app can ask it for its plan and limits. */
  asked: boolean;
  account?: AccountUsage;
  usage: TokenUsage | null;
  unreadable: number;
  /** Null when the app does not know where the tool keeps them. */
  skills: GlobalSkill[] | null;
}

const COLOURS = ['bg-series-1', 'bg-series-2', 'bg-series-3', 'bg-series-4', 'bg-series-5', 'bg-series-6'];

/** One row for every tool the app knows. A new tool gets one from its place in the catalogue, with nothing to add here. */
export function toolRows(accounts: readonly AccountUsage[], report: TokenUsageReport | undefined, detected: ReadonlySet<string>, skills?: GlobalSkillsReport): ToolRow[] {
  return HARNESSES_IN_ORDER.map(({ id, name, chat }, index) => {
    const account = accounts.find((each) => each.agent === id);
    const read = report?.harnesses.find((each) => each.id === id);
    const usage = read?.usage ?? null;
    return {
      id, name, asked: chat, colour: COLOURS[index] ?? 'bg-muted-foreground', account, usage, unreadable: read?.unreadable ?? 0,
      skills: skills?.known.includes(id) ? skills.skills.filter((skill) => skill.harness === id) : null,
      installed: detected.has(id) || Boolean(account) || Boolean(usage?.calls),
    };
  });
}

/** The fullest window that has not reset since it was reported. */
export function tightestWindow(account: AccountUsage | undefined, now: number): ConversationLimitWindow | null {
  return (account?.limits?.windows ?? [])
    .filter((window) => window.usedPercent !== null && !hasReset(window, now))
    .reduce<ConversationLimitWindow | null>((most, window) => (most && most.usedPercent! >= window.usedPercent! ? most : window), null);
}

export type Tone = 'good' | 'near' | 'bad' | 'none';

/** Checking has begun, and this tool's first answer is still on its way. */
export const isWaiting = ({ account, asked, installed }: ToolRow, checking: boolean) => checking && asked && installed && account?.checkedAt === undefined;

/** One word for how a tool's account is doing. A failed check comes first: the numbers beside it may be old. */
export function toolStatus(row: ToolRow, now: number, checking: boolean): { word: string; tone: Tone } {
  const { account, installed } = row;
  if (!installed) return { word: 'Not installed', tone: 'none' };
  if (account?.problem) return { word: 'Needs attention', tone: 'bad' };
  const attention = limitAttention(account?.limits, now);
  if (attention) return attention.reached ? { word: 'Limit reached', tone: 'bad' } : { word: 'Near limit', tone: 'near' };
  if (tightestWindow(account, now)) return { word: 'Healthy', tone: 'good' };
  return { word: isWaiting(row, checking) ? 'Checking…' : 'Not reported', tone: 'none' };
}

/** "2 minutes ago": when the tool last told its limits. Null when it never did. */
export const checkedText = ({ account }: ToolRow, now: number) => {
  const at = account?.limits?.reportedAt ?? account?.checkedAt;
  return at === undefined ? null : agoText(new Date(at).toISOString(), new Date(now));
};

export const skillTokens = (skills: readonly GlobalSkill[], measure: 'indexTokens' | 'fullTokens') => skills.reduce((sum, skill) => sum + skill[measure], 0);

export type SortKey = 'name' | 'plan' | 'limit' | 'cached' | 'fresh' | 'sessions' | 'skills' | 'model';
export interface Sort { key: SortKey; descending: boolean }

/** What nobody reported is always last, in either direction. Equal rows keep their order. */
export function sortRows(rows: readonly ToolRow[], { key, descending }: Sort, now: number): ToolRow[] {
  const value = (row: ToolRow): string | number | null => {
    if (key === 'name') return row.name;
    if (key === 'plan') return row.account?.plan ?? null;
    if (key === 'limit') return tightestWindow(row.account, now)?.usedPercent ?? null;
    if (key === 'skills') return row.skills?.length ?? null;
    if (key === 'model') return row.usage?.models[0]?.model ?? null;
    if (!row.usage) return null;
    return key === 'cached' ? row.usage.cacheRead : key === 'fresh' ? row.usage.input + row.usage.output : row.usage.sessions;
  };
  return [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y);
    return descending ? -order : order;
  });
}

const plus = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);

export function sumUsage(rows: readonly ToolRow[]): TokenTotals & { sessions: number; subagents: number | null; calls: number } {
  return rows.reduce((sum, { usage }) => (usage ? {
    cacheRead: plus(sum.cacheRead, usage.cacheRead), cacheWrite: plus(sum.cacheWrite, usage.cacheWrite), reasoning: plus(sum.reasoning, usage.reasoning),
    input: sum.input + usage.input, output: sum.output + usage.output,
    sessions: sum.sessions + usage.sessions, subagents: plus(sum.subagents, usage.calls ? usage.subagents : null), calls: sum.calls + usage.calls,
  } : sum), { cacheRead: null, cacheWrite: null, reasoning: null, input: 0, output: 0, sessions: 0, subagents: null, calls: 0 } as ReturnType<typeof sumUsage>);
}

/** "873.1M", "1.64B". */
export function formatTokens(count: number): string {
  for (const [size, unit, digits] of [[1e9, 'B', 2], [1e6, 'M', 1], [1e3, 'k', 1]] as const) {
    // The unit above takes over where rounding would write 1000.
    if (count >= size * 0.99995) return `${Number((count / size).toFixed(digits))}${unit}`;
  }
  return String(Math.round(count));
}

export function formatShare(totals: TokenTotals): string | null {
  const share = cacheShare(totals);
  return share === null ? null : `${share.toFixed(1)}%`;
}

/** The kinds of tokens that add up to all of them, in the order they are stacked. */
export const TOKEN_KINDS = [
  { key: 'cacheRead', name: 'cached', colour: 'bg-kind-cached' },
  { key: 'cacheWrite', name: 'newly cached', colour: 'bg-kind-written' },
  { key: 'input', name: 'fresh input', colour: 'bg-kind-fresh' },
  { key: 'output', name: 'output', colour: 'bg-kind-output' },
] as const satisfies readonly { key: keyof TokenTotals; name: string; colour: string }[];

/** Of the kinds a tool does not report, the text says so; a bar cannot. */
export const kindParts = (totals: TokenTotals) =>
  TOKEN_KINDS.map(({ key, name, colour }) => ({ key, name, colour, value: totals[key] === null ? 'Not reported' : formatTokens(totals[key]) }));

/** A round top for the axis, at or above `most`. */
export function axisTop(most: number): number {
  if (most <= 0) return 1;
  const size = 10 ** Math.floor(Math.log10(most));
  return [1, 2, 4, 5, 10].map((step) => step * size).find((top) => top >= most)!;
}

export function bucketName(bucket: { start: number; end: number }, range: UsageRange, long = false): string {
  const start = new Date(bucket.start);
  if (range === '24h') {
    const hour = new Date(start);
    hour.setMinutes(0, 0, 0);
    const time = hour.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return long ? `${start.toLocaleDateString(undefined, { weekday: 'short' })} ${time}` : time;
  }
  return start.toLocaleDateString(undefined, { ...(long ? { weekday: 'short' as const } : {}), month: 'short', day: 'numeric' });
}

export { allTokens };
