import { afterEach, expect, it, vi } from 'vitest';
import { detectClaudeCliStatus } from '../harnesses/cliAvailability.js';

vi.mock('../harnesses/cliAvailability.js', () => ({ detectClaudeCliStatus: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.resetModules();
});

it('caches the status for five seconds after the probe finishes and then checks again', async () => {
  vi.useFakeTimers();
  const detect = vi.mocked(detectClaudeCliStatus).mockImplementationOnce(() => {
    vi.advanceTimersByTime(5_000);
    return { installed: true, usable: false };
  }).mockReturnValue({ installed: true, usable: true });
  const { isClaudeCliUsableForDesktopTransfer } = await import('./claude-desktop-availability.js');

  expect(isClaudeCliUsableForDesktopTransfer()).toBe(false);
  vi.advanceTimersByTime(4_999);
  expect(isClaudeCliUsableForDesktopTransfer()).toBe(false);
  expect(detect).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(1);
  expect(isClaudeCliUsableForDesktopTransfer()).toBe(true);
  expect(detect).toHaveBeenCalledTimes(2);
});

it('retries a failed probe on the next call', async () => {
  vi.mocked(detectClaudeCliStatus).mockImplementationOnce(() => {
    throw new Error('probe failed');
  }).mockReturnValue({ installed: true, usable: true });
  const { isClaudeCliUsableForDesktopTransfer } = await import('./claude-desktop-availability.js');

  expect(isClaudeCliUsableForDesktopTransfer).toThrow('probe failed');
  expect(isClaudeCliUsableForDesktopTransfer()).toBe(true);
});
