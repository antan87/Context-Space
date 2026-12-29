import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { openWorkspaceMenu } from './workspaceMenu';

const work = (index: number) => ({
  id: `w${index}`, branchName: `w${index}`, name: `Work number ${index}`, description: '', repos: [], assistants: [],
  workspacePath: `/ws/w${index}`, createdAt: '2026-09-24T00:00:00Z',
});
const created = { ...work(0), id: 'invoices', branchName: 'invoices', name: 'Download all invoices' };
test.use({ workspacesData: [[created, ...Array.from({ length: 95 }, (_, index) => work(index + 1))], { option: true }], viewport: { width: 1440, height: 900 } });

/** Creation ends when `finishCreation` is called on the page. Like the server, it also tells a page that connects after that. */
async function mockCreation(page: Page) {
  await page.addInitScript(() => {
    const open = new Set<{ url: string; send: (data: object) => void }>();
    const Real = window.EventSource;
    const end = { status: 'completed', steps: [], feature: { id: 'invoices' }, workspacePath: '/ws/invoices' };
    let ended = false;
    class Creation extends EventTarget {
      onerror = null;
      readyState = 1;
      me: { url: string; send: (data: object) => void };
      constructor(url: string) {
        super();
        this.me = { url, send: (data) => this.dispatchEvent(new MessageEvent('progress', { data: JSON.stringify(data) })) };
        open.add(this.me);
        if (ended) setTimeout(() => this.me.send(end));
      }
      close() { open.delete(this.me); }
    }
    (window as any).EventSource = function (url: string, init?: EventSourceInit) { return url.includes('create-stream') ? new Creation(url) : new Real(url, init); };
    (window as any).EventSource.CLOSED = 2;
    (window as any).finishCreation = () => { ended = true; for (const one of [...open]) one.send(end); };
  });
  await page.route('**/api/workspace', (route) => route.fulfill({ json: { success: true, jobId: 'invoices' } }));
}

async function mockWorkspaceApi(page: Page, failFirst?: string) {
  const uploads: string[] = [];
  const notes: any[] = [];
  let failed = false;
  await page.route('**/api/workspace/invoices/documents/upload', (route) => {
    const body = route.request().postDataBuffer()!.toString('latin1');
    const name = /name="name"\r\n\r\n([^\r]+)/.exec(body)![1]!;
    expect(body).toContain('artifacts');
    if (name === failFirst && !failed) {
      failed = true;
      return route.fulfill({ status: 500, json: { error: 'No room on the disk' } });
    }
    uploads.push(name);
    return route.fulfill({ json: { name: `artifacts/${name}`, kind: 'markdown', mime: 'text/markdown', size: 4, modifiedAt: '' } });
  });
  await page.route('**/api/workspace/invoices/work', (route) => route.fulfill({ json: { guidance: { revision: 3, documents: [] } } }));
  await page.route('**/api/workspace/invoices/work/documents', (route) => {
    notes.push(route.request().postDataJSON());
    return route.fulfill({ json: { guidance: { revision: 4, documents: [] } } });
  });
  return { uploads, notes };
}

/** Lets files go on the page, or pastes them. */
const give = (page: Page, how: 'drop' | 'paste', files: string[]) => page.evaluate(([kind, names]) => {
  const data = new DataTransfer();
  for (const name of names as string[]) data.items.add(new File(['text'], name, { type: name.endsWith('.png') ? 'image/png' : 'text/plain' }));
  document.body.dispatchEvent(kind === 'drop'
    ? new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })
    : new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, [how, files] as const);

test('a new workspace starts from the menu with files, a pasted picture and a link', async ({ page }, testInfo) => {
  await mockCreation(page);
  const { uploads, notes } = await mockWorkspaceApi(page);
  await page.goto('/#/workspaces/w1/overview');
  const menu = await openWorkspaceMenu(page);
  await menu.getByRole('link', { name: 'New workspace' }).click();
  await expect(page).toHaveURL(/#\/new$/);

  await page.getByLabel('What do you want to do?').fill('Download all invoices');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose files' }).click();
  await (await chooser).setFiles([{ name: 'brief.md', mimeType: 'text/markdown', buffer: Buffer.from('text') }]);
  await give(page, 'drop', ['notes.txt', 'tool.exe']);
  await expect(page.getByRole('alert')).toContainText('tool.exe');
  await give(page, 'paste', ['image.png']);
  const list = page.getByRole('list', { name: 'Artifacts to add' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await list.getByRole('button', { name: 'Remove notes.txt' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);

  await page.getByLabel('Link to add').fill('javascript:alert(1)');
  await page.getByLabel('Link to add').press('Enter');
  await expect(page.getByRole('alert')).toHaveText('That does not look like a web link.');
  // A link that is typed and not added still comes along.
  await page.getByLabel('Link to add').fill('example.com/tickets/412');
  const axe = await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag22aa']).analyze();
  expect(axe.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('new-workspace.png') });

  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Setting up your workspace…' })).toBeVisible();
  expect(uploads).toEqual([]);
  await page.evaluate(() => (window as any).finishCreation());
  await expect(page).toHaveURL(/#\/workspaces\/invoices/);
  await expect(page.getByRole('status').filter({ hasText: '3 artifacts added' })).toBeVisible();
  expect(uploads).toEqual(['brief.md', 'pasted-picture.png']);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ revision: 3, title: 'Artifacts to start from' });
  expect(notes[0].content).toContain('- artifacts/brief.md');
  expect(notes[0].content).toContain('- <https://example.com/tickets/412>');
  await expect(page.getByText('3 artifacts added')).toHaveCount(0, { timeout: 8000 });
});

test('artifacts follow when the person leaves the page, and a failed one can be tried again', async ({ page }) => {
  await mockCreation(page);
  const { uploads, notes } = await mockWorkspaceApi(page, 'b.txt');
  await page.goto('/#/new');
  await page.getByLabel('What do you want to do?').fill('Download all invoices');
  await give(page, 'drop', ['a.txt', 'b.txt']);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Setting up your workspace…' })).toBeVisible();
  await page.goto('/#/projects');
  // The browser keeps the files, so it has nothing to ask when the page is closed.
  await expect.poll(() => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
  await page.evaluate(() => (window as any).finishCreation());

  const problem = page.getByRole('alert').filter({ hasText: '1 of 2 artifacts could not be added to Download all invoices' });
  await expect(problem).toContainText('b.txt: No room on the disk');
  expect(uploads).toEqual(['a.txt']);
  await problem.getByRole('button', { name: 'Try again' }).click();
  await expect(problem).toHaveCount(0);
  // The problem goes as soon as the second try starts; the AI is told when the file is there.
  await expect.poll(() => notes.length).toBe(2);
  expect(uploads).toEqual(['a.txt', 'b.txt']);
});

test('a reload loses no artifact, neither while the workspace is created nor after a failure', async ({ page, context }) => {
  await mockCreation(page);
  const { uploads, notes } = await mockWorkspaceApi(page, 'b.txt');
  await page.goto('/#/new');
  await page.getByLabel('What do you want to do?').fill('Download all invoices');
  await give(page, 'drop', ['a.txt', 'b.txt']);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Setting up your workspace…' })).toBeVisible();
  const kept = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await expect.poll(kept).toBe(true);
  await page.goto('/#/projects');
  await page.reload();
  expect(uploads).toEqual([]);

  // Another window sees that this one adds them, and leaves them alone.
  const other = await context.newPage();
  const second = await mockWorkspaceApi(other);
  await mockCreation(other);
  await other.goto(page.url());
  await other.evaluate(() => (window as any).finishCreation());

  await page.evaluate(() => (window as any).finishCreation());
  const problem = page.getByRole('alert').filter({ hasText: '1 of 2 artifacts could not be added to Download all invoices' });
  await expect(problem).toContainText('b.txt: No room on the disk');
  await expect.poll(kept).toBe(true);
  await page.reload();
  await expect(problem).toContainText('b.txt: No room on the disk');
  await problem.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => notes.length).toBe(2);
  expect(uploads).toEqual(['a.txt', 'b.txt']);
  expect(notes[0].id).not.toBe(notes[1].id);
  expect(second).toEqual({ uploads: [], notes: [] });
  await expect(problem).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(problem).toHaveCount(0);
});

test('the menu folds older workspaces and shows the first 30 on request', async ({ page }, testInfo) => {
  await page.goto('/#/workspaces/w1/overview');
  const menu = await openWorkspaceMenu(page);
  const list = menu.getByRole('region', { name: 'Workspaces' });
  await expect(list.getByRole('link')).toHaveCount(0);
  await list.getByRole('button', { name: /Other workspaces/ }).click();
  await expect(list.getByRole('link')).toHaveCount(30);
  await page.screenshot({ path: testInfo.outputPath('menu.png') });
  await list.getByRole('button', { name: 'Show 30 more' }).click();
  await expect(list.getByRole('link')).toHaveCount(60);
});

test('"Show more" adds rows also when many workspaces work, and a list that could not be checked says so', async ({ page }) => {
  let broken = false;
  // 40 of the 96 active workspaces work; the remaining 56 fold under Other workspaces.
  await page.route('**/api/conversations/summaries?*', (route) => broken ? route.fulfill({ status: 500, json: { error: 'No' } }) : route.fulfill({
    json: Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`w${index + 2}`, { id: 'c', title: 'c', agent: 'Claude', status: 'working' }])),
  }));
  await page.goto('/#/workspaces/w1/overview');
  let list = (await openWorkspaceMenu(page)).getByRole('region', { name: 'Workspaces' });
  await expect(list.getByRole('link')).toHaveCount(40);
  await list.getByRole('button', { name: /Other workspaces/ }).click();
  await expect(list.getByRole('link')).toHaveCount(70);
  await list.getByRole('button', { name: 'Show 26 more' }).click();
  await expect(list.getByRole('link')).toHaveCount(96);
  await expect(list.getByText('Could not check what the workspaces do')).toHaveCount(0);

  broken = true;
  await page.reload();
  list = (await openWorkspaceMenu(page)).getByRole('region', { name: 'Workspaces' });
  await expect(list.getByText('Could not check what the workspaces do')).toBeVisible();
  await expect(list.getByRole('button', { name: /Other workspaces/ })).toHaveCount(0);
  await expect(list.getByRole('link')).toHaveCount(30);
});
