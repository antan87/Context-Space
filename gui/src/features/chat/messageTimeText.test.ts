import { expect, it } from 'vitest';
import { messageTime } from './messageTimeText.js';

const today = new Date(2026, 11, 30).getTime();
const at = (year: number, month: number, day: number) => new Date(year, month, day, 14, 32).getTime();
const time = new Date(at(2026, 11, 30)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

it('says the time, and the day when it is not today', () => {
  expect(messageTime(at(2026, 11, 30), today)).toBe(time);
  expect(messageTime(at(2026, 11, 29), today)).toBe(`Yesterday ${time}`);
  expect(messageTime(at(2026, 11, 7), today)).toMatch(/7.*, /);
  expect(messageTime(at(2026, 11, 7), today)).not.toContain('2026');
  expect(messageTime(at(2025, 11, 30), today)).toContain('2025');
});
