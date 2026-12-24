import { describe, expect, it } from 'vitest';
import type { AccountUsage, ConversationLimitWindow } from '../../../src/agent/conversation-types.js';
import { usageButton } from './usageButton.js';

const now = Date.parse('2026-12-22T12:00:00Z');
const account = (name: string, ...windows: [string, number, ConversationLimitWindow['status']?, number?][]): AccountUsage => ({
  agent: name.toLowerCase(), name, reported: true,
  limits: {
    status: windows.some(([, , status]) => status === 'reached') ? 'reached' : 'ok', resetsAt: null,
    windows: windows.map(([label, usedPercent, status = 'ok', hours = 2]) => ({ label, usedPercent, status, resetsAt: now + hours * 3_600_000 })),
  },
});

describe('usageButton', () => {
  it('says only "Usage" while there is room', () => {
    expect(usageButton([], now)).toEqual({ tone: 'normal', text: 'Usage' });
    expect(usageButton([account('Claude', ['Five-hour limit', 79])], now)).toEqual({ tone: 'normal', text: 'Usage' });
  });

  it('names the fullest close limit', () => {
    expect(usageButton([account('Codex', ['Weekly limit', 82]), account('Claude', ['Five-hour limit', 91])], now))
      .toEqual({ tone: 'near', text: 'Claude 5-hour 91%' });
  });

  it('says when a stopped account is back, and that one model’s limit is only that', () => {
    const out = usageButton([account('Claude', ['Weekly limit', 100, 'reached', 30])], now);
    expect(out.tone).toBe('reached');
    expect(out.text).toMatch(/^Claude back \S+/);
    expect(usageButton([account('Claude', ['Weekly Opus limit', 100, 'reached'])], now))
      .toEqual({ tone: 'reached', text: 'Claude weekly Opus reached' });
  });
});
