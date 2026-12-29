import { describe, expect, it } from 'vitest';
import {
  clampVideoTime,
  formatVideoCommentForChat,
  formatVideoTime,
  isVideoPath,
  stepVideoFrame,
} from './videoTime.js';

describe('videoTime', () => {
  it('detects supported video extensions', () => {
    expect(isVideoPath('demos/onboarding.mp4')).toBe(true);
    expect(isVideoPath('recordings/clip.WEBM')).toBe(true);
    expect(isVideoPath('captures/tour.mov')).toBe(true);
    expect(isVideoPath('promo.m4v')).toBe(true);
    expect(isVideoPath('intro.ogv')).toBe(true);
    expect(isVideoPath('notes.md')).toBe(false);
    expect(isVideoPath('shot.png')).toBe(false);
  });

  it('formats MM:SS.d timecodes, clamps, and steps frames', () => {
    expect(formatVideoTime(0)).toBe('00:00.0');
    expect(formatVideoTime(3.42)).toBe('00:03.4');
    expect(formatVideoTime(65.9)).toBe('01:05.9');
    expect(formatVideoTime(-5)).toBe('00:00.0');
    expect(formatVideoTime(Number.NaN)).toBe('00:00.0');

    expect(clampVideoTime(-1, 10)).toBe(0);
    expect(clampVideoTime(15, 10)).toBe(10);
    expect(stepVideoFrame(1, 1, 10, 30)).toBeCloseTo(1 + 1 / 30, 5);
    expect(stepVideoFrame(0.01, -1, 10, 30)).toBe(0);
    expect(stepVideoFrame(9.99, 1, 10, 30)).toBe(10);
  });

  it('formats timestamp comments for Chat', () => {
    expect(formatVideoCommentForChat('demos/v2.mp4', 9.14, '  Slow down transition  '))
      .toBe('Regarding `demos/v2.mp4` @ `00:09.1`: Slow down transition');
  });
});
