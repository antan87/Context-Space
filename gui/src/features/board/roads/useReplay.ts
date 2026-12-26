/**
 * Plays the roads. The line's place is a CSS variable written straight to the parts that move, so a frame costs no drawing in React and
 * leaves the rest of the page alone; React hears of it only when the line passes a moment ({@link Replay.passed}). The place is kept as
 * a time, so a pane that changes its width or news that comes in while it plays leaves the line where the story is.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { NEAR, bigAt, passedAt, type Moment } from './roadReplay.js';
import type { RoadScale } from './roadScale.js';

/** The whole way without a wait, and how long the line waits at a surprise: shorter when there are many. */
const RUN_MS = 6500;
const WAIT = { most: 1900, least: 700, all: 16_000 };
/** The classes by which a pane says what follows the line, which words say when it is, and which slider sets it. */
const PARTS = { move: 'road-moves', words: 'road-time-words', handle: 'road-handle' };
/** The plan as the person knew it is seen before anything happens to it. */
const START_MS = 600;

export interface Replay {
  /** How many moments the line has passed; null while the roads show now. */
  passed: number | null;
  playing: boolean;
  toggle: () => void;
  pause: () => void;
  /** Puts the line at a place, and stops there. */
  moveTo: (x: number) => void;
  /** To the next or the last moment; with `far`, to the next or the last surprise. */
  walk: (by: 1 | -1, far?: boolean) => void;
}

const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useReplay(paneRef: RefObject<HTMLElement | null>, moments: readonly Moment[], scale: RoadScale, timeText: (at: number) => string): Replay {
  const [passed, setPassed] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  /** Null: now. */
  const time = useRef<number | null>(null);
  const x = useRef(scale.right);

  const place = useCallback((to: number) => {
    const live = to >= scale.right - NEAR;
    x.current = live ? scale.right : Math.max(scale.left, to);
    time.current = live ? null : scale.at(x.current);
    const said = time.current === null ? 'Now' : timeText(time.current);
    const at = x.current.toFixed(1);
    for (const part of paneRef.current?.getElementsByClassName(PARTS.move) ?? []) (part as HTMLElement | SVGElement).style.setProperty('--play', at);
    for (const words of paneRef.current?.getElementsByClassName(PARTS.words) ?? []) words.textContent = said;
    for (const handle of paneRef.current?.getElementsByClassName(PARTS.handle) ?? []) {
      (handle as HTMLInputElement).value = String(x.current);
      handle.setAttribute('aria-valuetext', said);
    }
    setPassed(live ? null : passedAt(moments, x.current));
  }, [paneRef, moments, scale, timeText]);

  useLayoutEffect(() => { place(time.current === null ? scale.right : scale.x(time.current)); }, [place, scale]);

  useEffect(() => {
    if (!playing) return;
    const stops = [...new Set(moments.filter(bigAt).map((m) => m.x))];
    const wait = Math.min(WAIT.most, Math.max(WAIT.least, WAIT.all / Math.max(1, stops.length)));
    const still = calm();
    let frame = 0;
    let timer = 0;
    let last = 0;
    const rest = (ms: number) => { timer = window.setTimeout(() => { last = performance.now(); frame = requestAnimationFrame(move); }, ms); };
    const move = (now: number) => {
      const from = x.current;
      const stop = stops.find((s) => s > from + NEAR);
      // Without motion the line goes from one surprise to the next.
      const to = still ? stop ?? scale.right : from + ((scale.right - scale.left) / RUN_MS) * Math.max(0, now - last);
      last = now;
      const waits = stop !== undefined && stop <= to;
      const next = waits ? stop : to;
      place(next);
      if (next >= scale.right - NEAR) setPlaying(false);
      else if (waits || still) rest(wait);
      else frame = requestAnimationFrame(move);
    };
    rest(x.current <= scale.left + NEAR ? START_MS : 0);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [playing, moments, scale, place]);

  const toggle = useCallback(() => {
    if (!playing && time.current === null) place(scale.left);
    setPlaying(!playing);
  }, [playing, place, scale]);
  const pause = useCallback(() => setPlaying(false), []);
  const moveTo = useCallback((to: number) => { setPlaying(false); place(to); }, [place]);
  const walk = useCallback((by: 1 | -1, far = false) => {
    const at = x.current;
    const places = moments.filter((m) => !far || bigAt(m)).map((m) => m.x);
    const to = by > 0 ? places.find((p) => p > at + NEAR) : places.reverse().find((p) => p < at - NEAR);
    moveTo(to ?? (by > 0 ? scale.right : scale.left));
  }, [moments, scale, moveTo]);

  return { passed, playing, toggle, pause, moveTo, walk };
}
