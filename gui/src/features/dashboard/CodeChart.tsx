import { useEffect, useRef, useState } from 'react';
import type { WidgetRow } from '../../../../src/shared/dashboard.js';
import { useTheme } from '../../app/ThemeProvider.js';
import { drawWithCode } from './drawWithCode.js';

const COLORS = { text: '--foreground', muted: '--muted-foreground', accent: '--primary', line: '--border', good: '--success', bad: '--destructive' } as const;

/** A widget that its own code draws. */
export function CodeChart({ code, rows, title, compact, height = compact ? 160 : 260 }: { code: string; rows: WidgetRow[]; title: string; compact?: boolean; height?: number }) {
  const theme = JSON.stringify(useTheme());
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [drawn, setDrawn] = useState<{ svg?: string; error?: string }>({});
  useEffect(() => {
    // In steps, so that dragging the edge of the panel does not draw it again for every pixel.
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(200, Math.round(entry.contentRect.width / 40) * 40)));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!width) return;
    const stop = new AbortController();
    // After the next frame: a change of theme reaches the page only after this effect.
    const next = requestAnimationFrame(() => {
      const style = getComputedStyle(document.documentElement);
      const colors = Object.fromEntries(Object.entries(COLORS).map(([name, token]) => [name, style.getPropertyValue(token).trim()])) as Record<keyof typeof COLORS, string>;
      drawWithCode(code, { rows, width, height, colors }, stop.signal).then(
        (svg) => setDrawn({ svg }),
        (error: Error) => { if (!stop.signal.aborted) setDrawn({ error: error.message }); },
      );
    });
    return () => { cancelAnimationFrame(next); stop.abort(); };
  }, [code, rows, width, height, theme]);
  return (
    <div ref={box} className="min-w-0">
      {drawn.error ? (
        <p role="alert" className="text-sm text-destructive">This widget’s drawing code failed. {drawn.error}</p>
      ) : drawn.svg ? (
        <img
          className="block h-auto w-full"
          alt={title}
          src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(drawn.svg)}
          onError={() => setDrawn({ error: 'The drawing is not valid SVG.' })}
        />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">Drawing…</p>
      )}
    </div>
  );
}
