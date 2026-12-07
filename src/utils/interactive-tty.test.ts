import { describe, expect, it } from 'vitest';
import { assertInteractiveTty, checkInteractiveTty } from './interactive-tty.js';

describe('interactive-tty guard', () => {
  it('accepts a normal sized TTY', () => {
    expect(checkInteractiveTty({ stdin: { isTTY: true }, stdout: { isTTY: true, columns: 120, rows: 40 } })).toEqual({ ok: true });
    expect(() => assertInteractiveTty('ctxspace create --branch x --yes', { stdin: { isTTY: true }, stdout: { isTTY: true, columns: 80, rows: 24 } })).not.toThrow();
  });

  it('rejects non-TTY stdin or stdout with clear non-interactive hint', () => {
    expect(checkInteractiveTty({ stdin: { isTTY: false }, stdout: { isTTY: true } })).toEqual({ ok: false, reason: 'no-tty' });
    expect(checkInteractiveTty({ stdin: { isTTY: true }, stdout: { isTTY: false } })).toEqual({ ok: false, reason: 'no-tty' });
    expect(() => assertInteractiveTty('ctxspace create --branch x --yes', { stdin: { isTTY: false }, stdout: { isTTY: false } }))
      .toThrow(/Interactive prompts require a terminal \(TTY\)[\s\S]*ctxspace create --branch x --yes/);
  });

  it('rejects 0x0 terminal dimensions before inquirer can enter a redraw loop', () => {
    expect(checkInteractiveTty({ stdin: { isTTY: true }, stdout: { isTTY: true, columns: 0, rows: 24 } })).toEqual({ ok: false, reason: 'zero-size' });
    expect(checkInteractiveTty({ stdin: { isTTY: true }, stdout: { isTTY: true, columns: 80, rows: 0 } })).toEqual({ ok: false, reason: 'zero-size' });
    expect(() => assertInteractiveTty('ctxspace create --branch x --yes', { stdin: { isTTY: true }, stdout: { isTTY: true, columns: 0, rows: 0 } }))
      .toThrow(/0x0 terminal/);
  });
});
