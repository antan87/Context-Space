import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import type {
  ChatAgentInfo,
  ConversationSnapshot,
  ConversationSubagent,
  RoomAgentRole,
  RoomContextScope,
  RoomParticipantSnapshot,
} from '../../src/agent/conversation-types.js';

const SHOTS_DIR = process.env.SLICE_SHOTS_DIR;
const shotPath = (testInfo: { outputPath: (name: string) => string }, name: string) =>
  SHOTS_DIR ? `${SHOTS_DIR}/${name}` : testInfo.outputPath(name);

const workspace = {
  id: 'multi',
  branchName: 'multi',
  name: 'Multi-agent chat',
  mode: 'worktree',
  repos: ['/example/shared/app'],
  assistants: [],
  workspacePath: '/example/workspaces/multi',
  createdAt: '2026-10-01T00:00:00Z',
};

const AGENTS: ChatAgentInfo[] = [
  { id: 'claude', name: 'Claude', installed: true, permissionNote: 'Follows your Edit Baton setting.' },
  { id: 'codex', name: 'Codex', installed: true, permissionNote: 'Runs in workspace sandbox.' },
  { id: 'antigravity', name: 'Antigravity', installed: true, permissionNote: 'Asks before editing files.' },
];

test.use({
  viewport: { width: 1280, height: 800 },
  sidebarDocked: false,
  workspacesData: [[workspace], { option: true }],
  workspacesStatusData: {
    multi: {
      id: 'multi',
      branchName: 'multi',
      changedFiles: 0,
      dirtyRepos: 0,
      syncStatus: 'up-to-date',
      runningServices: 0,
    },
  },
});

function createInitialSnapshot(): ConversationSnapshot {
  const claude: RoomParticipantSnapshot = {
    id: 'p-claude',
    alias: 'Claude',
    agent: 'claude',
    agentName: 'Claude',
    status: 'ready',
    role: 'builder',
    contextScope: 'all',
    model: {
      current: 'claude-opus-5-5',
      options: [
        { value: 'claude-opus-5-5', label: 'Opus 5.5' },
        { value: 'claude-sonnet-5', label: 'Sonnet 5' },
      ],
    },
    effort: {
      current: 'high',
      options: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' },
      ],
    },
    mode: {
      current: 'default',
      options: [
        { value: 'default', label: 'Ask before edits' },
        { value: 'bypassPermissions', label: 'Full access' },
      ],
    },
    modeName: 'Ask before edits',
    memoryTokens: 156_000,
    memorySize: 200_000,
    limitsReported: true,
    limits: {
      status: 'warning',
      resetsAt: Date.now() + 2 * 3_600_000,
      windows: [
        { label: 'Five-hour limit', usedPercent: 48, resetsAt: Date.now() + 2 * 3_600_000, status: 'ok' },
        { label: 'Weekly limit', usedPercent: 84, resetsAt: Date.now() + 48 * 3_600_000, status: 'warning' },
      ],
    },
    commands: [
      { kind: 'command', invocation: '/compact', description: 'Summarize context to free memory', clash: false },
    ],
    hasBaton: true,
    batonEnforcement: 'enforced',
  };

  const codex: RoomParticipantSnapshot = {
    id: 'p-codex',
    alias: 'Codex',
    agent: 'codex',
    agentName: 'Codex',
    status: 'ready',
    role: 'reviewer',
    contextScope: 'short',
    model: {
      current: 'gpt-6.3-astra',
      options: [
        { value: 'gpt-6.3-astra', label: 'Astra 6.3' },
        { value: 'gpt-6.1-codex', label: 'Codex 6.1' },
      ],
    },
    effort: {
      current: 'medium',
      options: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
      ],
    },
    mode: {
      current: 'read-only',
      options: [
        { value: 'read-only', label: 'Read-only' },
        { value: 'agent-full-access', label: 'Full access' },
      ],
    },
    modeName: 'Read-only',
    memoryTokens: 64_000,
    memorySize: 200_000,
    limitsReported: false,
    limits: null,
    commands: [
      { kind: 'command', invocation: '/compact', description: 'Compact thread context', clash: false },
    ],
    hasBaton: false,
    batonEnforcement: 'enforced',
    subagentsReported: true,
  };

  const createdAt = Date.now() - 60_000;
  const subagents: ConversationSubagent[] = [
    {
      sessionId: 'sub-auth-1',
      parentSessionId: 'codex-session-1',
      participantId: 'p-codex',
      participantLabel: 'Codex',
      participantHarness: 'codex',
      anchorEntryIndex: 3,
      title: 'Audit auth middleware',
      description: 'Check token expiry and signature verification paths.',
      status: 'done',
      latestAction: 'Read src/auth.ts',
      finding: 'Auth middleware rejects expired tokens and checks issuer claims.',
      startedAt: createdAt + 20_000,
      updatedAt: createdAt + 34_000,
      endedAt: createdAt + 34_000,
      trace: [
        { kind: 'task', text: 'Inspect src/auth.ts for token expiry edge cases.', createdAt: createdAt + 20_000 },
        {
          kind: 'activity',
          id: 'sub-act-1',
          title: 'Read src/auth.ts',
          status: 'completed',
          paths: ['src/auth.ts'],
          tool: 'read',
          createdAt: createdAt + 24_000,
        },
        {
          kind: 'finding',
          text: 'Auth middleware rejects expired tokens and checks issuer claims.',
          createdAt: createdAt + 32_000,
        },
      ],
    },
    {
      sessionId: 'sub-tests-2',
      parentSessionId: 'codex-session-1',
      participantId: 'p-codex',
      participantLabel: 'Codex',
      participantHarness: 'codex',
      anchorEntryIndex: 3,
      title: 'Verify relay tests',
      status: 'running',
      latestAction: 'Running conversation-room.test.ts',
      startedAt: createdAt + 42_000,
      updatedAt: createdAt + 55_000,
      trace: [
        {
          kind: 'activity',
          id: 'sub-act-2',
          title: 'Running conversation-room.test.ts',
          status: 'in_progress',
          paths: ['src/agent/conversation-room.test.ts'],
          tool: 'execute',
          createdAt: createdAt + 44_000,
        },
      ],
    },
  ];
  codex.subagents = subagents;
  return {
    id: 'room-multi',
    agent: claude.agent,
    agentName: claude.agentName,
    status: 'ready',
    entries: [
      { kind: 'user', text: 'Audit the relay locking and verify no non-writer can edit files.' },
      { kind: 'agent', text: 'I updated `transferBaton` to close any unexpected writable adapter and kept non-writers denied at the permission broker.' },
      { kind: 'agent', text: 'Earlier pass looked solid on the unit tests.' },
      { kind: 'agent', text: 'I verified the relay fence scanner handles mid-line unclosed code blocks as well.' },
    ],
    commands: claude.commands,
    model: claude.model,
    effort: claude.effort,
    modeName: claude.modeName,
    mode: claude.mode,
    memoryTokens: claude.memoryTokens,
    memorySize: claude.memorySize,
    limits: claude.limits,
    limitsReported: claude.limitsReported,
    subagentsReported: true,
    subagents,
    room: {
      participants: [claude, codex],
      leftParticipants: [
        {
          id: 'p-gemini-old',
          alias: 'Antigravity',
          agent: 'antigravity',
          agentName: 'Antigravity',
          role: 'reviewer',
          leftAt: createdAt + 15_000,
        },
      ],
      focusedParticipantId: 'p-claude',
      writerParticipantId: 'p-claude',
      agentTalkMode: 'auto',
      turnMode: 'turns',
      activeExchange: {
        exchangeId: 'ex-1',
        hopsUsed: 3,
        hopLimit: 3,
        paused: true,
      },
      pendingHops: [
        {
          hopId: 'hop-ask-1',
          exchangeId: 'ex-1',
          fromParticipantId: 'p-claude',
          fromLabel: 'Claude',
          toParticipantId: 'p-codex',
          toLabel: 'Codex',
          message: 'Could you double-check the edge case when a writer disconnects mid-turn? This is a deliberately long approval message so we verify that the full instruction text stays inspectable before allowing the hop.\nCheck rollback, token revocation, and baton release semantics.',
          offerBaton: true,
          reason: 'ask',
          status: 'waiting',
        },
        {
          hopId: 'hop-paused-1',
          exchangeId: 'ex-1',
          fromParticipantId: 'p-codex',
          fromLabel: 'Codex',
          toParticipantId: 'p-claude',
          toLabel: 'Claude',
          message: 'Follow-up check after the hop cap pause.',
          reason: 'hop-limit',
          status: 'waiting',
        },
      ],
      entryMeta: [
        { entryId: 'e1', authorLabel: 'You', targetLabel: '@all', turnModeLabel: 'turns', createdAt },
        { entryId: 'e2', participantId: 'p-claude', authorLabel: 'Claude', authorHarness: 'claude', authorRole: 'builder', createdAt: createdAt + 5_000 },
        { entryId: 'e3', participantId: 'p-gemini-old', authorLabel: 'Antigravity', authorHarness: 'antigravity', authorRole: 'reviewer', createdAt: createdAt + 10_000 },
        { entryId: 'e4', participantId: 'p-codex', authorLabel: 'Codex', authorHarness: 'codex', authorRole: 'reviewer', createdAt: createdAt + 20_000 },
      ],
    },
  };
}

function syncLegacySnapshotFields(snapshot: ConversationSnapshot): ConversationSnapshot {
  const room = snapshot.room;
  if (!room) return snapshot;
  const focused = room.participants.find((p) => p.id === room.focusedParticipantId) ?? room.participants[0];
  const allSubagents = room.participants.flatMap((p) => p.subagents ?? []);
  if (!focused) {
    return { ...snapshot, status: 'ended', subagents: allSubagents.length ? allSubagents : undefined };
  }
  return {
    ...snapshot,
    agent: focused.agent,
    agentName: focused.agentName,
    status: focused.status,
    commands: focused.commands,
    model: focused.model,
    effort: focused.effort,
    mode: focused.mode,
    modeName: focused.modeName,
    memoryTokens: focused.memoryTokens,
    memorySize: focused.memorySize,
    limits: focused.limits,
    limitsReported: focused.limitsReported,
    subagentsReported: focused.subagentsReported,
    ...(allSubagents.length ? { subagents: allSubagents } : { subagents: undefined }),
  };
}

async function setupMultiAgentMock(page: Page, colorScheme: 'light' | 'dark' = 'light') {
  let state = createInitialSnapshot();
  const actions: Array<Record<string, unknown>> = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.method()} ${req.url()} (${req.failure()?.errorText ?? 'failed'})`);
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await page.emulateMedia({ colorScheme });
  await page.routeWebSocket('**/ws/terminal', (socket) => socket.close());

  await page.addInitScript((initialSnapshot) => {
    localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 100 }));
    const controllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
    const encoder = new TextEncoder();
    let latest = initialSnapshot;
    const win = window as unknown as {
      __pushConversationSnapshot: (next: unknown) => void;
    };
    win.__pushConversationSnapshot = (next: unknown) => {
      latest = next as typeof initialSnapshot;
      const chunk = encoder.encode(`data: ${JSON.stringify(latest)}\n\n`);
      for (const controller of [...controllers]) {
        try {
          controller.enqueue(chunk);
        } catch {
          // Stream closed.
        }
      }
    };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (method === 'GET' && /\/api\/workspace\/[^/]+\/conversation$/.test(new URL(url, location.origin).pathname)) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller);
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(latest)}\n\n`));
          },
          cancel() {
            // Leave cleanup tolerant.
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return originalFetch(input, init);
    };
  }, state);

  await page.route('**/api/workspace/*/repositories', (route) => route.fulfill({ json: { repositories: [] } }));
  await page.route(/\/api\/workspace\/[^/]+\/pull-requests(\?.*)?$/, (route) =>
    route.fulfill({ json: { pullRequests: [], notes: [], pending: false } }),
  );
  await page.route('**/api/workspace/*/documents/catalog', (route) => route.fulfill({ json: { documents: [] } }));
  await page.route('**/api/workspace/*/backup', (route) => route.fulfill({ json: null }));
  await page.route('**/api/workspace/*/lifecycle', (route) => route.fulfill({ json: null }));
  await page.route('**/api/workspace/*/migration-status', (route) => route.fulfill({ json: { needsMigration: false } }));
  await page.route('**/api/skills/workspace/*', (route) => route.fulfill({ json: { skills: [] } }));
  await page.route('**/api/skills**', (route) => route.fulfill({ json: { skills: [] } }));
  await page.route('**/api/enterprise/domain-packs', (route) => route.fulfill({ json: { packs: [] } }));
  await page.route('**/api/workspace/*/domain-packs', (route) => route.fulfill({ json: { packs: [] } }));
  await page.route('**/api/workspace/*/conversation/agents**', (route) => route.fulfill({ json: AGENTS }));

  await page.route('**/api/workspace/*/conversation', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    actions.push(body);
    const room = state.room!;

    if (body.action === 'focus' && typeof body.participantId === 'string') {
      room.focusedParticipantId = body.participantId;
    } else if (body.action === 'baton') {
      room.writerParticipantId = typeof body.participantId === 'string' ? body.participantId : null;
      for (const p of room.participants) p.hasBaton = p.id === room.writerParticipantId;
    } else if (body.action === 'mode' && typeof body.participantId === 'string') {
      const target = room.participants.find((p) => p.id === body.participantId);
      if (target?.mode) target.mode.current = String(body.value);
      room.writerParticipantId = String(body.participantId);
      for (const p of room.participants) p.hasBaton = p.id === room.writerParticipantId;
    } else if (body.action === 'role' && typeof body.participantId === 'string') {
      const target = room.participants.find((p) => p.id === body.participantId);
      if (target) target.role = body.role as RoomAgentRole;
    } else if (body.action === 'remove' && typeof body.participantId === 'string') {
      const index = room.participants.findIndex((p) => p.id === body.participantId);
      if (index !== -1) {
        const [removed] = room.participants.splice(index, 1);
        room.leftParticipants.push({
          id: removed!.id,
          alias: removed!.alias,
          agent: removed!.agent,
          agentName: removed!.agentName,
          role: removed!.role,
          leftAt: Date.now(),
        });
        if (room.focusedParticipantId === removed!.id) {
          room.focusedParticipantId = room.participants[0]?.id ?? null;
        }
        if (room.writerParticipantId === removed!.id) {
          room.writerParticipantId = null;
        }
      }
    } else if (body.action === 'join' && typeof body.agent === 'string') {
      const agentInfo = AGENTS.find((a) => a.id === body.agent) ?? AGENTS[0]!;
      const newId = `p-join-${actions.length}`;
      const newParticipant: RoomParticipantSnapshot = {
        id: newId,
        alias: agentInfo.name,
        agent: agentInfo.id,
        agentName: agentInfo.name,
        status: 'ready',
        role: (body.role as RoomAgentRole | undefined) ?? 'ordinary',
        contextScope: (body.contextScope as RoomContextScope | undefined) ?? 'short',
        model: { current: 'default', options: [{ value: 'default', label: 'Default' }] },
        effort: null,
        mode: null,
        modeName: 'Default',
        memoryTokens: 12_000,
        memorySize: 200_000,
        limitsReported: false,
        limits: null,
        subagentsReported: agentInfo.id !== 'antigravity',
        commands: null,
        hasBaton: false,
        batonEnforcement: agentInfo.id === 'antigravity' ? 'asks-first' : 'enforced',
      };
      room.participants.push(newParticipant);
      room.focusedParticipantId = newId;
      if (typeof body.firstMessage === 'string' && body.firstMessage.trim()) {
        state.entries.push({ kind: 'user', text: body.firstMessage });
        room.entryMeta.push({
          entryId: `e-join-${actions.length}`,
          authorLabel: 'You',
          targetLabel: `@${newParticipant.alias}`,
          turnModeLabel: 'single',
          createdAt: Date.now(),
        });
      }
    } else if (body.action === 'hop-decision' && typeof body.hopId === 'string') {
      if (body.decision === 'allow' && room.activeExchange?.paused) {
        return route.fulfill({ status: 409, json: { error: 'Agent talk is paused at the hop limit.' } });
      }
      const hop = room.pendingHops.find((h) => h.hopId === body.hopId);
      if (hop) hop.status = body.decision === 'allow' ? 'allowed' : 'denied';
    } else if (body.action === 'continue-agent-talk') {
      if (room.activeExchange) {
        room.activeExchange.paused = false;
        room.activeExchange.hopLimit += typeof body.extraHops === 'number' ? body.extraHops : 3;
      }
      for (const hop of room.pendingHops) {
        if (hop.status === 'waiting' && hop.reason === 'hop-limit') hop.status = 'allowed';
      }
    } else if (body.action === 'room-settings') {
      if (body.agentTalkMode === 'auto' || body.agentTalkMode === 'ask' || body.agentTalkMode === 'off') {
        room.agentTalkMode = body.agentTalkMode;
      }
      if (body.turnMode === 'turns' || body.turnMode === 'parallel') {
        room.turnMode = body.turnMode;
      }
    } else if (body.action === 'send' && typeof body.text === 'string') {
      state.entries.push({ kind: 'user', text: body.text });
      room.entryMeta.push({
        entryId: `e-send-${actions.length}`,
        authorLabel: 'You',
        createdAt: Date.now(),
      });
    }

    state = syncLegacySnapshotFields(state);
    await page.evaluate((next) => {
      (window as unknown as { __pushConversationSnapshot: (snap: unknown) => void }).__pushConversationSnapshot(next);
    }, state);
    return route.fulfill({ status: 202, json: {} });
  });

  return { actions, consoleErrors, pageErrors, failedRequests };
}

async function assertLayoutHygiene(page: Page) {
  const result = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    const tinyText: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node.textContent?.trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el) continue;
      if (el.closest('.sr-only')) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const fontSize = parseFloat(style.fontSize);
      if (fontSize < 11.9) {
        tinyText.push(`${fontSize}px: "${text.slice(0, 30)}"`);
      }
    }
    return { overflow, tinyText };
  });
  expect(result.overflow, 'horizontal overflow').toBe(false);
  expect(result.tinyText, `text smaller than 12px: ${result.tinyText.join(', ')}`).toEqual([]);
}

async function assertInsideViewport(page: Page, locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  const vp = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 1);
}

test('multi-agent chat UI renders rings, popout, memory popover, handoffs, removal, and empty room cleanly', async ({ page }, testInfo) => {
  const { actions, consoleErrors, pageErrors, failedRequests } = await setupMultiAgentMock(page, 'light');
  await page.goto('/#/workspaces/multi/chat');

  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toBeVisible();

  // Header rings with SVG context-fill and Edit Baton pip.
  const activeAgents = conversation.getByRole('group', { name: 'Active agents' });
  await expect(activeAgents).toBeVisible();
  const claudeRing = activeAgents.locator('[data-agent-ring="Claude"]');
  const codexRing = activeAgents.locator('[data-agent-ring="Codex"]');
  await expect(claudeRing).toBeVisible();
  await expect(codexRing).toBeVisible();
  await expect(claudeRing.locator('svg circle')).toHaveCount(2);
  await expect(claudeRing.locator('[title="Holds the Edit Baton"]')).toBeVisible();

  // Past message from removed agent carries muted "Left chat" attribution.
  await expect(conversation.getByText('· Left chat')).toBeVisible();

  // Pending hops bar shows Ask approval with expandable full text and paused waiting-hop details.
  await expect(conversation.getByText('Claude → Codex · offers Edit Baton')).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Show full message' })).toBeVisible();
  await conversation.getByRole('button', { name: 'Show full message' }).click();
  await expect(conversation.getByText('Check rollback, token revocation, and baton release semantics.')).toBeVisible();
  await conversation.getByRole('button', { name: 'Hide full message' }).click();
  await expect(conversation.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Deny' })).toBeVisible();
  await expect(conversation.getByText('Follow-up check after the hop cap pause.')).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Continue (+3)' })).toBeVisible();

  // Quiet single memory line above composer.
  const memoryTrigger = conversation.locator('[data-memory-share]');
  await expect(memoryTrigger).toBeVisible();
  await expect(memoryTrigger.locator('[data-limit-notice="near"]')).toHaveText(/^Claude: Weekly 84%, resets in (2d|1d 23h)$/);
  // The waiting message to Claude says Claude is close to its limit; the one to Codex, which reports none, says nothing.
  const recipientLimit = conversation.locator('[data-recipient-limit]');
  await expect(recipientLimit).toHaveCount(1);
  await expect(recipientLimit.locator('[aria-hidden="true"]').last()).toHaveText(/^Claude has used 84% of its weekly limit\. Resets in (2d|1d 23h)\.$/);
  // A screen reader hears the clock time, which does not change every minute like the countdown.
  await expect(recipientLimit.locator('.sr-only')).toHaveText(/^Claude has used 84% of its weekly limit\. Resets \w{3} \d\d:\d\d( [AP]M)?\.$/);

  // Capture clean light screenshot before opening popovers.
  await assertLayoutHygiene(page);
  await page.screenshot({ path: shotPath(testInfo, 'slice3-light.png') });

  // Open non-writer ring popover: its mode can be chosen, and an editing mode says who stops editing.
  await codexRing.click();
  await expect.poll(() => actions.some((a) => a.action === 'focus' && a.participantId === 'p-codex')).toBe(true);
  const codexPopover = page.getByText('An editing mode passes the Edit Baton to Codex.');
  await expect(codexPopover).toBeVisible();
  await page.getByRole('combobox', { name: 'Mode for Codex' }).click();
  await expect(page.getByRole('option', { name: /^Read-only/ })).not.toContainText('becomes read-only');
  await expect(page.getByRole('option', { name: /^Full access/ })).toContainText('Claude becomes read-only');
  await page.screenshot({ path: shotPath(testInfo, 'mode-takeover-light.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option')).toHaveCount(0);
  await assertInsideViewport(page, codexPopover.locator('xpath=ancestor::*[@data-slot="popover-popup" or contains(@class,"w-72")][1]'));
  await page.keyboard.press('Escape');

  // Releasing the Edit Baton leaves writerParticipantId=null: no false baton badge, and a mode can still be chosen.
  await claudeRing.click();
  await expect.poll(() => actions.some((a) => a.action === 'focus' && a.participantId === 'p-claude')).toBe(true);
  await page.getByRole('button', { name: 'Release Edit Baton' }).click();
  await expect.poll(() => actions.some((a) => a.action === 'baton' && a.participantId === null)).toBe(true);
  await expect(claudeRing.locator('[title="Holds the Edit Baton"]')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'What Claude may do without asking' })).toBeEnabled();
  await claudeRing.click();
  await expect(page.getByRole('combobox', { name: 'Mode for Claude' }).locator('xpath=ancestor::*[contains(@class,"w-72")][1]').getByRole('button', { name: 'Pass Edit Baton to Claude' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Open the usage popup: the next reset, each limit, the agent that reports none, memory with compact & remove icons.
  await memoryTrigger.click();
  const memoryPopover = page.getByRole('dialog', { name: 'Usage and memory' });
  await expect(memoryPopover.locator('[data-usage-headline]')).toHaveText(/^Next resetin (2h|1h 5\dm)Claude: five-hour limit, /);
  await expect(memoryPopover.getByText('84% used')).toBeVisible();
  await expect(page.getByText("Codex doesn't report its usage limits.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Free up memory for Claude (/compact)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Codex from chat' }).first()).toBeVisible();
  await assertInsideViewport(page, memoryPopover);
  await expect.poll(() => memoryPopover.evaluate((el) => Number(getComputedStyle(el.closest('[data-slot="popover-popup"]') ?? el).opacity))).toBe(1);
  await page.screenshot({ path: shotPath(testInfo, 'slice3-popover-light.png') });
  await page.keyboard.press('Escape');

  // Continue (+3) first because real backend rejects Allow while the exchange is paused at 3/3 hops.
  await conversation.getByRole('button', { name: 'Continue (+3)' }).click();
  await expect.poll(() => actions.some((a) => a.action === 'continue-agent-talk')).toBe(true);
  await expect(conversation.getByRole('button', { name: 'Continue (+3)' })).toHaveCount(0);

  await conversation.getByRole('button', { name: 'Allow once' }).click();
  await expect.poll(() => actions.some((a) => a.action === 'hop-decision' && a.hopId === 'hop-ask-1' && a.decision === 'allow')).toBe(true);
  await expect(conversation.getByRole('button', { name: 'Allow once' })).toHaveCount(0);

  // Beside-composer harness launcher opens one-step popout (Short / All / Fresh (0), role, first message).
  const launcher = conversation.getByRole('group', { name: 'Add agent harness' });
  await launcher.locator('[data-harness-launcher="antigravity"]').click();
  await expect(page.getByRole('button', { name: 'Short', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'All', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fresh (0)', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Fresh (0)', exact: true }).click();
  await page.getByRole('textbox', { name: 'First message for Antigravity' }).fill('Verify the lock ordering only.');
  await page.getByRole('button', { name: 'Bring in & send' }).click();
  await expect.poll(() => actions.some((a) =>
    a.action === 'join'
    && a.agent === 'antigravity'
    && a.contextScope === 'fresh'
    && a.firstMessage === 'Verify the lock ordering only.')).toBe(true);
  await expect(activeAgents.locator('[data-agent-ring="Antigravity"]')).toBeVisible();

  // Subagent helpers bar renders collapsed inline, expands to helper rows, and opens read-only trace dialog.
  const helpersToggle = conversation.getByRole('button', { name: '2 helpers · 1 running' });
  await expect(helpersToggle).toBeVisible();
  await helpersToggle.click();
  await expect(conversation.getByText('Audit auth middleware')).toBeVisible();
  await expect(conversation.getByText('Verify relay tests')).toBeVisible();
  await page.screenshot({ path: shotPath(testInfo, 'slice4-light.png'), animations: 'disabled' });

  await conversation.getByRole('button', { name: 'Open trace for Audit auth middleware' }).click();
  const traceDialog = page.getByRole('dialog');
  await expect(traceDialog.getByText('Read-only helper trace. Questions and approvals stay in the main conversation.')).toBeVisible();
  await expect(traceDialog.getByText('Inspect src/auth.ts for token expiry edge cases.')).toBeVisible();
  await expect(traceDialog.getByText('src/auth.ts', { exact: true })).toBeVisible();
  await expect(traceDialog.getByText('Auth middleware rejects expired tokens and checks issuer claims.')).toBeVisible();
  await expect.poll(() => traceDialog.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  await page.screenshot({ path: shotPath(testInfo, 'slice4-trace-light.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(traceDialog).toHaveCount(0);

  // Remove secondary agents then the last agent -> empty-room launcher appears.
  await activeAgents.locator('[data-agent-ring="Antigravity"]').click();
  await expect(page.getByText('Subagents: not reported')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Antigravity from chat' }).last().click();
  await expect.poll(() => actions.some((a) => a.action === 'remove')).toBe(true);
  await expect(activeAgents.locator('[data-agent-ring="Antigravity"]')).toHaveCount(0);

  await activeAgents.locator('[data-agent-ring="Codex"]').click();
  await page.getByRole('button', { name: 'Remove Codex from chat' }).last().click();
  await expect(activeAgents.locator('[data-agent-ring="Codex"]')).toHaveCount(0);

  await activeAgents.locator('[data-agent-ring="Claude"]').click();
  await page.getByRole('button', { name: 'Remove Claude from chat' }).last().click();
  await expect(conversation.getByText('No agents in this room. Bring one in to keep going.')).toBeVisible();
  await assertLayoutHygiene(page);

  // Empty room should render exactly one harness launcher and preserve context options when history exists.
  const emptyLaunchers = conversation.getByRole('group', { name: 'Add agent harness' });
  await expect(emptyLaunchers).toHaveCount(1);
  await emptyLaunchers.locator('[data-harness-launcher="claude"]').click();
  await expect(page.getByRole('button', { name: 'Short', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'All', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fresh (0)', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bring into chat' })).toHaveCount(1);
  await page.keyboard.press('Escape');

  // Only treat non-aborted failures as errors (StrictMode/navigation aborts cancel in-flight fetches).
  expect(failedRequests.filter((line) => !line.includes('ERR_ABORTED')), `failed requests: ${failedRequests.join('\n')}`).toEqual([]);
  expect(consoleErrors, `console errors: ${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
});

test('multi-agent chat UI renders cleanly in dark mode', async ({ page }, testInfo) => {
  const { consoleErrors, pageErrors, failedRequests } = await setupMultiAgentMock(page, 'dark');
  await page.goto('/#/workspaces/multi/chat');

  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation.getByRole('group', { name: 'Active agents' })).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await conversation.getByRole('button', { name: '2 helpers · 1 running' }).click();
  await expect(conversation.getByText('Audit auth middleware')).toBeVisible();
  await assertLayoutHygiene(page);
  await page.screenshot({ path: shotPath(testInfo, 'slice4-dark.png'), animations: 'disabled' });

  expect(failedRequests.filter((line) => !line.includes('ERR_ABORTED')), `failed requests: ${failedRequests.join('\n')}`).toEqual([]);
  expect(consoleErrors, `console errors: ${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
});

test('choosing an editing mode for the agent without the Edit Baton takes editing over', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page, 'light');
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const codexRing = conversation.locator('[data-agent-ring="Codex"]');
  await codexRing.click();
  await expect.poll(() => actions.some((a) => a.action === 'focus' && a.participantId === 'p-codex')).toBe(true);
  await page.keyboard.press('Escape');

  await conversation.getByRole('combobox', { name: 'What Codex may do without asking' }).click();
  const fullAccess = page.getByRole('option', { name: /^Full access/ });
  await expect(fullAccess).toContainText('Claude becomes read-only');
  await fullAccess.click();
  await expect.poll(() => actions.find((a) => a.action === 'mode')).toMatchObject({
    participantId: 'p-codex', value: 'agent-full-access', passBaton: true,
  });
  await expect(codexRing.locator('[title="Holds the Edit Baton"]')).toBeVisible();
});
