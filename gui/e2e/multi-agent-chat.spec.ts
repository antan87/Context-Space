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
  { id: 'claude', name: 'Claude', installed: true },
  { id: 'codex', name: 'Codex', installed: true, permissionNote: 'Runs in workspace sandbox.' },
  { id: 'antigravity', name: 'Antigravity', installed: true, permissionNote: 'Uses your own Antigravity settings.' },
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
      current: 'acceptEdits',
      options: [
        { value: 'default', label: 'Ask before edits' },
        { value: 'acceptEdits', label: 'Accept workspace edits' },
        { value: 'bypassPermissions', label: 'Bypass permissions' },
      ],
    },
    modeName: 'Accept workspace edits',
    accessModes: { asks: 'default', edits: 'acceptEdits' },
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
        { value: 'read-only', label: 'Ask before edits' },
        { value: 'workspace-write', label: 'Accept workspace edits' },
        { value: 'agent-full-access', label: 'Full access' },
      ],
    },
    modeName: 'Ask before edits',
    accessModes: { asks: 'read-only', edits: 'workspace-write' },
    memoryTokens: 64_000,
    memorySize: 200_000,
    limitsReported: false,
    limits: null,
    commands: [
      { kind: 'command', invocation: '/compact', description: 'Compact thread context', clash: false },
    ],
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
      description: 'Explore',
      status: 'done',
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
          outputId: 'sub-act-1',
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
          outputId: 'sub-act-2',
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
      { kind: 'user', text: 'Audit the relay together: Claude takes the server, Codex the tests.' },
      { kind: 'agent', text: 'I updated `changeMode` so a permission chosen while an agent works counts from its next answer.' },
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
          message: 'Could you double-check the edge case when an agent disconnects mid-turn? This is a deliberately long approval message so we verify that the full instruction text stays inspectable before allowing the hop.\nCheck rollback, token revocation, and the permission it comes back with.',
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

async function setupMultiAgentMock(page: Page, colorScheme: 'light' | 'dark' = 'light', prepare?: (snapshot: ConversationSnapshot) => void) {
  let state = createInitialSnapshot();
  prepare?.(state);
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

  await page.route('**/api/workspace/*/conversation/agent-options/*', (route) => route.fulfill({ json: {
    model: { current: 'base', options: [{ value: 'base', label: 'Standard' }, { value: 'fast', label: 'Swift' }] },
    effort: { current: 'low', options: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
    preferred: { model: 'fast', effort: 'high' },
  } }));

  await page.route('**/api/workspace/*/conversation', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    actions.push(body);
    const room = state.room!;

    if (body.action === 'focus' && typeof body.participantId === 'string') {
      room.focusedParticipantId = body.participantId;
    } else if (body.action === 'mode' && typeof body.participantId === 'string') {
      const target = room.participants.find((p) => p.id === body.participantId);
      // Like the server: a mode chosen while the agent works waits for its next answer.
      if (target?.mode && target.status === 'working') target.nextMode = String(body.value);
      else if (target?.mode) target.mode.current = String(body.value);
    } else if (body.action === 'permission') {
      const entry = state.entries.find((item) => item.kind === 'permission' && item.requestId === body.requestId);
      if (entry?.kind === 'permission') entry.status = body.decision === 'allow' ? 'allowed' : 'denied';
      const owner = room.participants.find((p) => p.id === room.entryMeta[state.entries.indexOf(entry!)]?.participantId);
      if (body.letEdit && owner) owner.nextMode = owner.accessModes?.edits;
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
        mode: {
          current: body.canEdit ? 'acceptEdits' : 'default',
          options: [{ value: 'default', label: 'Ask before edits' }, { value: 'acceptEdits', label: 'Accept edits' }],
        },
        accessModes: { asks: 'default', edits: 'acceptEdits' },
        modeName: null,
        memoryTokens: 12_000,
        memorySize: 200_000,
        limitsReported: false,
        limits: null,
        subagentsReported: agentInfo.id !== 'antigravity',
        commands: null,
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

/** Opens an agent's card: the first press writes to it, the next one opens the card. */
async function openCard(page: Page, alias: string) {
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const icon = conversation.locator(`[data-agent-pill="${alias}"]`);
  const card = page.getByRole('dialog', { name: `About ${alias}` });
  if (await icon.getAttribute('aria-pressed') === 'false') {
    await icon.click();
    await expect(icon).toHaveAttribute('aria-pressed', 'true');
  }
  await icon.click();
  await expect(card).toBeVisible();
  return card;
}

test('multi-agent chat UI renders agent pills, popout, memory popover, handoffs, removal, and empty room cleanly', async ({ page }, testInfo) => {
  const { actions, consoleErrors, pageErrors, failedRequests } = await setupMultiAgentMock(page, 'light');
  await page.goto('/#/workspaces/multi/chat');

  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toBeVisible();

  // The agents in the message box, each with its own sign; its name says how it stands.
  const activeAgents = conversation.getByRole('group', { name: 'Message target' });
  await expect(activeAgents).toBeVisible();
  const claudePill = activeAgents.locator('[data-agent-pill="Claude"]');
  const codexPill = activeAgents.locator('[data-agent-pill="Codex"]');
  await expect(claudePill).toHaveAccessibleName(/^Claude, Can edit, memory 78%/);
  await expect(codexPill).toHaveAccessibleName(/^Codex, Asks first(,|$)/);
  // Claude and Codex never look alike: everywhere in the chat their logo stands on a tile in their own colour.
  const tiles = (agent: string) => conversation.locator(`[data-agent-sign="${agent}"]`).evaluateAll((signs) => signs.map((sign) => {
    const { width, height } = sign.getBoundingClientRect();
    return { colour: getComputedStyle(sign).backgroundColor, size: Math.min(width, height) };
  }));
  const [claudeTiles, codexTiles] = [await tiles('claude'), await tiles('codex')];
  expect(claudeTiles.length).toBeGreaterThan(3);
  expect(codexTiles.length).toBeGreaterThan(3);
  expect(new Set(claudeTiles.map((tile) => tile.colour)).size).toBe(1);
  expect(new Set(codexTiles.map((tile) => tile.colour)).size).toBe(1);
  expect(claudeTiles[0]!.colour).not.toBe(codexTiles[0]!.colour);
  expect(Math.min(...[...claudeTiles, ...codexTiles].map((tile) => tile.size))).toBeGreaterThanOrEqual(16);

  // Past message from removed agent carries muted "Left chat" attribution.
  await expect(conversation.getByText('· Left chat')).toBeVisible();

  // Pending hops bar shows Ask approval with expandable full text and paused waiting-hop details.
  await expect(conversation.getByRole('region', { name: 'Pending agent handoffs' }).getByText('ClaudetoCodex')).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Show full message' })).toBeVisible();
  await conversation.getByRole('button', { name: 'Show full message' }).click();
  await expect(conversation.getByText('Check rollback, token revocation, and the permission it comes back with.')).toBeVisible();
  await conversation.getByRole('button', { name: 'Hide full message' }).click();
  await expect(conversation.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Deny' })).toBeVisible();
  await expect(conversation.getByText('Follow-up check after the hop cap pause.')).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Continue (+3)' })).toBeVisible();

  // Close to a limit: a clock on the icon, the words in its name.
  await expect(claudePill.locator('[data-limit-notice="near"]')).toBeVisible();
  await expect(claudePill).toHaveAccessibleName(/Weekly 84%, resets in (2d|1d 23h)$/);
  // The waiting message to Claude says Claude is close to its limit; the one to Codex, which reports none, says nothing.
  const recipientLimit = conversation.locator('[data-recipient-limit]');
  await expect(recipientLimit).toHaveCount(1);
  await expect(recipientLimit.locator('[aria-hidden="true"]').last()).toHaveText(/^Claude has used 84% of its weekly limit\. Resets in (2d|1d 23h)\.$/);
  // A screen reader hears the clock time, which does not change every minute like the countdown.
  await expect(recipientLimit.locator('.sr-only')).toHaveText(/^Claude has used 84% of its weekly limit\. Resets \w{3} \d{1,2}:\d\d(\s[AP]M)?\.$/);

  // Capture clean light screenshot before opening popovers.
  await assertLayoutHygiene(page);
  await page.screenshot({ path: shotPath(testInfo, 'slice3-light.png') });

  // Codex gets its own permission; Claude keeps the one it had.
  await openCard(page, 'Codex');
  await expect.poll(() => actions.some((a) => a.action === 'focus' && a.participantId === 'p-codex')).toBe(true);
  const codexCard = page.locator('[data-slot="popover-popup"]').filter({ hasText: 'Asks you each time before it changes a file.' });
  await expect(codexCard.getByText('The other agents keep their own permission.')).toBeVisible();
  await assertInsideViewport(page, codexCard);
  await page.getByRole('combobox', { name: 'Mode for Codex' }).click();
  await expect(page.getByRole('option', { name: /^Full access/ })).toContainText('Runs commands and changes files without asking');
  await page.screenshot({ path: shotPath(testInfo, 'agent-card-light.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option')).toHaveCount(0);
  await page.getByRole('button', { name: 'Let Codex edit' }).click();
  await expect.poll(() => actions.find((a) => a.action === 'mode')).toMatchObject({ participantId: 'p-codex', value: 'workspace-write' });
  await expect(codexPill).toHaveAccessibleName(/^Codex, Can edit(,|$)/);
  await expect(claudePill).toHaveAccessibleName(/^Claude, Can edit, memory 78%/);
  await page.getByRole('button', { name: 'Let Codex ask first' }).click();
  await expect(codexPill).toHaveAccessibleName(/^Codex, Asks first(,|$)/);
  await expect(claudePill).toHaveAccessibleName(/^Claude, Can edit, memory 78%/);
  await page.keyboard.press('Escape');

  // Claude's card has its memory, with the command that frees it, and every limit one step further.
  const claudeCard = await openCard(page, 'Claude');
  await expect(claudeCard.getByRole('region', { name: "Claude's memory" })).toContainText('78% used');
  await expect(claudeCard.getByRole('button', { name: 'Free up memory (/compact)' })).toBeVisible();
  await claudeCard.getByRole('button', { name: 'Usage limits' }).click();
  await expect(claudeCard.locator('[data-usage-headline]')).toHaveText(/^Next resetin (2h|1h 5\dm)Claude: five-hour limit, /);
  await expect(claudeCard.getByText('84% used')).toBeVisible();
  await expect(claudeCard.getByText("Codex doesn't report its usage limits.")).toBeVisible();
  await assertInsideViewport(page, claudeCard);
  await page.screenshot({ path: shotPath(testInfo, 'slice3-popover-light.png'), animations: 'disabled' });
  await claudeCard.getByRole('button', { name: 'Back to Claude' }).click();
  await expect(claudeCard.getByRole('button', { name: 'Remove Claude from chat' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Continue (+3) first because real backend rejects Allow while the exchange is paused at 3/3 hops.
  await conversation.getByRole('button', { name: 'Continue (+3)' }).click();
  await expect.poll(() => actions.some((a) => a.action === 'continue-agent-talk')).toBe(true);
  await expect(conversation.getByRole('button', { name: 'Continue (+3)' })).toHaveCount(0);

  await conversation.getByRole('button', { name: 'Allow once' }).click();
  await expect.poll(() => actions.some((a) => a.action === 'hop-decision' && a.hopId === 'hop-ask-1' && a.decision === 'allow')).toBe(true);
  await expect(conversation.getByRole('button', { name: 'Allow once' })).toHaveCount(0);

  // One button beside the message box: the agents by name, then the form (files, context, role, first message).
  await conversation.getByRole('button', { name: 'Add an agent' }).click();
  const toAdd = page.getByRole('list', { name: 'Agents to add' });
  await expect(toAdd.locator('[data-harness-launcher="codex"]')).toContainText('Already here. This adds another one.');
  await expect.poll(() => toAdd.evaluate((el) => Number(getComputedStyle(el.closest('[data-slot="popover-popup"]')!).opacity))).toBe(1);
  await page.screenshot({ path: shotPath(testInfo, 'add-agent-light.png') });
  await toAdd.locator('[data-harness-launcher="antigravity"]').click();
  await expect(page.getByRole('button', { name: 'Can edit', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const form = page.locator('[data-slot="popover-popup"]').filter({ has: page.getByLabel('First message for Antigravity') });
  const model = form.getByRole('combobox', { name: 'Model', exact: true });
  const effort = form.getByRole('combobox', { name: 'Effort', exact: true });
  await expect(model).toContainText('Swift');
  await expect(effort).toContainText('High');
  await expect(form.getByText(/may use extra tokens/)).toBeVisible();
  await page.screenshot({ path: shotPath(testInfo, 'add-agent-form-light.png') });
  await page.getByRole('button', { name: 'Asks first', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Short', exact: true })).toBeVisible();
  await form.getByRole('button', { name: 'All', exact: true }).click();
  await expect(form.getByText(/Sharing all .* may use extra tokens/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fresh (0)', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Fresh (0)', exact: true }).click();
  await expect(form.getByText(/may use extra tokens/)).toHaveCount(0);
  await model.click();
  await page.getByRole('option', { name: 'Standard', exact: true }).click();
  await expect(effort).toContainText('Agent default');
  await effort.click();
  await page.getByRole('option', { name: 'Low', exact: true }).click();
  await page.getByRole('textbox', { name: 'First message for Antigravity' }).fill('Verify the lock ordering only.');
  await page.getByRole('button', { name: 'Bring in & send' }).click();
  await expect.poll(() => actions.some((a) =>
    a.action === 'join'
    && a.agent === 'antigravity'
    && a.contextScope === 'fresh'
    && a.model === 'base' && a.effort === 'low'
    && a.canEdit === false
    && a.firstMessage === 'Verify the lock ordering only.')).toBe(true);
  await expect(activeAgents.locator('[data-agent-pill="Antigravity"]')).toHaveAccessibleName(/^Antigravity, Asks first/);
  await expect(toAdd).toHaveCount(0);

  // The helpers are behind the line of the agent that started them, and each opens to its own steps beside the chat.
  const helpersLine = conversation.getByRole('button', { name: '2 helpers', exact: true });
  await expect(conversation.locator('[data-steps-line]')).toHaveText('Codex · 1 helper is still working2 helpers');
  await helpersLine.click();
  const steps = page.getByRole('region', { name: 'Steps', exact: true });
  const authRow = steps.getByRole('button', { name: /Audit auth middleware/ });
  await expect(authRow).toContainText('Explore');
  await expect(authRow).toContainText('Auth middleware rejects expired tokens and checks issuer claims.');
  await expect(steps.getByRole('button', { name: /Verify relay tests/ }).getByRole('img', { name: 'Running', exact: true })).toBeVisible();
  await assertLayoutHygiene(page);
  await page.screenshot({ path: shotPath(testInfo, 'slice4-light.png'), animations: 'disabled' });

  await authRow.click();
  await expect(steps.getByText('Task: Inspect src/auth.ts for token expiry edge cases.', { exact: true })).toBeVisible();
  await expect(steps.getByRole('region', { name: 'Answer', exact: true })).toHaveText('AnswerAuth middleware rejects expired tokens and checks issuer claims.');
  await expect(steps.getByRole('list', { name: 'Steps of Audit auth middleware', exact: true }).getByRole('listitem')).toHaveCount(1);
  await page.screenshot({ path: shotPath(testInfo, 'slice4-helper-light.png'), animations: 'disabled' });
  await helpersLine.click();
  await expect(steps).toHaveCount(0);

  // Remove secondary agents then the last agent -> empty-room launcher appears.
  await openCard(page, 'Antigravity');
  await expect(page.getByText('Subagents: not reported')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Antigravity from chat' }).last().click();
  await expect.poll(() => actions.some((a) => a.action === 'remove')).toBe(true);
  await expect(activeAgents.locator('[data-agent-pill="Antigravity"]')).toHaveCount(0);

  await openCard(page, 'Codex');
  await page.getByRole('button', { name: 'Remove Codex from chat' }).last().click();
  await expect(activeAgents.locator('[data-agent-pill="Codex"]')).toHaveCount(0);

  await openCard(page, 'Claude');
  await page.getByRole('button', { name: 'Remove Claude from chat' }).last().click();
  await expect(conversation.getByText('No agents in this room. Bring one in to keep going.')).toBeVisible();
  await assertLayoutHygiene(page);

  // Empty room should render exactly one harness launcher and preserve context options when history exists.
  const emptyLaunchers = conversation.getByRole('group', { name: 'Add an agent' });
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
  await expect(conversation.getByRole('group', { name: 'Message target' })).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await conversation.getByRole('button', { name: '2 helpers', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Steps', exact: true }).getByText('Audit auth middleware', { exact: true })).toBeVisible();
  await assertLayoutHygiene(page);
  await page.screenshot({ path: shotPath(testInfo, 'slice4-dark.png'), animations: 'disabled' });

  expect(failedRequests.filter((line) => !line.includes('ERR_ABORTED')), `failed requests: ${failedRequests.join('\n')}`).toEqual([]);
  expect(consoleErrors, `console errors: ${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
});

/** Claude builds while Codex, which asks first, wants to change a file. */
function bothWorking(snapshot: ConversationSnapshot) {
  const room = snapshot.room!;
  room.pendingHops = [];
  room.activeExchange = null;
  for (const participant of room.participants) {
    participant.status = 'working';
    participant.turnId = `turn-${participant.id}`;
  }
  snapshot.status = 'working';
  snapshot.entries.push({
    kind: 'permission', requestId: 'edit-1', status: 'waiting', operation: 'edit', detailKind: 'text',
    detail: 'src/agent/conversations.test.ts', unknown: false, allowOnce: true, scope: 'once',
  });
  room.entryMeta.push({ entryId: 'e5', participantId: 'p-codex', authorLabel: 'Codex', authorHarness: 'codex', createdAt: Date.now() });
}

test('an edit request can be allowed once or turn into a permission, while the other agent keeps editing', async ({ page }, testInfo) => {
  const { actions } = await setupMultiAgentMock(page, 'light', bothWorking);
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const codexPill = conversation.locator('[data-agent-pill="Codex"]');
  const request = conversation.getByRole('article', { name: 'Codex asks to change a file' });
  await expect(request.getByRole('button')).toHaveText(['Allow once', 'Let Codex edit', 'Deny']);
  await page.screenshot({ path: shotPath(testInfo, 'edit-request-light.png'), animations: 'disabled' });
  await request.getByRole('button', { name: 'Let Codex edit' }).click();
  await expect(conversation.getByRole('article', { name: 'Codex asked to change a file' }).getByRole('status')).toHaveText('Allowed once.');
  // One request carries both, so the permission never changes without the answer.
  expect(actions.filter((a) => a.action === 'mode' || a.action === 'permission')).toMatchObject([
    { action: 'permission', requestId: 'edit-1', decision: 'allow', letEdit: true },
  ]);
  await expect(codexPill).toHaveAccessibleName(/^Codex, Can edit next(,|$)/);
  await expect(conversation.locator('[data-agent-pill="Claude"]')).toHaveAccessibleName(/^Claude, Can edit(,|$)/);

  // It can be taken back before that answer comes, and also changed in its card while the agent works.
  const codexCard = await openCard(page, 'Codex');
  await expect(page.getByText('Can edit from its next answer.')).toBeVisible();
  await page.screenshot({ path: shotPath(testInfo, 'next-answer-light.png'), animations: 'disabled' });
  await expect(page.getByRole('button', { name: 'Let Codex ask first' })).toBeEnabled();
  const mode = codexCard.getByRole('combobox', { name: 'Mode for Codex' });
  await expect(mode).toHaveText('Accept workspace edits');
  await expect(mode).toBeEnabled();
  await expect(codexCard.getByRole('combobox', { name: 'Model for Codex' })).toBeDisabled();
});

test('a permission that cannot be changed leaves the edit request open', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page, 'light', bothWorking);
  await page.route('**/api/workspace/*/conversation', (route) => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() as { action?: string } : {};
    return body.action === 'permission' ? route.fulfill({ status: 409, json: { error: "Codex can't be set to edit without asking here." } }) : route.fallback();
  });
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const request = conversation.getByRole('article', { name: 'Codex asks to change a file' });
  await request.getByRole('button', { name: 'Let Codex edit' }).click();
  await expect(conversation.getByRole('alert')).toHaveText("Codex can't be set to edit without asking here.");
  await expect(request.getByRole('button', { name: 'Allow once' })).toBeEnabled();
  expect(actions.some((a) => a.action === 'mode')).toBe(false);
});

test('a permission is set once at a time per agent, and the other agents can be changed meanwhile', async ({ page }) => {
  await setupMultiAgentMock(page, 'light', bothWorking);
  let settle = () => {};
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  await page.route('**/api/workspace/*/conversation', async (route) => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() as { action?: string } : {};
    if (body.action === 'mode') await settled;
    return route.fallback();
  });
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await openCard(page, 'Codex');
  await page.getByRole('button', { name: 'Let Codex edit' }).last().click();
  await expect(page.getByRole('button', { name: 'Let Codex edit' }).last()).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Mode for Codex' })).toBeDisabled();
  await page.keyboard.press('Escape');
  // The card waits as well, but the edit itself can still be allowed.
  const request = conversation.getByRole('article', { name: 'Codex asks to change a file' });
  await expect(request.getByRole('button', { name: 'Let Codex edit' })).toBeDisabled();
  await expect(request.getByRole('button', { name: 'Allow once' })).toBeEnabled();
  await openCard(page, 'Claude');
  await expect(page.getByRole('button', { name: 'Let Claude ask first' })).toBeEnabled();
  await expect(page.getByRole('combobox', { name: 'Mode for Claude' })).toBeEnabled();
  settle();
  await page.keyboard.press('Escape');
  await openCard(page, 'Codex');
  await expect(page.getByRole('button', { name: 'Let Codex ask first' })).toBeEnabled();
});

test('letting an agent edit counts as a change of its permission, so a later choice cannot be overtaken', async ({ page }) => {
  await setupMultiAgentMock(page, 'light', bothWorking);
  let settle = () => {};
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  await page.route('**/api/workspace/*/conversation', async (route) => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() as { action?: string } : {};
    if (body.action === 'permission' || body.action === 'mode') await settled;
    return route.fallback();
  });
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const request = conversation.getByRole('article', { name: 'Codex asks to change a file' });
  await request.getByRole('button', { name: 'Let Codex edit' }).click();
  await openCard(page, 'Codex');
  await expect(page.getByRole('combobox', { name: 'Mode for Codex' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await openCard(page, 'Claude');
  await expect(page.getByRole('combobox', { name: 'Mode for Claude' })).toBeEnabled();
  await page.keyboard.press('Escape');
  settle();
  await expect(conversation.locator('[data-agent-pill="Codex"]')).toHaveAccessibleName(/^Codex, Can edit next(,|$)/);
});

test('a failed model lookup can be retried without losing the first message', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page);
  await page.route('**/conversation/agent-options/antigravity', route => route.fulfill({ status: 503, json: {} }));
  await page.goto('/#/workspaces/multi/chat');
  await page.getByRole('button', { name: 'Add an agent' }).click();
  await page.locator('[data-harness-launcher="antigravity"]').click();
  const draft = page.getByLabel('First message for Antigravity');
  await draft.fill('Hold this');
  await expect(page.getByRole('button', { name: 'Use defaults' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bring in & send' })).toBeDisabled();
  await draft.press('Enter');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh models' })).toBeVisible();
  await expect(draft).toHaveValue('Hold this');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(actions.some(action => action.action === 'join')).toBe(false);
});

test('an agent that finishes joining does not close the form of another one', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page, 'light');
  let settle = () => {};
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  await page.route('**/api/workspace/*/conversation', async (route) => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() as { action?: string } : {};
    if (body.action === 'join') await settled;
    return route.fallback();
  });
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await conversation.getByRole('button', { name: 'Add an agent' }).click();
  await page.locator('[data-harness-launcher="claude"]').click();
  await page.getByRole('button', { name: 'Bring into chat' }).click();
  await page.getByRole('button', { name: 'All agents' }).click();
  await page.locator('[data-harness-launcher="codex"]').click();
  const message = page.getByRole('textbox', { name: 'First message for Codex' });
  await message.fill('Keep this');
  settle();
  await expect.poll(() => actions.some((a) => a.action === 'join' && a.agent === 'claude')).toBe(true);
  await expect(conversation.locator('[data-agent-pill]')).toHaveCount(3);
  await expect(message).toHaveValue('Keep this');
});

/** Three agents that are free, with Codex at its limit when asked for. */
function threeAgents(snapshot: ConversationSnapshot, codexAtLimit = false) {
  const room = snapshot.room!;
  room.pendingHops = [];
  room.activeExchange = null;
  const [claude, codex] = room.participants;
  Object.assign(claude!, { status: 'ready', limits: null });
  Object.assign(codex!, { status: 'ready', limitsReported: true });
  if (codexAtLimit) {
    const resetsAt = Date.now() + 2 * 3_600_000;
    codex!.limits = { status: 'reached', resetsAt, reportedAt: Date.now(), windows: [{ label: 'Five-hour limit', usedPercent: 100, status: 'reached', resetsAt }] };
  }
  room.participants.push({ ...claude!, id: 'p-agy', alias: 'Antigravity', agent: 'antigravity', agentName: 'Antigravity' });
}

test('a message can go to some agents, chosen with the icons, the menu or the keyboard', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page, 'light', (snapshot) => threeAgents(snapshot));
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const box = conversation.getByRole('textbox', { name: 'Message', exact: true });
  const icon = (alias: string) => conversation.locator(`[data-agent-pill="${alias}"]`);
  await expect(box).toHaveAttribute('placeholder', 'Write to Claude');

  await icon('Antigravity').hover();
  await conversation.getByRole('button', { name: 'Also write to Antigravity' }).click();
  await expect(box).toHaveAttribute('placeholder', 'Write to Claude and Antigravity');
  await expect(icon('Codex')).toHaveAttribute('aria-pressed', 'false');
  await box.fill('Compare your answers');
  await box.press('Enter');
  await expect.poll(() => actions.find((a) => a.action === 'send')).toMatchObject({ targetParticipantIds: ['p-claude', 'p-agy'], turnMode: 'turns' });

  // The menu ticks the same agents, and the last one cannot be left out.
  await conversation.getByRole('button', { name: 'Who gets this message: 2 agents' }).click();
  const menu = page.getByRole('dialog', { name: 'Who gets this message' });
  await expect(menu.getByRole('checkbox', { name: 'Write to Antigravity' })).toBeChecked();
  await menu.getByRole('checkbox', { name: 'Write to Codex' }).click();
  await expect(box).toHaveAttribute('placeholder', 'Write to all agents');
  await menu.getByRole('checkbox', { name: 'Write to Claude' }).click();
  await menu.getByRole('checkbox', { name: 'Write to Codex' }).click();
  await expect(box).toHaveAttribute('placeholder', 'Write to Antigravity');
  await expect(menu.getByRole('checkbox', { name: 'Write to Antigravity' })).toBeDisabled();
  await page.keyboard.press('Escape');

  await icon('Codex').click({ modifiers: ['Control'] });
  await expect(box).toHaveAttribute('placeholder', 'Write to Codex and Antigravity');
  await icon('Claude').click();
  await expect(box).toHaveAttribute('placeholder', 'Write to Claude');

  // Names typed with @ count first; choosing with the icons after that turns them into plain words.
  await box.fill('@Codex look at this');
  await expect(icon('Codex')).toHaveAttribute('aria-pressed', 'true');
  await icon('Antigravity').click();
  await expect(box).toHaveValue('Codex look at this');
  await expect(icon('Codex')).toHaveAttribute('aria-pressed', 'false');
});

test('an agent at its limit drops out while others can answer, and stays when it is chosen on purpose', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page, 'light', (snapshot) => threeAgents(snapshot, true));
  await page.clock.install();
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const box = conversation.getByRole('textbox', { name: 'Message', exact: true });
  const note = conversation.getByRole('group', { name: 'Usage limit' });
  await expect(note).toContainText(/^Codex hit its limit\. It resets at /);

  await conversation.getByRole('button', { name: 'Who gets this message' }).click();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(box).toHaveAttribute('placeholder', 'Write to Claude and Antigravity');
  await expect(note).toContainText(/^Codex hit its limit, so this goes to Claude and Antigravity\. It joins again at /);
  await expect(conversation.locator('[data-agent-pill="Codex"]')).toHaveAccessibleName(/left out until its limit resets$/);
  await box.fill('Go on');
  await box.press('Enter');
  await expect.poll(() => actions.find((a) => a.action === 'send')).toMatchObject({ targetParticipantIds: ['p-claude', 'p-agy'] });

  // Said once: put away, only the clock on the icon is left.
  await note.getByRole('button', { name: 'Got it' }).click();
  await expect(note).toHaveCount(0);
  await expect(conversation.locator('[data-agent-pill="Codex"] [data-limit-notice="reached"]')).toBeVisible();

  // The limit resets: it is back without a press.
  await page.clock.fastForward('02:01:00');
  await expect(box).toHaveAttribute('placeholder', 'Write to all agents');
  await expect(conversation.locator('[data-limit-notice]')).toHaveCount(0);
});

test('an agent at its limit gets the message when the person adds it anyway, once the limit resets', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page, 'light', (snapshot) => threeAgents(snapshot, true));
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const box = conversation.getByRole('textbox', { name: 'Message', exact: true });
  await conversation.locator('[data-agent-pill="Codex"]').click({ modifiers: ['Control'] });
  await expect(box).toHaveAttribute('placeholder', 'Write to Claude and Codex');
  // Claude gets it now and Codex later: the app sorts that out from one request.
  await box.fill('Both of you');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => actions.find((a) => a.action === 'queue')).toMatchObject({ afterReset: true, targetParticipantIds: ['p-claude', 'p-codex'] });
  await conversation.locator('[data-agent-pill="Codex"]').click();
  await expect(box).toHaveAttribute('placeholder', 'Write to Codex');
  await expect(conversation.getByRole('group', { name: 'Usage limit' })).toContainText(/^Codex hit its limit\. What you send waits until /);
  await expect(conversation.getByRole('button', { name: /^Send at \S/ })).toBeVisible();
});

test('a split message to a working agent and one at its limit shows Queue instead of Send', async ({ page }) => {
  const { actions } = await setupMultiAgentMock(page, 'light', (snapshot) => {
    threeAgents(snapshot, true);
    snapshot.room!.participants[0]!.status = 'working';
  });
  await page.goto('/#/workspaces/multi/chat');
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const box = conversation.getByRole('textbox', { name: 'Message', exact: true });
  await conversation.locator('[data-agent-pill="Codex"]').click({ modifiers: ['Control'] });
  await expect(box).toHaveAttribute('placeholder', 'Write to Claude and Codex');
  await box.fill('Wait for both');
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  await conversation.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(box).toHaveValue('');
  await expect.poll(() => actions.find((a) => a.action === 'queue')).toMatchObject({ afterReset: true, targetParticipantIds: ['p-claude', 'p-codex'] });
});

test('two agents stand side by side in the narrow panel', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await setupMultiAgentMock(page, 'light', bothWorking);
  await page.goto('/#/workspaces/multi/chat');
  const pills = page.getByRole('group', { name: 'Message target' }).locator('[data-agent-pill]');
  await expect(pills).toHaveCount(2);
  const [first, second] = [await pills.nth(0).boundingBox(), await pills.nth(1).boundingBox()];
  expect(second!.y).toBe(first!.y);
  await assertLayoutHygiene(page);
  await page.screenshot({ path: shotPath(testInfo, 'two-agents-420.png'), animations: 'disabled' });
});

for (const size of [{ width: 1280, height: 800 }, { width: 1100, height: 700 }, { width: 420, height: 800 }]) {
  test(`three agents fit the message box at ${size.width}x${size.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(size);
    await setupMultiAgentMock(page, 'dark', (snapshot) => {
      bothWorking(snapshot);
      const [claude] = snapshot.room!.participants;
      snapshot.room!.participants.push({ ...claude!, id: 'p-agy', alias: 'Antigravity', agent: 'antigravity', agentName: 'Antigravity', status: 'ready', turnId: undefined });
    });
    await page.goto('/#/workspaces/multi/chat');
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    const pills = conversation.locator('[data-agent-pill]');
    await expect(pills).toHaveCount(3);
    const rows = new Set<number>();
    for (const pill of await pills.all()) {
      await assertInsideViewport(page, pill);
      rows.add((await pill.boundingBox())!.y);
    }
    expect(rows.size).toBe(1);
    await assertLayoutHygiene(page);
    await page.screenshot({ path: shotPath(testInfo, `three-agents-${size.width}.png`), animations: 'disabled' });
  });
}
