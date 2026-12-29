import type { Page } from '@playwright/test';
import type { ConversationSnapshot } from '../../src/agent/conversation-types.js';
import { FIT_SCRIPT } from '../../src/http/view-routes.js';
import { expect, test } from './fixtures';
import { planFile } from './planData';

const VIEW_TOKEN = 'tok_1234567890abcdef1234567890abcdef';
const MODIFIED_AT = '2026-12-20T12:00:00.000Z';

const DEMO_WORKSPACE = {
  id: 'demo',
  branchName: 'demo',
  name: 'Wireframes and Browser',
  description: 'Interactive HTML artifacts, browser, pins, and video',
  mode: 'worktree',
  repos: ['/example/NexusFlow'],
  assistants: [],
  workspacePath: '/example/workspaces/demo',
  createdAt: '2026-12-01T00:00:00.000Z',
};

const WIREFRAME_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Checkout Wireframe</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; padding: 24px; background: #fff; color: #111827; }
    .hero { border: 1px solid #d1d5db; border-radius: 10px; padding: 20px; max-width: 680px; }
    button { background: #0966d3; color: #fff; border: 0; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <main class="hero">
    <h1 id="hero-title">Checkout Flow v2</h1>
    <p>Previewing interactive HTML artifacts inside ContextSpace.</p>
    <button id="hero-cta" type="button">Approve wireframe</button>
  </main>
</body>
</html>`;

function injectFitScript(html: string): string {
  return html.replace(/<head([^>]*)>/i, `<head$1><script>${FIT_SCRIPT}</script>`);
}

function createChatSnapshot(): ConversationSnapshot {
  return {
    id: 'conv-demo',
    agent: 'claude',
    agentName: 'Claude',
    status: 'ready',
    entries: [{ kind: 'agent', text: 'Ready to review wireframes and videos.' }],
    commands: [],
    model: null,
    effort: null,
    modeName: null,
    mode: null,
    memoryTokens: null,
    room: {
      participants: [
        {
          id: 'p-claude',
          alias: 'Claude',
          agent: 'claude',
          agentName: 'Claude',
          status: 'ready',
          role: 'builder',
          contextScope: 'all',
          model: null,
          effort: null,
          modeName: null,
          mode: null,
          memoryTokens: null,
          commands: [],
        },
      ],
      leftParticipants: [],
      focusedParticipantId: 'p-claude',
      agentTalkMode: 'auto',
      turnMode: 'turns',
      activeExchange: null,
      pendingHops: [],
      entryMeta: [{ participantId: 'p-claude' }],
    },
  };
}

function buildCatalog() {
  return {
    items: [
      {
        path: 'design/wireframe.html',
        name: 'wireframe.html',
        folder: 'design',
        kind: 'html',
        size: WIREFRAME_HTML.length,
        modifiedAt: MODIFIED_AT,
        title: 'Checkout Wireframe',
        excerpt: 'Interactive checkout wireframe preview.',
        evidence: false,
      },
      {
        path: 'demos/demo.webm',
        name: 'demo.webm',
        folder: 'demos',
        kind: 'video',
        size: 16_384,
        modifiedAt: MODIFIED_AT,
        title: 'Onboarding Demo',
        excerpt: '',
        evidence: false,
      },
    ],
    folders: [
      {
        path: 'design',
        name: 'design',
        parent: '',
        evidence: false,
        summary: 'Wireframes and mockups',
        folderCount: 0,
        docCount: 1,
        pictureCount: 0,
        evidenceCount: 0,
      },
      {
        path: 'demos',
        name: 'demos',
        parent: '',
        evidence: false,
        summary: 'Demo videos',
        folderCount: 0,
        docCount: 1,
        pictureCount: 0,
        evidenceCount: 0,
      },
    ],
    recent: ['design/wireframe.html', 'demos/demo.webm'],
  };
}

async function setupWorkspaceRoutes(page: Page, videoBytes?: Buffer) {
  const snapshot = createChatSnapshot();
  await page.route('**/api/workspace/demo/plan', (route) => route.fulfill({ json: planFile() }));
  await page.route('**/api/workspace/demo/conversation', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify(snapshot)}\n\n`,
    }),
  );
  await page.route('**/api/workspace/demo/conversation/summary', (route) => route.fulfill({ json: null }));
  await page.route('**/api/workspace/demo/documents/catalog', (route) => route.fulfill({ json: buildCatalog() }));
  await page.route('**/api/workspace/demo/documents/drafts', (route) =>
    route.fulfill({ json: { drafts: [], retiredRevisions: {} } }),
  );
  await page.route('**/api/workspace/demo/documents/repo-search?*', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/workspace/demo/documents/repo-recent', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/workspace/demo/services', (route) =>
    route.fulfill({
      json: {
        services: [{ name: 'web', port: 5173, command: 'npm run dev' }],
        orchestrationTools: [],
        runningState: [
          {
            name: 'web',
            pid: 4321,
            config: { name: 'web', port: 5173, command: 'npm run dev' },
            startedAt: MODIFIED_AT,
          },
        ],
        runningOrchestrators: [],
      },
    }),
  );
  await page.route('**/api/workspace/demo/documents/preview?*', (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    if (name === 'design/wireframe.html') {
      return route.fulfill({
        json: {
          name,
          title: 'Checkout Wireframe',
          kind: 'html',
          size: WIREFRAME_HTML.length,
          modifiedAt: MODIFIED_AT,
          content: WIREFRAME_HTML,
          editable: true,
        },
      });
    }
    if (name === 'demos/demo.webm') {
      return route.fulfill({
        json: {
          name,
          title: 'Onboarding Demo',
          kind: 'video',
          size: videoBytes?.length ?? 1024,
          modifiedAt: MODIFIED_AT,
          editable: false,
          readOnlyReason: 'Only text, markdown, and HTML documents can be edited directly.',
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: 'Not found' } });
  });
  await page.route('**/api/workspace/demo/documents/view-link', async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as { name?: string };
    const name = body.name ?? '';
    return route.fulfill({
      json: {
        token: VIEW_TOKEN,
        url: `/view/${VIEW_TOKEN}/${name}`,
        scope: '',
      },
    });
  });
  await page.route(`**/view/${VIEW_TOKEN}/design/wireframe.html*`, (route) => {
    const isFrame = new URL(route.request().url()).searchParams.get('frame') === '1';
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: isFrame ? injectFitScript(WIREFRAME_HTML) : WIREFRAME_HTML,
    });
  });
  await page.route(`**/view/${VIEW_TOKEN}/demos/demo.webm*`, (route) => {
    const bytes = videoBytes ?? Buffer.alloc(0);
    const rangeHeader = route.request().headers()['range'];
    if (rangeHeader && bytes.length > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      const start = match?.[1] ? Number(match[1]) : 0;
      const end = match?.[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
      const slice = bytes.subarray(start, end + 1);
      return route.fulfill({
        status: 206,
        contentType: 'video/webm',
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
          'Content-Length': String(slice.length),
        },
        body: slice,
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'video/webm',
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Length': String(bytes.length),
      },
      body: bytes,
    });
  });
}

async function generateWebmClip(page: Page): Promise<Buffer | null> {
  const base64 = await page.evaluate(async () => {
    if (typeof MediaRecorder === 'undefined') return null;
    const mimeType = ['video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    if (!mimeType) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof canvas.captureStream !== 'function') return null;
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    const done = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    });
    recorder.start();
    for (let i = 0; i < 8; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? '#111827' : '#0966d3';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(`Frame ${i + 1}`, 24, 96);
      await new Promise((r) => setTimeout(r, 60));
    }
    recorder.stop();
    const blob = await done;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
    return btoa(binary);
  });
  return base64 ? Buffer.from(base64, 'base64') : null;
}

test.use({
  workspacesData: [[DEMO_WORKSPACE], { option: true }],
  viewport: { width: 1280, height: 800 },
  sidebarDocked: true,
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    try {
      localStorage.setItem('contextspace_chat_layout_v1', JSON.stringify({ hidden: false, percent: 45 }));
    } catch { /* ignore */ }
  });
});

test('renders HTML wireframe thumbnail, WireframeToolbar viewports, and sends element annotations to Chat', async ({ page }) => {
  await setupWorkspaceRoutes(page);
  await page.goto('/#/workspaces/demo/documents');

  const card = page.locator('button[data-doc-path="design/wireframe.html"]').first();
  await expect(card).toBeVisible();
  await expect(card.locator('[data-html-thumbnail]')).toBeVisible();

  await card.click();

  const toolbar = page.getByRole('toolbar', { name: 'Wireframe controls' });
  await expect(toolbar).toBeVisible();
  await expect(page.locator('[data-wireframe-stage]')).toHaveAttribute('data-viewport', 'fit');

  await toolbar.getByRole('button', { name: 'Mobile', exact: true }).click();
  await expect(page.locator('[data-wireframe-stage]')).toHaveAttribute('data-viewport', 'mobile');

  await toolbar.getByRole('button', { name: 'Fit', exact: true }).click();
  await expect(page.locator('[data-wireframe-stage]')).toHaveAttribute('data-viewport', 'fit');

  const previewFrame = page.frameLocator('iframe[title="Preview of design/wireframe.html"]');
  await expect(previewFrame.locator('#hero-cta')).toBeVisible();

  await toolbar.getByRole('button', { name: 'Annotate', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Annotate', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await previewFrame.locator('#hero-cta').click();

  const annotationBar = page.getByTestId('wireframe-annotation-bar');
  await expect(annotationBar).toBeVisible();
  await annotationBar.getByLabel('Annotation feedback').fill('Make this CTA secondary outline');
  await annotationBar.getByRole('button', { name: 'Send to chat' }).click();

  const composer = page.locator('[data-conversation-composer]');
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue(/#hero-cta/);
  await expect(composer).toHaveValue(/Make this CTA secondary outline/);
});

test('opens in-app Browser panel, navigates start page and URL bar, toggles viewports, and cites URL to Chat', async ({ page }) => {
  await setupWorkspaceRoutes(page);
  await page.goto('/#/workspaces/demo/documents');

  const browserLink = page.getByRole('navigation', { name: 'This work', exact: true }).getByRole('link', { name: /^Browser/ });
  await browserLink.click();
  await expect(page).toHaveURL(/#\/workspaces\/demo\/browser$/);

  await expect(page.getByRole('heading', { name: 'In-app Browser' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Workspace services' }).or(page.locator('section[aria-label="Workspace services"]'))).toContainText(':5173');

  const address = page.getByLabel('Address');
  await address.fill('5173');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(address).toHaveValue('http://localhost:5173/');

  const toolbar = page.getByRole('toolbar', { name: 'Browser controls' });
  await toolbar.getByRole('button', { name: '390', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: '390', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await toolbar.getByRole('button', { name: 'Send current URL to chat' }).click();
  await expect(page.locator('[data-conversation-composer]')).toHaveValue(/http:\/\/localhost:5173\//);

  await toolbar.getByRole('button', { name: 'Start page' }).click();
  await expect(page.getByRole('heading', { name: 'In-app Browser' })).toBeVisible();
});

test('keeps Workspace Header at <= 45px with Option 1 pins, cite to Chat, switch, and +N overflow', async ({ page }) => {
  await setupWorkspaceRoutes(page);
  await page.goto('/#/workspaces/demo/documents');

  const header = page.locator('header').filter({ has: page.locator('[data-header-pins]') });
  await expect(header).toBeVisible();
  const initialBox = await header.boundingBox();
  expect(initialBox).not.toBeNull();
  expect(initialBox!.height).toBeLessThanOrEqual(45);

  await page.getByTestId('header-pins-add').click();
  await page.getByLabel('Custom localhost port or URL').fill('5173');
  await page.getByRole('dialog').or(page.locator('[data-slot="popover-popup"]')).getByRole('button', { name: 'Pin', exact: true }).first().click();

  await page.getByLabel('Filter workspace artifacts to pin').fill('wireframe');
  await page.getByRole('button', { name: /wireframe\.html/ }).click();
  await page.keyboard.press('Escape');

  const withPinsBox = await header.boundingBox();
  expect(withPinsBox).not.toBeNull();
  expect(withPinsBox!.height).toBeLessThanOrEqual(45);

  const sessionGroup = header.getByRole('group', { name: ':5173' });
  await expect(sessionGroup).toBeVisible();
  await sessionGroup.hover();
  await header.getByRole('button', { name: 'Cite :5173 in chat' }).click();
  await expect(page.locator('[data-conversation-composer]')).toHaveValue(/http:\/\/localhost:5173\//);

  await sessionGroup.getByRole('button', { name: ':5173', exact: true }).click();
  await expect(page).toHaveURL(/#\/workspaces\/demo\/browser$/);

  // Seed 10 pins and confirm single-row header with +N overflow popover
  await page.evaluate(() => {
    const pins = Array.from({ length: 10 }, (_, idx) => ({
      id: `pin-${idx}`,
      kind: 'session',
      url: `http://localhost:${5170 + idx}/`,
      label: `:${5170 + idx}`,
      createdAt: '2026-12-20T12:00:00.000Z',
    }));
    localStorage.setItem('ctxspace_workspace_pins_v1', JSON.stringify({ demo: pins }));
  });
  await page.reload();

  const overflowHeaderBox = await header.boundingBox();
  expect(overflowHeaderBox).not.toBeNull();
  expect(overflowHeaderBox!.height).toBeLessThanOrEqual(45);

  const overflowBtn = page.getByTestId('header-pins-overflow');
  await expect(overflowBtn).toBeVisible();
  await overflowBtn.click();
  await expect(page.getByText(/pinned items/i)).toBeVisible();
  await page.getByRole('button', { name: 'Unpin :5179' }).click();
  await expect(page.getByRole('button', { name: 'Unpin :5179' })).toHaveCount(0);
});

test('reviews video without stacked headers, uses transport controls, and sends timestamp comments to Chat', async ({ page }) => {
  await page.goto('about:blank');
  const videoBytes = await generateWebmClip(page);
  expect(videoBytes).not.toBeNull();
  expect(videoBytes!.length).toBeGreaterThan(200);

  await setupWorkspaceRoutes(page, videoBytes!);
  await page.goto('/#/workspaces/demo/documents');

  await page.locator('button[data-doc-path="demos/demo.webm"]').first().click();

  const reviewer = page.locator('[data-video-reviewer]');
  await expect(reviewer).toBeVisible();
  await expect(reviewer.locator('header')).toHaveCount(0);

  const video = reviewer.locator('video');
  await expect(video).toHaveAttribute('src', new RegExp(`/view/${VIEW_TOKEN}/demos/demo\\.webm`));

  await reviewer.getByRole('button', { name: 'Step forward 1 frame' }).click();
  await expect(reviewer.locator('[data-video-timecode]')).toContainText('00:00.0');

  const loopBtn = reviewer.getByRole('button', { name: 'Loop video' });
  await loopBtn.click();
  await expect(loopBtn).toHaveAttribute('aria-pressed', 'true');

  await reviewer.getByLabel('Playback speed').selectOption('1.5');
  expect(await video.evaluate((el) => (el as HTMLVideoElement).playbackRate)).toBe(1.5);

  await reviewer.getByRole('button', { name: /^Comment at / }).click();
  const commentForm = reviewer.locator('[data-video-comment-form]');
  await expect(commentForm).toBeVisible();
  await commentForm.getByLabel('Timestamp comment').fill('Slow down the intro fade');
  await commentForm.getByRole('button', { name: 'Send to chat' }).click();

  await expect(reviewer.getByLabel('Timestamp pins').locator('button')).toHaveCount(1);
  await expect(page.locator('[data-conversation-composer]')).toHaveValue(/Regarding `demos\/demo\.webm` @ `00:00\.0`: Slow down the intro fade/);
});

test('desktop browser clips native view bounds inside stage and ignores stale loading replies in both arrival orders', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    type State = {
      workspaceId: string;
      url: string;
      title: string;
      canGoBack: boolean;
      canGoForward: boolean;
      loading: boolean;
      devToolsOpen: boolean;
      error: string | null;
      seq: number;
    };
    const listeners = new Set<(state: State) => void>();
    const boundsCalls: Array<{ workspaceId: string; bounds: { x: number; y: number; width: number; height: number; viewportWidth?: number | null }; visible: boolean }> = [];
    let current: State = {
      workspaceId: 'demo',
      url: '',
      title: '',
      canGoBack: false,
      canGoForward: false,
      loading: false,
      devToolsOpen: false,
      error: null,
      seq: 0,
    };
    let seq = 0;
    let navCount = 0;
    const emit = (next: Partial<State>) => {
      seq += 1;
      current = { ...current, ...next, seq };
      for (const listener of listeners) listener({ ...current });
      return { ...current };
    };
    (window as unknown as Record<string, unknown>).__browserBoundsCalls = boundsCalls;
    (window as unknown as Record<string, unknown>).contextspaceBridge = {
      getServerPort: async () => 43123,
      browser: {
        navigate: async (workspaceId: string, url: string) => {
          navCount += 1;
          current = { ...current, workspaceId };
          if (navCount === 1) {
            // Stale-reply race: navigate captures loading=true, then did-stop-loading fires
            // before the IPC promise resolves with the stale loading=true snapshot.
            const stale = emit({ url, title: 'Fast Page 1', loading: true, error: null });
            emit({ url, title: 'Fast Page 1', loading: false, error: null });
            await new Promise((resolve) => setTimeout(resolve, 60));
            return { ok: true, state: stale };
          }
          // Normal arrival order: navigate resolves before did-stop-loading emits.
          const started = emit({ url, title: 'Fast Page 2', loading: true, error: null });
          setTimeout(() => emit({ url, title: 'Fast Page 2', loading: false, error: null }), 40);
          return { ok: true, state: started };
        },
        setBounds: async (workspaceId: string, bounds: { x: number; y: number; width: number; height: number; viewportWidth?: number | null }, visible: boolean) => {
          boundsCalls.push({ workspaceId, bounds, visible });
          return true;
        },
        back: async () => true,
        forward: async () => true,
        reload: async () => true,
        stop: async () => { emit({ loading: false }); return true; },
        toggleDevTools: async () => true,
        getState: async () => ({ ...current }),
        destroy: async () => true,
        onState: (listener: (state: State) => void) => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      },
    };
  });

  await setupWorkspaceRoutes(page);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/#/workspaces/demo/browser');

  const toolbar = page.getByRole('toolbar', { name: 'Browser controls' });
  const address = toolbar.getByLabel('Address');

  // Arrival order 1: stale loading=true reply arrives AFTER loading=false push event
  await address.fill('5173');
  await toolbar.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Stop loading', exact: true })).toHaveCount(0);

  // Wait past the 60ms stale reply window and confirm Reload stays shown
  await page.waitForTimeout(120);
  await expect(toolbar.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Stop loading', exact: true })).toHaveCount(0);

  // Arrival order 2: normal order (loading=true reply before loading=false push event)
  await address.fill('http://localhost:5173/second');
  await toolbar.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Stop loading', exact: true })).toHaveCount(0);

  // Check clipped bounds and viewportWidth across Fill, 390, 768, 1280, and short window (1200x480)
  const stage = page.locator('[data-browser-stage]');
  const checkBounds = async (expectedViewportWidth: number | null) => {
    await expect.poll(async () => {
      return page.evaluate((vp) => {
        const calls = (window as unknown as { __browserBoundsCalls: Array<{ visible: boolean; bounds: { x: number; y: number; width: number; height: number; viewportWidth?: number | null } }> }).__browserBoundsCalls;
        for (let i = calls.length - 1; i >= 0; i -= 1) {
          if (calls[i]!.visible && calls[i]!.bounds.viewportWidth === vp) return calls[i]!.bounds;
        }
        return null;
      }, expectedViewportWidth);
    }).not.toBeNull();
    const result = await page.evaluate((vp) => {
      const el = document.querySelector('[data-browser-stage]')!;
      const rect = el.getBoundingClientRect();
      const calls = (window as unknown as { __browserBoundsCalls: Array<{ visible: boolean; bounds: { x: number; y: number; width: number; height: number; viewportWidth?: number | null } }> }).__browserBoundsCalls;
      const last = [...calls].reverse().find((c) => c.visible && c.bounds.viewportWidth === vp)!;
      return { rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, bounds: last.bounds };
    }, expectedViewportWidth);
    expect(result.bounds.x).toBeGreaterThanOrEqual(Math.floor(result.rect.left));
    expect(result.bounds.y).toBeGreaterThanOrEqual(Math.floor(result.rect.top));
    expect(result.bounds.x + result.bounds.width).toBeLessThanOrEqual(Math.ceil(result.rect.right));
    expect(result.bounds.y + result.bounds.height).toBeLessThanOrEqual(Math.ceil(result.rect.bottom));
    expect(result.bounds.viewportWidth).toBe(expectedViewportWidth);
  };

  await expect(stage).toBeVisible();
  await checkBounds(null);

  await toolbar.getByRole('button', { name: '390', exact: true }).click();
  await checkBounds(390);

  await toolbar.getByRole('button', { name: '768', exact: true }).click();
  await checkBounds(768);

  await toolbar.getByRole('button', { name: '1280', exact: true }).click();
  await checkBounds(1280);

  await page.setViewportSize({ width: 1200, height: 480 });
  await page.evaluate(() => {
    const calls = (window as unknown as { __browserBoundsCalls: unknown[] }).__browserBoundsCalls;
    calls.length = 0;
  });
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await checkBounds(1280);
});

test('desktop browser stays on the start page when it is chosen while a page is loading', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const listeners = new Set<(state: ContextSpaceDesktopBrowserState) => void>();
    let current: ContextSpaceDesktopBrowserState = {
      workspaceId: 'demo', url: '', title: '', canGoBack: false, canGoForward: false,
      loading: false, devToolsOpen: false, error: null, seq: 0,
    };
    let finishLoad = () => {};
    const emit = (next: Partial<ContextSpaceDesktopBrowserState>) => {
      current = { ...current, ...next, seq: (current.seq ?? 0) + 1 };
      for (const listener of listeners) listener({ ...current });
    };
    Object.assign(window, {
      __emitBrowserState: emit,
      contextspaceBridge: {
        getServerPort: async () => 43123,
        browser: {
          navigate: async (_workspaceId: string, url: string) => {
            emit({ url, title: 'Slow page', loading: true });
            await new Promise<void>((resolve) => { finishLoad = resolve; });
            return { ok: true, aborted: true, state: { ...current } };
          },
          // Electron reports the page's own URL again when a load is stopped.
          stop: async () => { emit({ loading: false }); finishLoad(); return true; },
          setBounds: async () => true,
          back: async () => true,
          forward: async () => true,
          reload: async () => true,
          toggleDevTools: async () => true,
          getState: async () => ({ ...current }),
          destroy: async () => true,
          onState: (listener: (state: ContextSpaceDesktopBrowserState) => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
          },
        },
      },
    });
  });

  await setupWorkspaceRoutes(page);
  await page.goto('/#/workspaces/demo/browser');
  const toolbar = page.getByRole('toolbar', { name: 'Browser controls' });
  const address = toolbar.getByLabel('Address');
  const stage = page.locator('[data-browser-stage]');

  await address.fill('5173');
  await toolbar.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Stop loading', exact: true })).toBeVisible();
  await expect(stage).toBeVisible();

  await toolbar.getByRole('button', { name: 'Start page', exact: true }).click();
  // A page left in the background can still change its title.
  await page.evaluate(() => {
    (window as unknown as { __emitBrowserState: (next: { title: string }) => void }).__emitBrowserState({ title: 'Late title' });
  });
  await page.waitForTimeout(100);
  await expect(stage).toHaveCount(0);
  await expect(address).toHaveValue('');

  // The start page must not block the next page from opening.
  await address.fill('5174');
  await toolbar.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(stage).toBeVisible();
  await expect(address).toHaveValue(/5174/);
});
