import { afterEach, expect, it, vi } from 'vitest';
import { detectClaudeCliStatus } from '../harnesses/cliAvailability.js';

vi.mock('../harnesses/cliAvailability.js', () => ({
  CLI_PROBE_POSITIVE_TTL_MS: 5_000,
  CLI_PROBE_NEGATIVE_TTL_MS: 1_000,
  detectClaudeCliStatus: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.resetModules();
});

it('caches a positive status for five seconds after the probe finishes and then checks again', async () => {
  vi.useFakeTimers();
  const detect = vi.mocked(detectClaudeCliStatus).mockImplementationOnce(async () => {
    vi.advanceTimersByTime(5_000);
    return { usable: true };
  }).mockResolvedValue({ usable: false });
  const { isClaudeCliUsableForDesktopTransfer } = await import('./claude-desktop-availability.js');

  await expect(isClaudeCliUsableForDesktopTransfer()).resolves.toBe(true);
  vi.advanceTimersByTime(4_999);
  await expect(isClaudeCliUsableForDesktopTransfer()).resolves.toBe(true);
  expect(detect).toHaveBeenCalledTimes(1);
  expect(detect).toHaveBeenCalledWith({ refresh: true });

  vi.advanceTimersByTime(1);
  await expect(isClaudeCliUsableForDesktopTransfer()).resolves.toBe(false);
  expect(detect).toHaveBeenCalledTimes(2);
});

it('caches a negative status for only one second and supports explicit refresh', async () => {
  vi.useFakeTimers();
  const detect = vi.mocked(detectClaudeCliStatus)
    .mockResolvedValueOnce({ usable: false })
    .mockResolvedValueOnce({ usable: true })
    .mockResolvedValueOnce({ usable: false });
  const { isClaudeCliUsableForDesktopTransfer } = await import('./claude-desktop-availability.js');

  await expect(isClaudeCliUsableForDesktopTransfer()).resolves.toBe(false);
  vi.advanceTimersByTime(999);
  await expect(isClaudeCliUsableForDesktopTransfer()).resolves.toBe(false);
  expect(detect).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(1);
  await expect(isClaudeCliUsableForDesktopTransfer()).resolves.toBe(true);
  expect(detect).toHaveBeenCalledTimes(2);

  await expect(isClaudeCliUsableForDesktopTransfer({ refresh: true })).resolves.toBe(false);
  expect(detect).toHaveBeenCalledTimes(3);
});

it('coalesces concurrent callers into a single probe', async () => {
  let resolveProbe!: (value: { usable: boolean }) => void;
  const detect = vi.mocked(detectClaudeCliStatus).mockImplementationOnce(
    () => new Promise((resolve) => { resolveProbe = resolve; }),
  );
  const { isClaudeCliUsableForDesktopTransfer } = await import('./claude-desktop-availability.js');

  const first = isClaudeCliUsableForDesktopTransfer();
  const second = isClaudeCliUsableForDesktopTransfer();
  expect(detect).toHaveBeenCalledTimes(1);
  resolveProbe({ usable: true });

  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
});

it('retries a failed probe on the next call', async () => {
  vi.mocked(detectClaudeCliStatus)
    .mockRejectedValueOnce(new Error('probe failed'))
    .mockResolvedValue({ usable: true });
  const { isClaudeCliUsableForDesktopTransfer } = await import('./claude-desktop-availability.js');

  await expect(isClaudeCliUsableForDesktopTransfer()).rejects.toThrow('probe failed');
  await expect(isClaudeCliUsableForDesktopTransfer()).resolves.toBe(true);
});
