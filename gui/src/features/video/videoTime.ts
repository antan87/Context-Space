const VIDEO_EXT = /\.(?:mp4|webm|mov|m4v|ogv)$/i;

export function isVideoPath(path: string): boolean {
  return VIDEO_EXT.test(path.trim());
}

export function clampVideoTime(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  if (!Number.isFinite(duration) || duration <= 0) return seconds;
  return Math.min(duration, seconds);
}

/** Formats seconds as `MM:SS.d` (e.g. `00:03.4`). */
export function formatVideoTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const tenthsTotal = Math.floor(safe * 10 + 1e-6);
  const tenths = tenthsTotal % 10;
  const totalSeconds = Math.floor(tenthsTotal / 10);
  const secs = totalSeconds % 60;
  const mins = Math.floor(totalSeconds / 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function stepVideoFrame(
  current: number,
  deltaFrames: number,
  duration: number,
  fps = 30,
): number {
  const step = deltaFrames / (fps > 0 ? fps : 30);
  return clampVideoTime(current + step, duration);
}

export function formatVideoCommentForChat(
  path: string,
  timeSeconds: number,
  comment: string,
): string {
  return `Regarding \`${path}\` @ \`${formatVideoTime(timeSeconds)}\`: ${comment.trim()}`;
}
