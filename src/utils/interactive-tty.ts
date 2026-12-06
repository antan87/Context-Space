/**
 * @module utils/interactive-tty
 * Guards interactive terminal prompts against non-TTY streams and 0x0 PTYs.
 *
 * Without a TTY, `@inquirer/prompts` immediately hits EOF and throws `ExitPromptError`
 * ("User force closed"), which used to exit 0 with "Cancelled.". With a 0x0 PTY
 * (`columns === 0` or `rows === 0`), `@inquirer/core`'s screen manager spins at ~70% CPU
 * redrawing forever. Checking upfront fails fast with exit code 1 and clear flag guidance.
 */

export interface TtyStreams {
  stdin?: { isTTY?: boolean };
  stdout?: { isTTY?: boolean; columns?: number; rows?: number };
}

export type TtyCheckResult =
  | { ok: true }
  | { ok: false; reason: 'no-tty' | 'zero-size' };

export function checkInteractiveTty(streams: TtyStreams = {}): TtyCheckResult {
  const stdin = streams.stdin ?? process.stdin;
  const stdout = streams.stdout ?? process.stdout;
  if (!stdin.isTTY || !stdout.isTTY) {
    return { ok: false, reason: 'no-tty' };
  }
  if (
    (typeof stdout.columns === 'number' && stdout.columns <= 0)
    || (typeof stdout.rows === 'number' && stdout.rows <= 0)
  ) {
    return { ok: false, reason: 'zero-size' };
  }
  return { ok: true };
}

export function assertInteractiveTty(
  nonInteractiveHint: string,
  streams?: TtyStreams,
): void {
  const check = checkInteractiveTty(streams);
  if (check.ok) return;
  if (check.reason === 'zero-size') {
    throw new Error(
      `Interactive prompts cannot run in a 0x0 terminal (columns=0 or rows=0). Resize the terminal, or run non-interactively:\n  ${nonInteractiveHint}`,
    );
  }
  throw new Error(
    `Interactive prompts require a terminal (TTY). Run non-interactively with flags instead:\n  ${nonInteractiveHint}`,
  );
}
