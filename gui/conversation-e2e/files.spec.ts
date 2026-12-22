import { test, expect, type Page } from '@playwright/test';

const route = '/api/workspace/files/conversation';
const conversation = (page: Page) => page.getByRole('region', { name: 'Conversation', exact: true });
const message = (page: Page) => conversation(page).getByRole('textbox', { name: 'Message', exact: true });
const attached = (page: Page) => conversation(page).getByRole('list', { name: 'Attached files' });
const sendButton = (page: Page) => conversation(page).getByRole('button', { name: 'Send', exact: true });
const loaded = (page: Page, name: string) => expect.poll(() => conversation(page).getByRole('img', { name, exact: true }).last()
  .evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

/** A paste or a drop as the browser fires it, with a real picture drawn here. */
async function give(page: Page, kind: 'paste' | 'drop', { names = [], text = {} }: { names?: string[]; text?: Record<string, string> }) {
  const target = kind === 'paste' ? message(page) : conversation(page);
  return target.evaluate(async (element, { kind, names, text }) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
    const pen = canvas.getContext('2d')!;
    pen.fillStyle = '#0966d3';
    pen.fillRect(0, 0, 320, 180);
    const data = new DataTransfer();
    for (const [type, value] of Object.entries(text)) data.setData(type, value);
    for (const [index, name] of names.entries()) {
      pen.fillStyle = '#fff';
      pen.fillRect(20, 20 + index * 40, 200, 20);
      const picture = await new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!), 'image/png'));
      data.items.add(name.endsWith('.png') ? new File([picture], name, { type: 'image/png' }) : new File([`text of ${name}`], name));
    }
    const event = kind === 'paste' ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
      : new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }, { kind, names, text });
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', (request) => {
    const { pathname } = new URL(request.request().url());
    return request.request().method() === 'GET' || pathname.startsWith(route) || pathname === '/api/terminals/bootstrap' || pathname.endsWith('/documents/view-link')
      ? request.fallback() : request.fulfill({ status: 403 });
  });
  await page.routeWebSocket('**/ws/terminal', () => {});
  await page.goto('/#/workspaces/files/chat');
  const start = conversation(page).getByRole('button', { name: 'Start Claude conversation' });
  await expect(start.or(message(page))).toBeVisible();
  if (await start.isVisible()) await start.click();
  await expect(message(page)).toBeVisible();
});

test('pasted, dropped and chosen files stay with the draft, go to the agent and come back after a reload', async ({ page }) => {
  expect(await give(page, 'paste', { names: ['login.png'] })).toBe(true);
  await expect(attached(page).getByText('login.png')).toBeVisible();
  await expect(sendButton(page)).toBeEnabled();
  expect(await give(page, 'drop', { names: ['notes.txt'] })).toBe(true);
  await conversation(page).locator('[data-chat-file-input]').setInputFiles({ name: 'extra.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') });
  await expect(attached(page).getByRole('listitem')).toHaveCount(3);
  await conversation(page).getByRole('button', { name: 'Remove extra.csv' }).click();

  await message(page).fill('Describe the files');
  await page.reload();
  await expect(attached(page).getByRole('listitem')).toHaveCount(2);
  await expect(message(page)).toHaveValue('Describe the files');
  await sendButton(page).click();
  await expect(attached(page)).toHaveCount(0);

  const mine = conversation(page).getByRole('article', { name: 'You' }).last();
  await expect(mine.getByText('Describe the files')).toBeVisible();
  await expect(mine.getByText('contextspace-files')).toHaveCount(0);
  await expect(conversation(page).getByRole('article', { name: 'Claude' }).last()).toContainText('[image/png');
  await page.reload();
  await loaded(page, 'login.png');
  const download = page.waitForEvent('download');
  await mine.getByRole('link', { name: 'Download notes.txt' }).click();
  expect((await download).suggestedFilename()).toBe('notes.txt');

  await mine.getByRole('button', { name: 'Open login.png' }).click();
  await expect(page.getByRole('dialog', { name: 'login.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a picture needs no words, copied cells stay text, and a refused file says why', async ({ page }) => {
  expect(await give(page, 'paste', { names: ['cells.png'], text: { 'text/plain': 'A1', 'text/html': '<table></table>' } })).toBe(false);
  await expect(attached(page)).toHaveCount(0);
  await give(page, 'paste', { names: Array.from({ length: 11 }, (_, index) => `${index}.txt`) });
  await expect(conversation(page).getByText('Attach up to 10 files to a message.')).toBeVisible();
  await give(page, 'paste', { names: ['only.png'] });
  await expect(attached(page).getByText('only.png')).toBeVisible();
  await expect(conversation(page).getByText('Attach up to 10 files to a message.')).toHaveCount(0);
  // Send waits until the file is saved.
  await expect(sendButton(page)).toBeEnabled();
  await message(page).press('Enter');
  await expect(conversation(page).getByRole('article', { name: 'You' }).last().getByRole('button', { name: 'Open only.png' })).toBeVisible();
});

test('files wait with a queued message', async ({ page }) => {
  await message(page).fill('Wait here');
  await sendButton(page).click();
  await expect(conversation(page).getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await give(page, 'paste', { names: ['later.png'] });
  await expect(attached(page).getByText('later.png')).toBeVisible();
  await message(page).fill('Describe the files');
  await conversation(page).getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(conversation(page).getByRole('region', { name: 'Queued messages' })).toContainText('later.png');
  await conversation(page).getByRole('button', { name: 'Send now (stops this turn)' }).click();
  await conversation(page).getByRole('button', { name: 'Stop and send' }).click();
  await expect(conversation(page).getByRole('article', { name: 'You' }).last().getByRole('button', { name: 'Open later.png' })).toBeVisible();
});

test('pictures and files from the agent show in the chat and open beside it', async ({ page }) => {
  await message(page).fill('Send a picture');
  await sendButton(page).click();
  await expect(conversation(page).getByText('That was the picture.')).toBeVisible();
  await expect(conversation(page).getByRole('button', { name: /^Open picture-/ })).toHaveCount(2);
  // A picture gets its height after the chat scrolled to it; the chat must still end up at its end.
  await expect(conversation(page).getByRole('button', { name: /^Open picture-/ }).last()).toBeInViewport({ ratio: 1 });

  await message(page).fill('Write a report');
  await sendButton(page).click();
  await loaded(page, 'Notes');
  await loaded(page, 'chart.png');
  await expect(conversation(page).getByText('[image: Gone]')).toBeVisible();
  await expect(conversation(page).getByText('[image: Tracker]')).toBeVisible();
  await expect(conversation(page).getByRole('button', { name: 'Open build.ts' })).toHaveCount(0);
  await conversation(page).getByRole('button', { name: 'Open report.html' }).click();
  await expect(page.getByTitle('Preview of report.html')).toBeVisible();
  await expect(conversation(page).getByRole('link', { name: 'the report' })).toBeVisible();
});
