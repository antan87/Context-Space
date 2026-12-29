import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import type { TokenUsageReport, UsageRange } from '../../../src/shared/token-usage.js';
import { ACCOUNT_NOTES_KEY } from '../features/usage/LimitsTab.js';
import { UsagePage } from './UsagePage.js';

const DAY = 86_400_000;
const start = new Date(2026, 11, 28).getTime();
const report = (range: UsageRange) => ({
  range, from: start, to: start + 2 * DAY, buckets: [{ start, end: start + DAY }, { start: start + DAY, end: start + 2 * DAY }],
  harnesses: [
    { id: 'claude', unreadable: 1, usage: { cacheRead: range === '30d' ? 9_000_000 : 3_000_000, cacheWrite: 500_000, input: 500_000, output: 200_000, reasoning: 50_000,
      sessions: 7, subagents: 2, calls: 40, models: [{ model: 'claude-opus-5-6', calls: 40 }], perBucket: [1_200_000, 3_000_000] } },
    { id: 'codex', unreadable: 0, usage: null },
  ],
});
const skill = (harness: string, name: string, fullTokens: number) => ({ harness, name, source: 'plugin', plugin: 'tools', indexTokens: 20, fullTokens });
const skills = { known: ['claude', 'codex'], library: 15, skills: [skill('claude', 'review', 900), skill('codex', 'review', 700), skill('claude', 'writing', 500)] };
const accounts = () => [{
  agent: 'claude', name: 'Claude', reported: true, plan: 'Claude Pro', checkedAt: Date.now(),
  limits: { status: 'ok', resetsAt: null, reportedAt: Date.now(), windows: [{ label: 'Weekly limit', usedPercent: 64, resetsAt: Date.now() + DAY, status: 'ok' }] },
}, { agent: 'codex', name: 'Codex', reported: true, limits: null, problem: 'Codex is not signed in.' }];

let root: Root | undefined;
let pane: HTMLElement | undefined;
let client: QueryClient;
function visit(tokens: (range: UsageRange) => Response = (range) => Response.json(report(range)), known: () => unknown[] = accounts) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, location.origin);
    asked.push(`${init?.method ?? 'GET'} ${pathname}`);
    if (pathname === '/api/terminals/bootstrap') return Response.json({ token: 't', expiresAt: Date.now() + DAY });
    if (pathname === '/api/usage/tokens') return tokens(searchParams.get('range') as UsageRange);
    if (pathname === '/api/usage/skills') return Response.json(skills);
    if (pathname === '/api/usage') return Response.json([]);
    if (pathname === '/api/usage/check') return Response.json(known());
    return Response.json([{ name: 'pi', displayName: 'Pi', detected: true }]);
  });
  pane = document.createElement('div');
  document.body.append(pane);
  root = createRoot(pane);
  client = new QueryClient();
  root.render(<QueryClientProvider client={client}><UsagePage /></QueryClientProvider>);
  return asked;
}
beforeEach(() => localStorage.clear());
afterEach(() => { root?.unmount(); pane?.remove(); vi.unstubAllGlobals(); });

it('shows plan, limits and tokens of each tool, and says "Not reported" for what one does not tell', async () => {
  const asked = visit();
  const row = (name: string) => page.getByRole('row').filter({ has: page.getByRole('button', { name: `${name} details` }) });
  await expect.element(row('Claude')).toMatchTextContent(/Healthy.*Claude Pro.*just now.*64% used.*Weekly limit.*3M.*75\.0% of input.*500k \/ 200k.*50k reasoning.*7.*40 calls.*\+2 subagents.*2~40 index tokens.*claude-opus-5-6/);
  await expect.element(row('Codex')).toMatchTextContent(/Needs attention.*Codex is not signed in\./);
  // Found on this computer, but it tells nothing.
  await expect.element(row('Pi')).toMatchTextContent(/^Pi(Not reported)+$/);
  await expect.element(page.getByText('these counts may be too low: Claude (1)')).toBeVisible();
  expect(asked.filter((each) => each === 'POST /api/usage/check')).toHaveLength(1);

  expect(document.querySelector('[data-usage-tool="cursor"]')).toBeNull();
  await page.getByRole('button', { name: 'not installed' }).click();
  await vi.waitFor(() => expect(document.querySelector('[data-usage-tool="cursor"]')?.textContent).toContain('Not installed'));

  await page.getByRole('tab', { name: 'Limits' }).click();
  await expect.element(page.getByRole('region', { name: 'Claude limits' })).toMatchTextContent(/Claude Pro.*Weekly limit.*64% used/);
  await expect.element(page.getByRole('region', { name: 'Pi limits' })).toMatchTextContent(/not reported/);
});

it('reads another time range, and each bar of the chart by keyboard', async () => {
  visit();
  await expect.element(page.getByText('4.2M', { exact: true })).toBeVisible();
  // Without a stylesheet the bars have no height, so the chart gets the focus as it does from the Tab key.
  (page.getByRole('group', { name: 'Tokens per day' }).element() as HTMLElement).focus();
  await userEvent.keyboard('{Home}');
  await expect.element(page.getByText(/^1\.2M/).first()).toBeVisible();
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(page.getByText('on Tue, Dec 29')).toBeVisible();
  await page.getByRole('button', { name: '30 days' }).click();
  await expect.element(page.getByText('9M').first()).toBeVisible();
});

it('keeps the limits when the logs cannot be read, and reads again when asked', async () => {
  let broken = true;
  visit((range) => (broken ? new Response('{}', { status: 500 }) : Response.json(report(range))));
  await expect.element(page.getByRole('alert')).toMatchTextContent(/Could not read the token counts/);
  await expect.element(page.getByText('64% used')).toBeVisible();
  broken = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.element(page.getByText('claude-opus-5-6').first()).toBeVisible();
});

it('sorts the table by any column', async () => {
  visit();
  await expect.element(page.getByText('64% used')).toBeVisible();
  const order = () => [...document.querySelectorAll('[data-usage-tool]')].map((row) => row.getAttribute('data-usage-tool'));
  expect(order()[0]).toBe('claude');
  await page.getByRole('button', { name: 'AI tool' }).click();
  await expect.element(page.getByRole('columnheader', { name: 'AI tool' })).toHaveAttribute('aria-sort', 'ascending');
  await page.getByRole('button', { name: 'AI tool' }).click();
  await vi.waitFor(() => expect(order()).toEqual(['pi', 'codex', 'claude']));
});

it('opens everything about one tool, and shows the other two charts', async () => {
  visit();
  await expect.element(page.getByText('64% used')).toBeVisible();
  await page.getByRole('button', { name: 'Claude details' }).click();
  await expect.element(page.getByRole('dialog', { name: 'Claude' })).toMatchTextContent(/Weekly limit.*Cached3M.*Newly cached500k.*Cache hit rate75\.0%.*Subagents2.*claude-opus-5-640 calls.*2 skills, about 40 index tokens and 1,400/);
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();

  await page.getByRole('button', { name: 'Token breakdown' }).click();
  (page.getByRole('group', { name: 'Kinds of tokens by AI tool' }).element() as HTMLElement).focus();
  await userEvent.keyboard('{Home}');
  await expect.element(page.getByText('tokens by Claude, 75.0% of the input cached')).toBeVisible();
  await page.getByRole('button', { name: 'Cache hit rate' }).click();
  await expect.element(page.getByText('of all input came from the cache')).toBeVisible();
});

it('compares the global skills of the tools', async () => {
  visit();
  await page.getByRole('tab', { name: 'Skills' }).click();
  const sheet = page.getByRole('region', { name: 'Global skills' });
  await expect.element(sheet.getByRole('row', { name: /^Global skills/ })).toMatchTextContent(/21Not reported$/);
  await expect.element(sheet.getByText('review')).not.toBeInTheDocument();
  await page.getByRole('button', { name: 'Sizes differ' }).click();
  await expect.element(page.getByText('1 of 2 skills')).toBeVisible();
  await sheet.getByRole('button', { name: 'review' }).click();
  await expect.element(page.getByRole('dialog', { name: 'review' })).toMatchTextContent(/not the same file.*ClaudePlugin: tools~20~900.*CodexPlugin: tools~20~700/);
  await userEvent.keyboard('{Escape}');
  await page.getByRole('searchbox').fill('nothing like it');
  await page.getByRole('button', { name: 'Show all' }).click();
  await expect.element(page.getByText('2 of 2 skills')).toBeVisible();
});

it('keeps a cost that a person wrote down', async () => {
  visit();
  await page.getByRole('tab', { name: 'Limits' }).click();
  const cost = page.getByRole('region', { name: 'Claude limits' }).getByRole('textbox', { name: 'Monthly cost, added by you' });
  await cost.fill('€20');
  root?.unmount();
  pane?.remove();
  visit();
  await page.getByRole('tab', { name: 'Limits' }).click();
  await expect.element(cost).toHaveValue('€20');
});

it('keeps what another tab saved in the meantime', async () => {
  visit();
  await page.getByRole('tab', { name: 'Limits' }).click();
  const claude = page.getByRole('region', { name: 'Claude limits' });
  await expect.element(claude).toBeVisible();
  localStorage.setItem(ACCOUNT_NOTES_KEY, JSON.stringify({ codex: { cost: '€10' }, claude: { renews: '2027-01-05' } }));
  await claude.getByRole('textbox', { name: 'Monthly cost, added by you' }).fill('€20');
  expect(JSON.parse(localStorage.getItem(ACCOUNT_NOTES_KEY)!)).toEqual({ codex: { cost: '€10' }, claude: { renews: '2027-01-05', cost: '€20' } });
});

it('keeps a note on the page while the browser cannot save, and saves it with the next one', async () => {
  localStorage.setItem(ACCOUNT_NOTES_KEY, JSON.stringify({ claude: { cost: '€10' } }));
  visit();
  await page.getByRole('tab', { name: 'Limits' }).click();
  const claude = page.getByRole('region', { name: 'Claude limits' });
  const cost = claude.getByRole('textbox', { name: 'Monthly cost, added by you' });
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  try {
    await cost.fill('€20');
    await claude.getByLabelText('Renewal date, added by you').fill('2027-01-05');
    await expect.element(cost).toHaveValue('€20');
    await page.getByRole('tab', { name: 'Overview' }).click();
    await page.getByRole('tab', { name: 'Limits' }).click();
    await expect.element(cost).toHaveValue('€20');
  } finally {
    full.mockRestore();
  }
  await claude.getByLabelText('Renewal date, added by you').fill('2027-01-06');
  expect(JSON.parse(localStorage.getItem(ACCOUNT_NOTES_KEY)!)).toEqual({ claude: { cost: '€20', renews: '2027-01-06' } });
});

it('keeps the picked day when new counts come, and lets go of one that is no longer there', async () => {
  let first = 0;
  visit((range) => {
    const { buckets, harnesses, ...rest } = report(range);
    return Response.json({ ...rest, buckets: buckets.slice(first), harnesses: harnesses.map((each) =>
      (each.usage ? { ...each, usage: { ...each.usage, perBucket: each.usage.perBucket.slice(first) } } : each)) });
  });
  await expect.element(page.getByText('4.2M', { exact: true })).toBeVisible();
  const chart = () => (page.getByRole('group', { name: 'Tokens per day' }).element() as HTMLElement).focus();
  chart();
  await userEvent.keyboard('{End}');
  await expect.element(page.getByText('on Tue, Dec 29')).toBeVisible();
  first = 1;
  await client.invalidateQueries({ queryKey: ['token-usage'] });
  await vi.waitFor(() => expect(document.querySelectorAll('[data-token-bar]')).toHaveLength(1));
  await expect.element(page.getByText('on Tue, Dec 29')).toBeVisible();

  first = 0;
  await client.invalidateQueries({ queryKey: ['token-usage'] });
  await vi.waitFor(() => expect(document.querySelectorAll('[data-token-bar]')).toHaveLength(2));
  await userEvent.keyboard('{Home}');
  await expect.element(page.getByText('on Mon, Dec 28')).toBeVisible();
  first = 1;
  await client.invalidateQueries({ queryKey: ['token-usage'] });
  await expect.element(page.getByText(/^3M\s*tokens in all/).first()).toBeVisible();
});

it('does not turn what no tool reported into zero or none', async () => {
  const usage = { cacheRead: null, cacheWrite: null, input: 5_000, output: 100, reasoning: null, sessions: 1, subagents: null, calls: 3, models: [], perBucket: [100, 5_000] };
  visit((range) => Response.json({ ...report(range), harnesses: [{ id: 'pi', unreadable: 0, usage }] } as unknown as TokenUsageReport));
  const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Pi details' }) });
  await expect.element(row).toMatchTextContent(/3 calls.*Not reported$/);
  await expect.element(page.getByText('Cached tokens read').first().element().parentElement!).toMatchTextContent(/Cached tokens readNot reported/);
  await expect.element(page.getByText('3 model calls, subagents: not reported')).toBeVisible();
  await expect.element(page.getByText('Subagents', { exact: true }).element().parentElement!).toMatchTextContent(/Subagents–Not reported/);
  await expect.element(page.getByText('No model calls in this time.')).not.toBeInTheDocument();
});

it('says that a limit is reached when the tool names no window', async () => {
  visit(undefined, () => [{ agent: 'codex', name: 'Codex', reported: true, checkedAt: Date.now(), limits: { status: 'reached', resetsAt: null, windows: [], reportedAt: Date.now() } }]);
  await page.getByRole('tab', { name: 'Limits' }).click();
  await expect.element(page.getByRole('region', { name: 'Codex limits' })).toMatchTextContent(/Limit reached.*Codex reached its usage limit\. It did not say when it resets\./);
});
