import { openAllWork, openGlobalMenu } from './workspaceMenu';
import { test, expect, type Page } from './fixtures';

async function mockCompletedCreationStream(page: Page) {
  await page.addInitScript(() => {
    class MockEventSource {
      url: string;
      listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
      onerror: ((e: Event) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        setTimeout(() => {
          const jobId = decodeURIComponent(url.split('/').pop() ?? 'created-workspace');
          const eventPayload = {
            status: 'completed',
            progress: 100,
            workspacePath: `C:\\mock-dev\\workspaces\\${jobId}`,
            feature: { id: jobId },
            steps: [
              { id: 'workspace', name: 'Create workspace', status: 'completed', message: 'Done' },
              { id: 'analysis', name: 'Analyze repositories', status: 'completed', message: 'Done' },
              { id: 'context', name: 'Generate AI context', status: 'completed', message: 'Done' },
            ],
          };
          const progressEvent = new MessageEvent('progress', { data: JSON.stringify(eventPayload) });
          this.listeners.progress?.forEach((cb) => cb(progressEvent));
        }, 50);
      }

      addEventListener(type: string, cb: (e: MessageEvent) => void) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(cb);
      }

      close() {}
    }

    (window as any).EventSource = MockEventSource;
  });
}

async function mockRunningCreationStream(page: Page) {
  await page.addInitScript(() => {
    class MockEventSource {
      url: string;
      listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
      onerror: ((e: Event) => void) | null = null;
      closed = false;

      constructor(url: string) {
        this.url = url;
        setTimeout(() => {
          if (this.closed) return;
          const eventPayload = {
            status: 'running',
            progress: 17,
            steps: [
              { id: 'workspace', name: 'Register Workspace', status: 'running', message: 'Registering workspace...' },
              { id: 'analysis', name: 'Analyze Repositories', status: 'pending', message: 'Waiting...' },
              { id: 'context', name: 'Generate AI Context Files', status: 'pending', message: 'Waiting...' },
            ],
          };
          const progressEvent = new MessageEvent('progress', { data: JSON.stringify(eventPayload) });
          this.listeners.progress?.forEach((cb) => cb(progressEvent));
        }, 500);
      }

      addEventListener(type: string, cb: (e: MessageEvent) => void) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(cb);
      }

      close() {
        this.closed = true;
      }
    }

    (window as any).EventSource = MockEventSource;
  });
}

async function mockFailedCreationReplay(page: Page) {
  await page.addInitScript(() => {
    class MockEventSource {
      url: string;
      listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
      onerror: ((e: Event) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        setTimeout(() => {
          const eventPayload = {
            status: 'failed',
            error: 'Workspace setup could not be resumed.',
            steps: [
              { id: 'workspace', name: 'Register Workspace', status: 'failed', message: 'Workspace setup could not be resumed.' },
            ],
          };
          const progressEvent = new MessageEvent('progress', { data: JSON.stringify(eventPayload) });
          this.listeners.progress?.forEach((cb) => cb(progressEvent));
        }, 0);
      }

      addEventListener(type: string, cb: (e: MessageEvent) => void) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(cb);
      }

      close() {}
    }

    (window as any).EventSource = MockEventSource;
  });
}

async function mockStaleCreationStream(page: Page) {
  await page.addInitScript(() => {
    class MockEventSource {
      url: string;
      listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
      onerror: ((e: Event) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        const jobId = decodeURIComponent(url.split('/').pop() ?? 'unknown');
        const eventPayload = jobId === 'first-job'
          ? {
              status: 'completed',
              workspacePath: 'C:\\mock-dev\\workspaces\\first-job',
              feature: { id: 'first-job' },
              steps: [{ id: 'workspace', name: 'First job', status: 'completed', message: 'Done' }],
            }
          : {
              status: 'running',
              steps: [{ id: 'workspace', name: 'Second job', status: 'running', message: 'Still working' }],
            };
        setTimeout(() => {
          const progressEvent = new MessageEvent('progress', { data: JSON.stringify(eventPayload) });
          this.listeners.progress?.forEach((cb) => cb(progressEvent));
        }, jobId === 'first-job' ? 150 : 20);
      }

      addEventListener(type: string, cb: (e: MessageEvent) => void) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(cb);
      }

      close() {}
    }

    (window as any).EventSource = MockEventSource;
  });
}

async function mockFailedCreationStream(page: Page) {
  await page.addInitScript(() => {
    class MockEventSource {
      static CLOSED = 2;
      url: string;
      listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
      onerror: ((e: Event) => void) | null = null;
      readyState = MockEventSource.CLOSED;

      constructor(url: string) {
        this.url = url;
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }

      addEventListener(type: string, cb: (e: MessageEvent) => void) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(cb);
      }

      close() {}
    }

    (window as any).EventSource = MockEventSource;
  });
}

/** Optional repositories sit collapsed until opened (unless linked with ?repo=…). */
async function openRepositories(page: Page) {
  const toggle = page.getByRole('button', { name: /Choose repositories|Hide repository list/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** Everything beyond the task and optional repositories sits under More options, closed until opened. */
async function openMoreOptions(page: Page) {
  const toggle = page.getByRole('button', { name: /More options/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

test.describe('NexusFlow E2E GUI Tests', () => {
  test.use({
    configData: {
      exists: true,
      config: {
        version: '0.2.7',
        devDir: 'C:\\mock-dev',
        workspacesDir: 'C:\\mock-dev\\workspaces',
        defaultAssistant: 'ANTIGRAVITY',
        defaultEditor: 'code',
        scanDepth: 2,
      },
    },
    reposData: [
      { name: 'nexus-frontend', path: 'C:\\mock-dev\\nexus-frontend', defaultBranch: 'main' },
    ],
    aiDetectData: [{ name: 'claude', displayName: 'Claude CLI', detected: true }],
    workflowsTemplatesData: {
      templates: [
        {
          id: 'plan-implement-review',
          name: 'Plan Implement Review',
          description: 'Plan, implement, and review.',
          content: '# Plan Implement Review\n\nInstructions...',
          custom: false,
        },
      ],
    },
    workspacesData: [
      {
        id: 'demo-worktree',
        branchName: 'demo-worktree',
        description: 'Implement the demo flow',
        repos: ['C:\\mock-dev\\nexus-frontend'],
        assistants: ['claude'],
        workspacePath: 'C:\\mock-dev\\workspaces\\demo-worktree',
        createdAt: '2026-08-10T00:00:00.000Z',
      },
    ],
  });

  test('should create a workspace in worktree mode from the new workspace flow', async ({ page }) => {
    await mockCompletedCreationStream(page);
    const legacyRequests: string[] = [];
    let launchBody: Record<string, unknown> | null = null;
    page.on('request', (request) => {
      if (/\/resume$|\/api\/open-editor$/.test(new URL(request.url()).pathname)) {
        legacyRequests.push(request.url());
      }
    });
    await page.route('**/api/projects', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'demo',
            name: 'Demo',
            description: 'Demo project',
            repos: [{ path: 'C:\\mock-dev\\nexus-frontend', defaultBranch: 'main' }],
            createdAt: '2026-07-15T00:00:00.000Z',
            updatedAt: '2026-07-15T00:00:00.000Z',
          },
        ]),
      });
    });

    await page.route('**/api/workspace/demo-worktree/launch', async (route, request) => {
      launchBody = request.postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, targetId: launchBody?.targetId }),
      });
    });

    let workspaceBody: any = null;
    await page.route('**/api/workspace', async (route, request) => {
      workspaceBody = request.postDataJSON();
      expect(workspaceBody.mode).toBe('worktree');
      expect(workspaceBody.flowType).toBeUndefined();
      expect(workspaceBody.name).toBe('Demo work');
      expect(workspaceBody.branchName).toBe('feature/demo-work');
      expect(workspaceBody.projectId).toBe('demo');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, jobId: 'demo-worktree' }),
      });
    });

    await page.goto('/#/new?project=demo');
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();

    await page.getByLabel('Workspace name').fill('Demo work');
    await openMoreOptions(page);
    await page.getByRole('radio', { name: /New branch & worktree/ }).click();
    await page.getByLabel('Feature branch').fill('feature/demo-work');
    await page.getByLabel('What do you want to do?').fill('Implement the demo flow');
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await expect.poll(() => workspaceBody?.mode).toBe('worktree');
    // Creation lands straight on the new workspace: no intermediate "Workspace ready" step.
    await expect(page).toHaveURL(/#\/workspaces\/demo-worktree/);
    await expect(page.getByRole('heading', { name: 'Workspace ready' })).toHaveCount(0);
  });

  test('starts from repos, task, name, and skills without a size preset', async ({ page }, testInfo) => {
    await mockRunningCreationStream(page);
    await page.route('**/api/skills', (route) => route.fulfill({ json: { skills: [{ id: 'work-lifecycle', name: 'Work lifecycle', title: 'Work lifecycle', description: 'Workspace guidance' }] } }));
    let previewRequest: any;
    await page.route('**/api/resources/preview', (route) => {
      previewRequest = route.request().postDataJSON();
      return route.fulfill({ json: { resources: [{ kind: 'skill', id: 'work-lifecycle', title: 'Work lifecycle', description: 'Workspace guidance', files: ['.agents/skills/work-lifecycle/SKILL.md'] }] } });
    });
    let payload: any;
    await page.route('**/api/workspace', async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, jobId: 'simple-start' } });
    });
    await page.goto('/#/new');
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
    await openMoreOptions(page);
    await expect(page.getByRole('checkbox', { name: 'Select Work lifecycle' })).toBeVisible();
    await expect(page.getByText('Small task', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Standard change', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Epic', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('new-workspace.png'), fullPage: true });
    await expect(page.getByRole('radio', { name: /New branch & worktree/ })).toBeVisible();
    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await page.getByLabel('Workspace name').fill('Simple start');
    await page.getByLabel('What do you want to do?').fill('Simplify creation');
    await expect(page.getByText('No extra skills or agents selected', { exact: false })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select Work lifecycle' }).check();
    // The file listing stays out of the way until asked for: a one-line summary sits by Create.
    const preview = page.getByRole('region', { name: 'What this adds to the workspace' });
    await expect(preview).toContainText('1 skill · 1 file');
    await expect(preview.getByText('.agents/skills/work-lifecycle/SKILL.md')).toBeHidden();
    // The region the toggle controls exists even while collapsed, so aria-controls never dangles.
    const toggle = preview.getByRole('button', { name: /What this adds to the workspace/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#' + (await toggle.getAttribute('aria-controls'))!)).toBeAttached();
    // Before anything is installed, the user can still see each file and where it goes.
    await preview.getByRole('button', { name: /What this adds to the workspace/ }).click();
    await expect(preview).toContainText('Work lifecycle');
    await expect(preview).toContainText('.agents/skills/work-lifecycle/SKILL.md');
    expect(previewRequest).toMatchObject({ skills: ['work-lifecycle'], agents: [] });
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await expect.poll(() => payload?.name).toBe('Simple start');
    expect(payload.mode).toBe('in-place');
    expect(payload.flowType).toBeUndefined();
    expect(payload.autoUpdateBase).toBe(false);
    expect(payload.enabledSkills).toEqual(['work-lifecycle']);
  });

  test('offers categories as switches and library skills one by one, and leaves the skills a tool ships out', async ({ page }) => {
    await mockRunningCreationStream(page);
    const lib = (id: string, title: string, category: string) => ({ id, name: id, title, category, description: `Use when ${title}.`, content: '', custom: true });
    await page.route('**/api/skills', (route) => route.fulfill({ json: { skills: [
      lib('review', 'Review PRs', 'git'),
      lib('commit', 'Commit helper', 'git'),
      lib('lint', 'Lint fixer', 'quality'),
      { id: 'pdf', name: 'pdf', title: 'pdf', category: 'documents', description: 'Read PDFs', content: '', custom: false, source: { harness: 'claude', label: 'Claude Code', root: '~/.claude/skills' } },
    ] } }));
    await page.route('**/api/skills/categories', (route) => route.fulfill({ json: { categories: [
      { id: 'git', name: 'Git', description: '', custom: true },
      { id: 'quality', name: 'Quality', description: '', custom: true },
    ] } }));
    let previewRequest: any;
    await page.route('**/api/resources/preview', (route) => {
      previewRequest = route.request().postDataJSON();
      return route.fulfill({ json: { resources: [] } });
    });
    let payload: any;
    await page.route('**/api/workspace', async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, jobId: 'category-start' } });
    });
    await page.goto('/#/new');
    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await page.getByLabel('Workspace name').fill('Category start');
    await page.getByLabel('What do you want to do?').fill('Start with a category');
    await openMoreOptions(page);

    // What a tool ships is always on in that tool: mentioned, never offered.
    await expect(page.getByRole('checkbox', { name: 'Select pdf' })).toHaveCount(0);
    await expect(page.getByText('Your tools also have 1 built-in skill, always on in every folder.')).toBeVisible();

    await page.getByRole('switch', { name: 'Turn on the Git category' }).click();
    // The skills of an on category come with it.
    await expect(page.getByRole('checkbox', { name: 'Select Review PRs' })).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Select Lint fixer' }).check();
    await expect.poll(() => previewRequest).toMatchObject({ skills: ['lint'], categories: ['git'] });
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await expect.poll(() => payload?.name).toBe('Category start');
    expect(payload.enabledCategories).toEqual(['git']);
    expect(payload.enabledSkills).toEqual(['lint']);
  });

  test('Select All picks only the skills of My library', async ({ page }) => {
    await mockRunningCreationStream(page);
    await page.route('**/api/skills', (route) => route.fulfill({ json: { skills: [
      { id: 'lint', name: 'lint', title: 'Lint fixer', category: 'quality', description: 'Fix lint', content: '', custom: true },
      { id: 'pdf', name: 'pdf', title: 'pdf', category: 'documents', description: 'Read PDFs', content: '', custom: false, source: { harness: 'claude', label: 'Claude Code', root: '~/.claude/skills' } },
    ] } }));
    let payload: any;
    await page.route('**/api/workspace', async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, jobId: 'select-all' } });
    });
    await page.goto('/#/new');
    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await page.getByLabel('Workspace name').fill('Select all');
    await page.getByLabel('What do you want to do?').fill('Pick everything');
    await openMoreOptions(page);
    await page.getByRole('button', { name: 'Select All' }).click();
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await expect.poll(() => payload?.name).toBe('Select all');
    expect(payload.enabledSkills).toEqual(['lint']);
  });

  test('creates worktrees from an existing branch with a suggested workspace branch', async ({ page }, testInfo) => {
    await mockRunningCreationStream(page);
    await page.route('**/api/skills', (route) => route.fulfill({ json: { skills: [] } }));
    let payload: any;
    await page.route('**/api/workspace', async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, jobId: 'review-api' } });
    });
    await page.goto('/#/new');
    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await page.getByLabel('Workspace name').fill('Review API');
    await page.getByLabel('What do you want to do?').fill('Review an existing release branch');
    await openMoreOptions(page);
    await page.getByRole('radio', { name: /New branch & worktree/ }).click();
    await expect(page.getByRole('checkbox', { name: 'nexus-frontend' })).toBeChecked();
    await expect(page.getByRole('radio', { name: /New branch & worktree/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByText('Loading skills...')).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath('new-workspace-advanced.png'), fullPage: true });
    await expect(page.getByLabel('Feature branch')).toHaveAttribute('placeholder', 'feature/review-api');
    await page.getByText('Create worktrees from existing branches').click();
    await page.getByPlaceholder('existing branch (must exist)').fill('release/2.0');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await expect.poll(() => payload?.branchName).toBe('feature/review-api');
    expect(payload.name).toBe('Review API');
    expect(payload.repos[0].existingBranch).toBe('release/2.0');
  });

  test('shows workspace names and clear sections in the left menu', async ({ page }) => {
    await page.route('**/api/workspaces', (route) => route.fulfill({ json: [{
      id: 'feature/review-api', branchName: 'feature/review-api', name: 'Review API',
      description: 'Review an existing release branch', repos: ['C:\\mock-dev\\nexus-frontend'],
      assistants: [], workspacePath: 'C:\\mock-dev\\workspaces\\feature\\review-api', createdAt: '2026-08-10T00:00:00.000Z',
    }] }));
    await page.goto('/#/overview');
    await expect(page.getByRole('link', { name: /Review API/ })).toBeVisible();
    await expect((await openAllWork(page)).getByRole('button', { name: 'Start', exact: true })).toBeVisible();
    const tools = await openGlobalMenu(page);
    await expect(tools.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible();
    await expect(tools.getByRole('menuitem', { name: 'Skills & agents' })).toBeVisible();
  });

  test('keeps the setup screen visible after a creation-page reload', async ({ page }) => {
    await mockRunningCreationStream(page);
    await page.route('**/api/workspace', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, jobId: 'running-workspace' }),
      });
    });

    await page.goto('/#/new');
    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await page.getByLabel('Workspace name').fill('Running workspace');
    await page.getByLabel('What do you want to do?').fill('Keep setup progress visible');
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await expect(page).toHaveURL(/#\/new\?job=running-workspace/);
    await expect(page.getByRole('heading', { name: 'Setting up your workspace…' })).toBeVisible();
    await expect(page.getByText('Register Workspace')).toBeVisible();

    await page.reload();

    await expect(page).toHaveURL(/#\/new\?job=running-workspace/);
    await expect(page.getByRole('heading', { name: 'Setting up your workspace…' })).toBeVisible();
    await expect(page.getByText('Register Workspace')).toBeVisible();

    await page.getByRole('button', { name: 'Return to form' }).click();
    await expect(page).toHaveURL(/#\/new$/);
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
  });

  test('renders a replayed failed creation job with its server error', async ({ page }) => {
    await mockFailedCreationReplay(page);

    await page.goto('/#/new?job=failed-workspace');

    await expect(page.getByRole('heading', { name: 'Workspace creation failed' })).toBeVisible();
    await expect(page.getByText('Workspace setup could not be resumed.').last()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to form (edit & retry)' })).toBeVisible();

    await page.getByRole('button', { name: 'Start over (clear form)' }).click();
    await expect(page).toHaveURL(/#\/new$/);
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
  });

  test('renders a replayed completed creation job opened directly', async ({ page }) => {
    await mockCompletedCreationStream(page);

    await page.goto('/#/new?job=completed-workspace');

    await expect(page).toHaveURL(/#\/new\?job=completed-workspace/);
    await expect(page.getByRole('heading', { name: 'Workspace ready' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open workspace' })).toBeVisible();
  });

  test('ignores a late event from a replaced creation stream', async ({ page }) => {
    await mockStaleCreationStream(page);

    await page.goto('/#/new?job=first-job');
    await page.evaluate(() => {
      window.location.hash = '#/new?job=second-job';
    });

    await expect(page).toHaveURL(/#\/new\?job=second-job/);
    await expect(page.getByText('Second job')).toBeVisible();
    await page.waitForTimeout(200);
    await expect(page.getByRole('heading', { name: 'Setting up your workspace…' })).toBeVisible();
    await expect(page.getByText('Second job')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Workspace ready' })).toBeHidden();
  });

  test('shows an honest recovery state when the creation stream closes', async ({ page }) => {
    await mockFailedCreationStream(page);
    await page.route('**/api/workspace', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, jobId: 'missing-workspace' }),
      });
    });

    await page.goto('/#/new');
    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await page.getByLabel('Workspace name').fill('Missing workspace');
    await page.getByLabel('What do you want to do?').fill('Show a recovery state');
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await expect(page.getByRole('heading', { name: 'Unable to reconnect to workspace setup' })).toBeVisible();
    await expect(page.getByText('Unable to reconnect to the creation stream. The workspace may still have been created.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try reconnecting' })).toBeVisible();

    await page.getByRole('button', { name: 'Back to form' }).click();
    await expect(page).toHaveURL(/#\/new$/);
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
  });

  test('should create an in-place workspace without showing branch fields', async ({ page }) => {
    await mockCompletedCreationStream(page);

    let workspaceBody: any = null;
    await page.route('**/api/workspace', async (route, request) => {
      workspaceBody = request.postDataJSON();
      expect(workspaceBody.mode).toBe('in-place');
      expect(workspaceBody.name).toBe('Fix invoices');
      expect(workspaceBody.branchName).toBeUndefined();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, jobId: 'fix-invoices' }),
      });
    });

    await page.goto('/#/new');
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();

    await openMoreOptions(page);
    await expect(page.getByRole('radio', { name: /Reference checkouts/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByLabel('Feature branch')).toBeHidden();
    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await page.getByLabel('Workspace name').fill('Fix invoices');
    await page.getByLabel('What do you want to do?').fill('Fix invoice rounding issues');
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await expect.poll(() => workspaceBody?.mode).toBe('in-place');
  });

  test('keeps Create workspace in reach however long the skills list is', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 520 });
    await page.route('**/api/skills', (route) => route.fulfill({
      json: { skills: Array.from({ length: 30 }, (_, i) => ({ id: `skill-${i}`, name: `skill-${i}`, title: `Skill ${i}`, description: 'Guidance' })) },
    }));
    await page.goto('/#/new');
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
    await openMoreOptions(page);
    await expect(page.getByRole('checkbox', { name: 'Select Skill 29' })).toBeAttached();
    await expect(page.getByRole('button', { name: 'Create workspace' })).toBeInViewport();
  });

  test('creates a workspace from just a name with zero repositories: keyboard starts on the goal and Enter submits', async ({ page }) => {
    await mockCompletedCreationStream(page);
    let payload: any = null;
    await page.route('**/api/workspace', async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, jobId: 'quick-start' } });
    });

    await page.goto('/#/new');
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();

    const name = page.getByLabel('Workspace name');
    const description = page.getByLabel('What do you want to do?');
    // The keyboard starts on the first thing to do: describing the goal.
    await expect(description).toBeFocused();
    // The task is asked for first; the name that follows is optional.
    const nameBox = await name.boundingBox();
    const descriptionBox = await description.boundingBox();
    expect(descriptionBox!.y).toBeLessThan(nameBox!.y);
    await expect(page.locator('label', { has: name }).getByText('optional', { exact: true })).toBeVisible();

    // Without either a goal or a name, Enter explains what is missing and creates nothing.
    await name.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
    expect(payload).toBeNull();
    const needsTask = page.getByRole('alert').filter({ hasText: 'Say what you want to do, or give the workspace a name' });
    await expect(needsTask).toBeVisible();

    // A name alone is enough — no repository required.
    await name.fill('Quick start');
    await expect(needsTask).toHaveCount(0);
    await page.keyboard.press('Enter');

    await expect.poll(() => payload?.name).toBe('Quick start');
    expect(payload.description).toBe('');
    expect(payload.repos).toEqual([]);
    // Straight to the workspace: no "Workspace ready" step to click through.
    await expect(page).toHaveURL(/#\/workspaces\/quick-start/);
    await expect(page.getByRole('heading', { name: 'Workspace ready' })).toHaveCount(0);
  });

  test('supports Back to Home and Cancel return paths, disables Cancel while submitting, and ignores late Create responses after leaving', async ({ page }) => {
    await page.addInitScript(() => {
      const NativeEventSource = window.EventSource;
      class NamedProgressEventSource {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSED = 2;
        readyState = 1;
        onmessage: ((e: MessageEvent) => void) | null = null;
        onerror: ((e: Event) => void) | null = null;
        private listeners = new Map<string, Array<(e: MessageEvent) => void>>();
        constructor(url: string | URL, init?: EventSourceInit) {
          if (!String(url).includes('/api/workspace/create-stream/late-cancelled-ws')) {
            return new NativeEventSource(url, init) as unknown as NamedProgressEventSource;
          }
          (window as any).__emitBgTransientError = () => {
            this.onerror?.(new Event('error'));
          };
          (window as any).__emitBgComplete = () => {
            const ev = { data: JSON.stringify({ status: 'completed', progress: 100, steps: [] }) } as MessageEvent;
            for (const fn of this.listeners.get('progress') ?? []) fn(ev);
          };
        }
        addEventListener(type: string, cb: (e: MessageEvent) => void) {
          this.listeners.set(type, [...(this.listeners.get(type) ?? []), cb]);
        }
        removeEventListener() {}
        close() {
          this.readyState = 2;
        }
      }
      (window as any).EventSource = NamedProgressEventSource;
    });

    await page.goto('/#/new');
    await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();
    await page.getByRole('link', { name: /Back to Home/ }).click();
    await expect(page).toHaveURL(/#\/overview$/);

    await page.goto('/#/new');
    await page.getByLabel('What do you want to do?').fill('Draft idea cancelled before submit');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/#\/overview$/);

    let resolveCreate!: () => void;
    const createHeld = new Promise<void>((resolve) => { resolveCreate = resolve; });
    let completedInBackground = false;
    await page.route('**/api/workspaces', async (route) => {
      const list = [
        {
          id: 'demo-worktree',
          branchName: 'demo-worktree',
          description: 'Implement the demo flow',
          repos: ['C:\\mock-dev\\nexus-frontend'],
          assistants: ['claude'],
          workspacePath: 'C:\\mock-dev\\workspaces\\demo-worktree',
          createdAt: '2026-08-10T00:00:00.000Z',
        },
        ...(completedInBackground ? [{
          id: 'late-cancelled-ws',
          branchName: 'late-cancelled-ws',
          name: 'Draft idea that I leave mid-flight',
          description: 'Draft idea that I leave mid-flight',
          repos: [],
          assistants: [],
          workspacePath: 'C:\\mock-dev\\workspaces\\late-cancelled-ws',
          createdAt: '2026-08-11T00:00:00.000Z',
        }] : []),
      ];
      await route.fulfill({ json: list });
    });
    await page.route('**/api/workspace', async (route) => {
      await createHeld;
      await route.fulfill({ json: { success: true, jobId: 'late-cancelled-ws' } });
    });

    await page.goto('/#/new');
    await page.getByLabel('What do you want to do?').fill('Draft idea that I leave mid-flight');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    // Cancel is disabled once submission is in flight so it cannot pretend to abort server work.
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await page.getByRole('link', { name: /Back to Home/ }).click();
    await expect(page).toHaveURL(/#\/overview$/);

    // Resolving the POST while creation is still running stays on Home; transient SSE drops don't close the watcher, and completion refreshes Home.
    resolveCreate();
    await expect.poll(() => page.evaluate(() => typeof (window as any).__emitBgComplete)).toBe('function');
    await page.evaluate(() => (window as any).__emitBgTransientError());
    await expect(page.getByRole('main').getByRole('heading', { name: 'Draft idea that I leave mid-flight' })).toHaveCount(0);
    completedInBackground = true;
    await page.evaluate(() => (window as any).__emitBgComplete());
    await expect(page).toHaveURL(/#\/overview$/);
    await expect(page.getByRole('heading', { name: 'Setting up your workspace…' })).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('heading', { name: 'Draft idea that I leave mid-flight' })).toBeVisible();
  });

  test.describe('choosing the harness to start with', () => {
    // The explicit `[value, { option: true }]` form: Playwright reads a bare array here as that tuple and keeps
    // only its first element, so a plain list of tools would reach the app as a single object.
    test.use({
      aiDetectData: [[
        { name: 'claude', displayName: 'Claude Code', detected: true, command: 'claude' },
        { name: 'codex', displayName: 'OpenAI Codex', detected: true, command: 'codex' },
        { name: 'copilot', displayName: 'GitHub Copilot', detected: false },
        { name: 'pi', displayName: 'Pi', detected: true, command: 'pi' },
      ], { option: true }],
    });

    const pickerOf = (page: Page) => page.getByRole('radiogroup', { name: 'Default AI tool' });

    test('shows each tool with its logo and installed state, and only lets installed ones be chosen', async ({ page }) => {
      await page.goto('/#/new');
      await openMoreOptions(page);
      const picker = pickerOf(page);
      await expect(picker.getByRole('radio')).toHaveCount(4);
      for (const name of ['Claude Code', 'Codex', 'Pi']) {
        const card = picker.getByRole('radio', { name, exact: true });
        await expect(card).toBeEnabled();
        await expect(card).toContainText('Installed');
        await expect(card.locator('svg').first()).toBeVisible();
      }
      const copilot = picker.getByRole('radio', { name: 'GitHub Copilot', exact: true });
      await expect(copilot).toBeDisabled();
      await expect(copilot).toContainText('Not installed');
      // Nothing is chosen for you the first time.
      await expect(picker.getByRole('radio', { checked: true })).toHaveCount(0);
    });

    test('creating with a chosen tool includes it in the instructions and makes it the preferred tool on the start screen', async ({ page }) => {
      await mockCompletedCreationStream(page);
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'harness-start' } });
      });
      await page.goto('/#/new');
      await openMoreOptions(page);
      await openRepositories(page);
      await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
      await page.getByLabel('Workspace name').fill('Harness start');
      const codex = pickerOf(page).getByRole('radio', { name: 'Codex', exact: true });
      await codex.click();
      await expect(codex).toBeChecked();
      await page.getByRole('button', { name: 'Create workspace' }).click();

      // The chosen tool receives the workspace instructions without being ticked under More options.
      await expect.poll(() => payload?.assistants).toEqual(['codex']);
      await expect(page).toHaveURL(/#\/workspaces\/harness-start/);
      await expect.poll(() => page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem('contextspace_floating_chat_state_v1') ?? '{}');
        return saved.harnesses?.['harness-start'];
      })).toBe('codex');
    });

    test('moves with the arrow keys, skipping tools that are not installed', async ({ page }) => {
      await page.goto('/#/new');
      await openMoreOptions(page);
      const picker = pickerOf(page);
      await picker.getByRole('radio', { name: 'Claude Code', exact: true }).focus();
      await page.keyboard.press('ArrowRight');
      await expect(picker.getByRole('radio', { name: 'Codex', exact: true })).toBeChecked();
      await page.keyboard.press('ArrowRight');
      await expect(picker.getByRole('radio', { name: 'Pi', exact: true })).toBeChecked();
      await expect(picker.getByRole('radio', { name: 'Pi', exact: true })).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(picker.getByRole('radio', { name: 'Claude Code', exact: true })).toBeChecked();
      await page.keyboard.press('ArrowLeft');
      await expect(picker.getByRole('radio', { name: 'Pi', exact: true })).toBeChecked();
    });

    test('"Choose later" clears the pick, and nothing is sent for it', async ({ page }) => {
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'no-harness' } });
      });
      await page.goto('/#/new');
      await openMoreOptions(page);
      const picker = pickerOf(page);
      await picker.getByRole('radio', { name: 'Claude Code', exact: true }).click();
      await expect(picker.getByRole('radio', { name: 'Claude Code', exact: true })).toBeChecked();

      await page.getByRole('button', { name: 'Choose later' }).click();
      await expect(picker.getByRole('radio', { checked: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Choose later' })).toHaveCount(0);

      await openRepositories(page);
      await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
      await page.getByLabel('Workspace name').fill('No harness');
      await page.getByRole('button', { name: 'Create workspace' }).click();
      await expect.poll(() => payload?.name).toBe('No harness');
      expect(payload.assistants).toEqual([]);
    });

    test('never preselects a tool: not the first one, not the one used for the last workspace', async ({ page }) => {
      await mockCompletedCreationStream(page);
      // Builds that remembered the last pick left this behind; it must not choose anything now.
      await page.addInitScript(() => localStorage.setItem('contextspace_start_harness_v1', 'codex'));
      await page.route('**/api/workspace', async (route) => {
        await route.fulfill({ json: { success: true, jobId: 'first-with-codex' } });
      });
      await page.goto('/#/new');
      await openMoreOptions(page);
      const picker = pickerOf(page);
      await expect(picker.getByRole('radio')).toHaveCount(4);
      await expect(picker.getByRole('radio', { checked: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Choose later' })).toHaveCount(0);

      await openRepositories(page);
      await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
      await page.getByLabel('Workspace name').fill('First with Codex');
      await picker.getByRole('radio', { name: 'Codex', exact: true }).click();
      await page.getByRole('button', { name: 'Create workspace' }).click();
      await expect(page).toHaveURL(/#\/workspaces\/first-with-codex/);
      // Leave through a page that has really rendered, so the finished form is gone before the next one starts.
      await page.goto('/#/overview');
      await expect(page.getByText('Your workspaces, most recent first.')).toBeVisible();
      // Starting the next workspace begins with nothing chosen again, in the same window and after a reload.
      await page.goto('/#/new');
      await openMoreOptions(page);
      await expect(picker.getByRole('radio')).toHaveCount(4);
      await expect(picker.getByRole('radio', { checked: true })).toHaveCount(0);
      await page.reload();
      await openMoreOptions(page);
      await expect(picker.getByRole('radio')).toHaveCount(4);
      await expect(picker.getByRole('radio', { checked: true })).toHaveCount(0);
    });

    test('keeps keyboard focus in the picker when "Choose later" clears the pick', async ({ page }) => {
      await page.goto('/#/new');
      await openMoreOptions(page);
      const picker = pickerOf(page);
      await picker.getByRole('radio', { name: 'Codex', exact: true }).click();
      const later = page.getByRole('button', { name: 'Choose later' });
      await later.focus();
      await page.keyboard.press('Enter');
      // The button goes away with the pick; focus must not fall back to the top of the page. It stays on the
      // card that was just cleared, so the arrow keys carry on from where the choice was.
      await expect(later).toHaveCount(0);
      await expect(picker.getByRole('radio', { name: 'Codex', exact: true })).toBeFocused();
      await expect(picker.getByRole('radio', { checked: true })).toHaveCount(0);
    });

    test('leaves no preferred tool behind for a workspace that was not created', async ({ page }) => {
      await mockFailedCreationStream(page);
      await page.route('**/api/workspace', async (route) => {
        await route.fulfill({ json: { success: true, jobId: 'never-created' } });
      });
      await page.goto('/#/new');
      await openMoreOptions(page);
      await openRepositories(page);
      await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
      await page.getByLabel('Workspace name').fill('Never created');
      await pickerOf(page).getByRole('radio', { name: 'Codex', exact: true }).click();
      await page.getByRole('button', { name: 'Create workspace' }).click();

      await expect(page.getByRole('heading', { name: 'Unable to reconnect to workspace setup' })).toBeVisible();
      const preferred = await page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem('contextspace_floating_chat_state_v1') ?? '{}');
        return saved.harnesses?.['never-created'] ?? null;
      });
      expect(preferred).toBeNull();
    });

    test('lists the chosen tool under More options as always included', async ({ page }) => {
      await page.goto('/#/new');
      await openMoreOptions(page);
      await pickerOf(page).getByRole('radio', { name: 'Claude Code', exact: true }).click();
      const instructions = page.getByRole('region', { name: 'Additional AI instruction files' });
      await expect(instructions.getByText('The tool you start with is always included.')).toBeVisible();
      const chosen = instructions.getByRole('checkbox', { name: /Claude Code/ });
      await expect(chosen).toBeChecked();
      await expect(chosen).toBeDisabled();
      await expect(instructions.getByRole('checkbox', { name: /Codex/ })).toBeEnabled();
    });
  });

  test('suggests a strategy from the workspace name when there is no description', async ({ page }) => {
    let suggestBody: any = null;
    await page.route('**/api/workspace/suggest-workflow', async (route) => {
      suggestBody = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, difficulty: 'simple', suggestedWorkflowId: 'plan-implement-review', customInstructions: '# Plan' } });
    });
    await page.goto('/#/new');
    await openMoreOptions(page);
    const suggest = page.getByRole('button', { name: 'Suggest with AI' });

    // With neither a name nor a task there is nothing to go on, and the message says how to fix it.
    await suggest.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Name the workspace or describe the task first' })).toBeVisible();
    expect(suggestBody).toBeNull();

    // The name is enough, and a description still wins when there is one.
    await page.getByLabel('Workspace name').fill('Fix invoice rounding');
    await suggest.click();
    await expect.poll(() => suggestBody?.description).toBe('Fix invoice rounding');
    await page.getByLabel('What do you want to do?').fill('Round every invoice line to two decimals');
    await suggest.click();
    await expect.poll(() => suggestBody?.description).toBe('Round every invoice line to two decimals');
  });

  test('shows which repository is selected: in the list, as a chip when collapsed, and in the pinned bar', async ({ page }) => {
    await page.goto('/#/new');
    const footer = page.getByTestId('create-footer');
    await expect(footer).toContainText('No repositories attached');

    await openRepositories(page);
    await page.getByRole('checkbox', { name: 'nexus-frontend' }).click();
    await expect(footer).toContainText('1 repository');
    await expect(footer).toContainText('nexus-frontend');
    // While the checklist is open, checked rows aren't duplicated as chips; collapsing shows removable chips.
    await expect(page.getByRole('list', { name: 'Selected repositories' })).toHaveCount(0);
    await page.getByRole('button', { name: /Hide repository list/ }).click();

    const chips = page.getByRole('list', { name: 'Selected repositories' });
    await expect(chips).toContainText('nexus-frontend');

    // A chip removes its repository without opening the list again.
    await chips.getByRole('button', { name: 'Remove nexus-frontend' }).click();
    await expect(chips).toHaveCount(0);
    await expect(footer).toContainText('No repositories attached');
    await openRepositories(page);
    await expect(page.getByRole('checkbox', { name: 'nexus-frontend' })).not.toBeChecked();
  });

  test('the pinned Create bar is solid, so content scrolling under it never shows through', async ({ page }) => {
    await page.goto('/#/new');
    await expect(page.getByTestId('create-footer')).toBeVisible();
    // Paint the bar's background onto a canvas: this reads its real opacity, whatever colour syntax the theme uses.
    const alpha = await page.getByTestId('create-footer').evaluate((element) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3];
    });
    expect(alpha).toBe(255);
  });

  test.describe('with several repositories', () => {
    // The explicit `[value, { option: true }]` form again: a bare list would be read as that tuple.
    test.use({
      reposData: [[
        { name: 'shop-api', path: 'C:\\mock-dev\\shop-api', defaultBranch: 'main' },
        { name: 'shop-web', path: 'C:\\mock-dev\\shop-web', defaultBranch: 'main' },
        { name: 'docs-site', path: 'C:\\mock-dev\\docs-site', defaultBranch: 'main' },
        { name: 'billing-service-with-a-long-name', path: 'C:\\mock-dev\\billing-service-with-a-long-name', defaultBranch: 'main' },
      ], { option: true }],
    });

    test('names the first few in the pinned bar and counts the rest, with every name one hover away', async ({ page }) => {
      await page.goto('/#/new');
      await openRepositories(page);
      for (const name of ['shop-api', 'shop-web', 'billing-service-with-a-long-name']) {
        await page.getByRole('checkbox', { name }).click();
      }
      const footer = page.getByTestId('create-footer');
      await expect(footer).toContainText('3 repositories');
      await expect(footer).toContainText('shop-api, shop-web +1');
      await expect(footer.locator('p')).toHaveAttribute('title', 'shop-api, shop-web, billing-service-with-a-long-name');
      // The one left out stays unticked.
      await expect(page.getByRole('checkbox', { name: 'docs-site' })).not.toBeChecked();
      // Collapsing shows all three removable chips.
      await page.getByRole('button', { name: /Hide repository list/ }).click();
      await expect(page.getByRole('list', { name: 'Selected repositories' }).getByRole('listitem')).toHaveCount(3);
    });
  });

  // <main> pads its content by a different amount at each breakpoint and a sticky bar respects that padding, so a bar
  // that is not offset by the same amount leaves a strip of the page showing under it.
  for (const width of [390, 760, 1280]) {
    test(`the pinned Create bar sits flush with the bottom of a ${width}px window and spans the page`, async ({ page }) => {
      await page.setViewportSize({ width, height: 520 });
      await page.route('**/api/skills', (route) => route.fulfill({
        json: { skills: Array.from({ length: 30 }, (_, i) => ({ id: `skill-${i}`, name: `skill-${i}`, title: `Skill ${i}`, description: 'Guidance' })) },
      }));
      await page.goto('/#/new');
      await openMoreOptions(page);
      await expect(page.getByRole('checkbox', { name: 'Select Skill 29' })).toBeAttached();
      const bar = (await page.getByTestId('create-footer').boundingBox())!;
      expect(Math.round(bar.y + bar.height)).toBe(520);
      // It runs the width of the page, not just the form column (36rem), and nothing sticks out sideways.
      expect(bar.width).toBeGreaterThan(Math.min(width - 40, 600));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      // The button sits in the middle of the bar: as much room above it as below, not pushed up by padding.
      const button = (await page.getByRole('button', { name: 'Create workspace' }).boundingBox())!;
      const above = button.y - bar.y;
      const below = bar.y + bar.height - (button.y + button.height);
      expect(Math.abs(above - below)).toBeLessThanOrEqual(2);
    });
  }

  test('should save settings changes', async ({ page }) => {
    let savedConfig: any = null;

    await page.route('**/api/config', async (route, request) => {
      if (request.method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            exists: true,
            config: {
              version: '0.2.7',
              devDir: 'C:\\mock-dev',
              workspacesDir: 'C:\\mock-dev\\workspaces',
              defaultAssistant: 'ANTIGRAVITY',
              scanDepth: 2,
            },
          }),
        });
      } else if (request.method() === 'POST') {
        savedConfig = request.postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, config: savedConfig }),
        });
      }
    });

    await page.route('**/api/updates/tools', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    await page.goto('/');
    await (await openGlobalMenu(page)).getByRole('menuitem', { name: 'Settings', exact: true }).click();

    await expect(page.locator('h1')).toContainText('Global Settings');

    const devDirInput = page.locator('label:has-text("Development Directory") + input, input[value="C:\\\\mock-dev"]').first();
    await devDirInput.fill('C:\\mock-code');

    const saveButton = page.locator('button:has-text("Save Configuration")');
    await expect(saveButton).toBeEnabled();
    await saveButton.click();

    await expect.poll(() => savedConfig?.devDir).toBe('C:\\mock-code');
  });

  test('shows base repository freshness, allows pull, and includes autoUpdateBase on creation', async ({ page }) => {
    let workspaceCreationPayload: any = null;
    let pullCalled = false;

    await page.route('**/api/repos', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { name: 'api-service', path: '/mock-dev/api-service', defaultBranch: 'main' },
        ]),
      });
    });

    await page.route('**/api/repos/freshness', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            repoPath: '/mock-dev/api-service',
            repoName: 'api-service',
            branch: 'main',
            defaultBranch: 'main',
            trackingBranch: 'origin/main',
            remoteName: 'origin',
            hasRemote: true,
            isClean: true,
            ahead: 0,
            behind: 3,
            status: 'behind',
            message: '3 commits behind origin/main',
          },
        ]),
      });
    });

    await page.route('**/api/repos/pull', async (route) => {
      pullCalled = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          results: [
            {
              repoPath: '/mock-dev/api-service',
              repoName: 'api-service',
              branch: 'main',
              status: 'fast-forwarded',
              message: 'Fast-forwarded "main" to origin/main (3 commits)',
              ahead: 0,
              behind: 0,
            },
          ],
        }),
      });
    });

    await page.route('**/api/workspace', async (route, request) => {
      if (request.method() === 'POST') {
        workspaceCreationPayload = request.postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, jobId: 'freshness-test-ws' }),
        });
      }
    });

    await page.goto('/#/new');

    // Open optional repositories and select api-service repo
    await openRepositories(page);
    const repoCheckbox = page.getByRole('checkbox', { name: /api-service/i });
    await expect(repoCheckbox).toBeVisible();
    await repoCheckbox.click();

    await openMoreOptions(page);
    // Verify Base repository sync section appears
    await expect(page.locator('text=Base repository sync')).toBeVisible();
    await expect(page.locator('text=↓ 3 behind origin/main').first()).toBeVisible();

    // Click "Pull" button for the stale repo
    const pullBtn = page.locator('button:has-text("Pull 3 stale")').or(page.locator('li:has-text("api-service") button:has-text("Pull")'));
    await expect(pullBtn.first()).toBeVisible();
    await pullBtn.first().click();

    await expect.poll(() => pullCalled).toBe(true);

    // Updating the selected checkout is opt-in, even when a remote is ahead.
    const autoUpdateCb = page.getByRole('checkbox', { name: /Fast-forward/i });
    await expect(autoUpdateCb).toBeVisible();
    await expect(autoUpdateCb).not.toHaveAttribute('data-checked', '');
    await autoUpdateCb.click();
    await expect(autoUpdateCb).toHaveAttribute('data-checked', '');

    // Fill workspace name and description
    await page.getByLabel('Workspace name').fill('Freshness Workspace');
    await page.getByLabel('What do you want to do?').fill('Test base freshness feature');

    // Submit workspace creation
    const submitBtn = page.getByRole('button', { name: 'Create workspace', exact: true });
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    await expect.poll(() => workspaceCreationPayload).not.toBeNull();
    expect(workspaceCreationPayload.autoUpdateBase).toBe(true);
    expect(workspaceCreationPayload.name).toBe('Freshness Workspace');
  });
  test.describe('one step: repositories and a task, everything else under More options', () => {
    test.use({
      reposData: [[
        { name: 'api', path: 'C:\\mock-dev\\api', defaultBranch: 'main' },
        { name: 'web', path: 'C:\\mock-dev\\web', defaultBranch: 'main' },
        { name: 'docs', path: 'C:\\mock-dev\\docs', defaultBranch: 'main' },
      ], { option: true }],
      aiDetectData: [[
        { name: 'claude', displayName: 'Claude Code', detected: true, command: 'claude' },
        { name: 'codex', displayName: 'OpenAI Codex', detected: true, command: 'codex' },
        { name: 'copilot', displayName: 'GitHub Copilot', detected: false },
      ], { option: true }],
    });

    const listSkills = (page: Page) => page.route('**/api/skills', (route) => route.fulfill({ json: { skills: [
      { id: 'contextspace-explain', name: 'contextspace-explain', title: 'ContextSpace Explain', description: 'Always-on explain skill', alwaysOn: true },
      { id: 'work-lifecycle', name: 'Work lifecycle', title: 'Work lifecycle', description: 'Workspace guidance' },
      { id: 'code-review', name: 'Code review', title: 'Code review', description: 'Review changes before they merge' },
    ] } }));

    test('only a goal (with optional repositories) sends the default payload; More options is closed until opened and ignores always-on defaults', async ({ page }) => {
      await mockCompletedCreationStream(page);
      await listSkills(page);
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'cache-invoice-lookups' } });
      });
      const skillsLoaded = page.waitForResponse((res) => res.url().includes('/api/skills') && res.status() === 200);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/#/new');
      await skillsLoaded;
      await expect(page.getByRole('heading', { name: 'New workspace' })).toBeVisible();

      // The main area leads with the goal, optional name, collapsed repositories, and closed More options.
      const more = page.getByRole('button', { name: /More options/ });
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByLabel('Workspace name')).toBeVisible();
      for (const hidden of [
        page.getByRole('radiogroup', { name: 'Default AI tool' }),
        page.getByRole('radiogroup', { name: 'Work mode' }),
        page.getByLabel('Work type'),
        page.getByRole('checkbox', { name: 'Select Work lifecycle' }),
        page.getByRole('region', { name: 'Additional AI instruction files' }),
        page.getByRole('combobox', { name: 'Teamwork strategy' }),
      ]) await expect(hidden).toBeHidden();
      // Once /api/skills has loaded with an always-on default skill, untouched More options still shows no false "Changed:" badge.
      await expect(more).toContainText('Defaults are fine');
      await expect(more).not.toContainText('Changed:');
      await expect(page.locator('#' + (await more.getAttribute('aria-controls'))!)).toBeAttached();

      await openRepositories(page);
      await page.getByRole('checkbox', { name: 'api' }).click();
      await page.getByLabel('What do you want to do?').fill('Cache invoice lookups. Then measure the totals.');
      // Left empty, the name is the first line of the task, and the page says so before Create.
      await expect(page.getByText('Leave empty to call it Cache invoice lookups', { exact: false })).toBeVisible();
      await expect(page.getByLabel('Workspace name')).toHaveAccessibleDescription(/Leave empty to call it Cache invoice lookups/);

      if (process.env.PLAN_SHOTS_DIR) {
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${process.env.PLAN_SHOTS_DIR}/new-workspace.png` });
      }

      await page.getByRole('button', { name: 'Create workspace' }).click();
      await expect.poll(() => payload).not.toBeNull();
      // Exactly what today's defaults send: no branch, no skills, agents, tags or instructions, no tool chosen.
      expect(payload).toEqual({
        workType: 'feature',
        mode: 'in-place',
        name: 'Cache invoice lookups',
        description: 'Cache invoice lookups. Then measure the totals.',
        repos: [{ name: 'api', path: 'C:\\mock-dev\\api', defaultBranch: 'main' }],
        assistants: [],
        autoUpdateBase: false,
      });
      await expect(page).toHaveURL(/#\/workspaces\/cache-invoice-lookups/);
    });

    test('creates a workspace from a fuzzy idea alone with zero repositories attached', async ({ page }) => {
      await mockCompletedCreationStream(page);
      await listSkills(page);
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'explore-sms-alerts' } });
      });
      await page.goto('/#/new');
      await expect(page.getByTestId('create-footer')).toContainText('No repositories attached');
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();

      await page.getByLabel('What do you want to do?').fill('Explore SMS payment alerts and decide whether they belong in notifications or billing.');
      await expect(page.getByText('Leave empty to call it Explore SMS payment alerts and decide', { exact: false })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeEnabled();

      await page.getByRole('button', { name: 'Create workspace' }).click();
      await expect.poll(() => payload).not.toBeNull();
      expect(payload).toEqual({
        workType: 'feature',
        mode: 'in-place',
        name: 'Explore SMS payment alerts and decide',
        description: 'Explore SMS payment alerts and decide whether they belong in notifications or billing.',
        repos: [],
        assistants: [],
        autoUpdateBase: false,
      });
    });

    test('selects and deselects a saved repository group with a single click and submits its projectId', async ({ page }) => {
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'ledger-work' } });
      });
      await page.route('**/api/projects', (route) => route.fulfill({ json: [
        {
          id: 'ledger',
          name: 'Ledger Platform',
          description: 'API and web',
          repos: [
            { path: 'C:\\mock-dev\\api', defaultBranch: 'main' },
            { path: 'C:\\mock-dev\\web', defaultBranch: 'main' },
          ],
          createdAt: '2026-07-15T00:00:00.000Z',
          updatedAt: '2026-07-15T00:00:00.000Z',
        },
      ] }));
      await page.goto('/#/new');
      const pill = page.getByRole('button', { name: /Ledger Platform/ });
      await expect(pill).toHaveAttribute('aria-pressed', 'false');
      await pill.click();
      await expect(pill).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('create-footer')).toContainText('2 repositories');
      await expect(page.getByTestId('create-footer')).toContainText('api, web');

      // Opening the manual list shows both repositories checked.
      await openRepositories(page);
      await expect(page.getByRole('checkbox', { name: 'api' })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'web' })).toBeChecked();

      // Clicking the active group clears it cleanly, and clicking again re-selects it for submission.
      await pill.click();
      await expect(pill).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('create-footer')).toContainText('No repositories attached');
      await pill.click();
      await page.getByLabel('What do you want to do?').fill('Update ledger endpoints');
      await page.getByRole('button', { name: 'Create workspace' }).click();
      await expect.poll(() => payload).not.toBeNull();
      expect(payload.projectId).toBe('ledger');
      expect(payload.repos).toHaveLength(2);
    });

    test('preserves out-of-scan saved group repos when removing one member and blocks Create while a linked project is unresolved', async ({ page }) => {
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'kept-external-repo' } });
      });
      await page.route('**/api/projects', (route) => route.fulfill({ json: [
        {
          id: 'deep-group',
          name: 'Deep Group',
          description: 'Includes a repo outside scanDepth',
          repos: [
            { path: 'C:\\mock-dev\\api', defaultBranch: 'main' },
            { path: 'C:\\mock-dev\\nested\\deep\\external-svc', defaultBranch: 'develop' },
          ],
          createdAt: '2026-07-15T00:00:00.000Z',
          updatedAt: '2026-07-15T00:00:00.000Z',
        },
      ] }));

      // Stale ?project= link must block Create until cleared or replaced by navigating to clean /#/new.
      const task = 'Check unresolved project link';
      await page.goto('/#/new?project=does-not-exist');
      await page.getByLabel('What do you want to do?').fill(task);
      await expect(page.getByRole('alert').filter({ hasText: 'does-not-exist' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
      // Starting from All work carries its goal into /new without the stale project link.
      const allWork = await openAllWork(page);
      await allWork.getByRole('textbox', { name: 'New workspace goal' }).fill(task);
      await allWork.getByRole('button', { name: 'Start', exact: true }).click();
      await expect(page).toHaveURL(/#\/new$/);
      await expect(page.getByLabel('What do you want to do?')).toHaveValue(task);
      await expect(page.getByRole('alert').filter({ hasText: 'does-not-exist' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeEnabled();

      // Repeated ?repo= params deduplicate, and editing another repo never silently drops an unresolved ?repo= warning.
      await page.goto('/#/new?repo=' + encodeURIComponent('C:\\mock-dev\\api') + '&repo=' + encodeURIComponent('C:\\mock-dev\\api') + '&repo=' + encodeURIComponent('C:\\mock-dev\\missing-repo'));
      await page.getByLabel('What do you want to do?').fill('Check duplicate and missing repo link');
      await expect(page.getByTestId('create-footer')).toContainText('1 repository');
      await expect(page.getByRole('alert').filter({ hasText: 'missing-repo' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
      await page.getByRole('checkbox', { name: 'web' }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'missing-repo' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
      await page.getByRole('button', { name: /Start without it/ }).click();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeEnabled();

      // Combining ?project= with an unresolved ?repo= and editing the group preserves the missing-repo warning until cleared.
      await page.goto('/#/new?project=deep-group&repo=' + encodeURIComponent('C:\\mock-dev\\missing-repo'));
      await page.getByLabel('What do you want to do?').fill('Check combined group and missing repo link');
      await expect(page.getByRole('alert').filter({ hasText: 'missing-repo' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
      await page.getByRole('checkbox', { name: 'web' }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'missing-repo' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
      await page.getByRole('button', { name: /Start without it/ }).click();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeEnabled();

      // Selecting a saved group with an out-of-scan repo and removing the scanned repo must preserve the out-of-scan repo.
      await page.getByRole('button', { name: /Hide repository list/ }).click();
      await page.getByRole('button', { name: /Deep Group/ }).click();
      await expect(page.getByTestId('create-footer')).toContainText('2 repositories');
      await page.getByRole('button', { name: 'Remove api' }).click();
      await expect(page.getByTestId('create-footer')).toContainText('1 repository');
      await expect(page.getByTestId('create-footer')).toContainText('external-svc');

      await page.getByRole('button', { name: 'Create workspace' }).click();
      await expect.poll(() => payload).not.toBeNull();
      expect(payload.repos).toEqual([
        { name: 'external-svc', path: 'C:\\mock-dev\\nested\\deep\\external-svc', defaultBranch: 'develop' },
      ]);
    });

    test('More options opens, auto-scrolls settings above the sticky footer, and closes on click, Space, or Enter', async ({ page }) => {
      await listSkills(page);
      await page.setViewportSize({ width: 1100, height: 700 });
      await page.goto('/#/new');
      const more = page.getByRole('button', { name: /More options/ });
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await more.click();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('radiogroup', { name: 'Default AI tool' })).toBeVisible();
      await expect(page.getByRole('radio', { name: /Reference checkouts/ })).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByLabel('Work type')).toHaveValue('feature');
      // Repository updates stay hidden when no repositories are attached.
      await expect(page.getByRole('checkbox', { name: /Fast-forward/ })).toHaveCount(0);
      await expect(page.getByRole('checkbox', { name: 'Select Work lifecycle' })).not.toBeChecked();
      await expect(page.getByRole('combobox', { name: 'Teamwork strategy' })).toContainText('None');

      // Auto-scroll brings AI tool and Git mode cards cleanly above the sticky footer even on a 700px laptop screen.
      await expect.poll(async () => {
        const footerBox = await page.getByTestId('create-footer').boundingBox();
        const gitModeBox = await page.getByRole('radio', { name: /Reference checkouts/ }).boundingBox();
        return Boolean(footerBox && gitModeBox && gitModeBox.y >= 0 && gitModeBox.y + gitModeBox.height <= footerBox.y + 1);
      }).toBe(true);

      await more.focus();
      await page.keyboard.press('Enter');
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('radiogroup', { name: 'Default AI tool' })).toBeHidden();
      await page.keyboard.press('Space');
      await expect(more).toHaveAttribute('aria-expanded', 'true');
    });

    test('the closed button lists what was changed inside, so nothing set there is out of sight', async ({ page }) => {
      await listSkills(page);
      await page.goto('/#/new');
      const more = page.getByRole('button', { name: /More options/ });
      await more.click();
      await page.getByRole('radio', { name: /New branch & worktree/ }).click();
      await page.getByLabel('Work type').selectOption('bug');
      await page.getByRole('checkbox', { name: 'Select Code review' }).check();
      await page.getByRole('radiogroup', { name: 'Default AI tool' }).getByRole('radio', { name: 'Codex', exact: true }).click();
      await more.click();
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(more).toContainText('Changed: New worktrees, Bug fix, Starts with Codex, 1 skill');
      // Reopening shows the same choices: closing never throws them away.
      await more.click();
      await expect(page.getByRole('checkbox', { name: 'Select Code review' })).toBeChecked();
      await expect(page.getByLabel('Work type')).toHaveValue('bug');
    });

    test('with no name typed, new worktrees get a name and a branch from the task', async ({ page }) => {
      await mockCompletedCreationStream(page);
      await listSkills(page);
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'feature/fix-invoice-rounding' } });
      });
      await page.goto('/#/new');
      await openMoreOptions(page);
      await page.getByRole('radio', { name: /New branch & worktree/ }).click();
      await expect(page.getByLabel('Feature branch')).toHaveAttribute('placeholder', 'feature/my-work');
      await openRepositories(page);
      await page.getByRole('checkbox', { name: 'web' }).click();
      await page.getByLabel('What do you want to do?').fill('Fix invoice rounding');
      await expect(page.getByLabel('Feature branch')).toHaveAttribute('placeholder', 'feature/fix-invoice-rounding');
      await page.getByRole('button', { name: 'Create workspace' }).click();
      await expect.poll(() => payload).not.toBeNull();
      expect(payload).toMatchObject({ mode: 'worktree', name: 'Fix invoice rounding', branchName: 'feature/fix-invoice-rounding', description: 'Fix invoice rounding' });
    });

    test('Create stays off until there is a task or a name, and says what is missing on Enter', async ({ page }) => {
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'x' } });
      });
      await page.goto('/#/new');
      const create = page.getByRole('button', { name: 'Create workspace' });
      await expect(create).toBeDisabled();
      // Enter in the name field with nothing to name the workspace from says so, and creates nothing.
      await page.getByLabel('Workspace name').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: 'Say what you want to do, or give the workspace a name' })).toBeVisible();
      expect(payload).toBeNull();
      await page.getByLabel('What do you want to do?').fill('Anything');
      await expect(create).toBeEnabled();
      await expect(page.getByRole('alert').filter({ hasText: 'Say what you want to do' })).toHaveCount(0);
    });

    test('a branch that cannot be built from the name opens More options and focuses the branch field', async ({ page }) => {
      await mockCompletedCreationStream(page);
      let payload: any = null;
      await page.route('**/api/workspace', async (route) => {
        payload = route.request().postDataJSON();
        await route.fulfill({ json: { success: true, jobId: 'feature/own-branch' } });
      });
      await page.goto('/#/new');
      const more = page.getByRole('button', { name: /More options/ });
      await more.click();
      await page.getByRole('radio', { name: /New branch & worktree/ }).click();
      await more.click();
      await expect(more).toHaveAttribute('aria-expanded', 'false');

      await openRepositories(page);
      await page.getByRole('checkbox', { name: 'api' }).click();
      await page.getByLabel('Workspace name').fill('###');
      const create = page.getByRole('button', { name: 'Create workspace' });
      await expect(create).toBeEnabled();
      await create.click();

      // The field that needs attention is under More options: it opens, takes focus and clears the sticky footer.
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      const branch = page.getByLabel('Feature branch');
      const branchError = page.getByRole('alert').filter({ hasText: 'need a branch name' });
      await expect(branch).toBeFocused();
      await expect(branch).toHaveAttribute('aria-invalid', 'true');
      await expect(branchError).toBeVisible();
      await expect.poll(async () => {
        const footerBox = await page.getByTestId('create-footer').boundingBox();
        const branchBox = await branch.boundingBox();
        const errorBox = await branchError.boundingBox();
        return Boolean(
          footerBox && branchBox && errorBox
          && branchBox.y >= 0 && errorBox.y + errorBox.height <= footerBox.y + 1,
        );
      }).toBe(true);
      expect(payload).toBeNull();

      // Even with zero repositories attached, an invalid Git branch name is caught before submitting.
      await page.getByRole('checkbox', { name: 'api' }).click();
      await expect(page.getByTestId('create-footer')).toContainText('No repositories attached');
      await branch.fill('feature/bad branch');
      await create.click();
      await expect(branch).toBeFocused();
      await expect(branch).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByRole('alert').filter({ hasText: 'valid Git branch name' })).toBeVisible();
      expect(payload).toBeNull();

      await branch.fill('feature/own-branch');
      await expect(page.getByRole('alert').filter({ hasText: 'valid Git branch name' })).toHaveCount(0);
      await create.click();
      await expect.poll(() => payload?.branchName).toBe('feature/own-branch');
      expect(payload.name).toBe('###');
      expect(payload.repos).toEqual([]);
    });

    test('with repositories already chosen by the link, the keyboard starts on the task', async ({ page }) => {
      await page.goto('/#/new?repo=' + encodeURIComponent('C:\\mock-dev\\api'));
      await expect(page.getByRole('checkbox', { name: 'api' })).toBeChecked();
      await expect(page.getByLabel('What do you want to do?')).toBeFocused();
    });

    test('distinguishes duplicate repository names by path, blocks colliding selections, and lets the user resolve them', async ({ page }) => {
      await page.route('**/api/repos', (route) => route.fulfill({ json: [
        { name: 'api', path: 'C:\\mock-dev\\team-a\\api', defaultBranch: 'main' },
        { name: 'api', path: 'C:\\mock-dev\\team-b\\api', defaultBranch: 'main' },
      ] }));
      await page.goto('/#/new');
      await page.getByLabel('What do you want to do?').fill('Pick one of two api checkouts');
      await openRepositories(page);
      const teamA = page.getByRole('checkbox', { name: 'api (C:\\mock-dev\\team-a\\api)' });
      const teamB = page.getByRole('checkbox', { name: 'api (C:\\mock-dev\\team-b\\api)' });
      await teamA.click();
      await teamB.click();
      await expect(page.getByRole('alert').filter({ hasText: 'Two selected repositories share the name api' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
      await page.getByRole('button', { name: /Hide repository list/ }).click();
      const removeA = page.getByRole('button', { name: 'Remove api (C:\\mock-dev\\team-a\\api)' });
      const removeB = page.getByRole('button', { name: 'Remove api (C:\\mock-dev\\team-b\\api)' });
      await expect(removeA).toBeVisible();
      await expect(removeB).toBeVisible();
      await removeA.click();
      const remainingRemove = page.getByRole('button', { name: 'Remove api' });
      await expect(remainingRemove).toBeFocused();
      await expect(page.getByRole('button', { name: 'Create workspace' })).toBeEnabled();
      await remainingRemove.click();
      await expect(page.getByRole('button', { name: /Choose repositories/ })).toBeFocused();
      await openRepositories(page);
      await expect(teamA).not.toBeChecked();
      await expect(teamB).not.toBeChecked();
    });
  });
});
