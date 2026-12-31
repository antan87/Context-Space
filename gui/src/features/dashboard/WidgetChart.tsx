import { useId, useState } from 'react';
import type { WidgetDrawing, WidgetRow } from '../../../../src/shared/dashboard.js';
import { CodeChart } from './CodeChart.js';
import { chartValues, readable } from './widget.js';

const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
const cell = (row: WidgetRow, key: string) => (Object.hasOwn(row, key) ? row[key] : null);

interface ChartProps {
  draw: WidgetDrawing;
  rows: WidgetRow[];
  compact?: boolean;
}

export function WidgetChart({ draw, rows, compact, title }: ChartProps & { title: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">The source returned no rows.</p>;
  if (draw.kind === 'code') return <CodeChart code={draw.code ?? ''} rows={rows} title={title} compact={compact} />;
  if (draw.kind === 'table') {
    const keys = Object.keys(rows[0]);
    return (
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-left text-xs tabular-nums">
          <thead className="sticky top-0 bg-card text-muted-foreground">
            <tr>
              {keys.map((key) => (
                <th className="p-2 font-medium" key={key}>
                  {key}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-t">
                {keys.map((key) => (
                  <td className="max-w-72 break-words p-2" key={key}>
                    {readable(cell(row, key))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  const result = chartValues(draw, rows);
  if (!result.values)
    return (
      <p role="alert" className="text-sm text-destructive">
        {result.error}
      </p>
    );
  return (
    <>
      <Plot draw={draw} rows={rows} compact={compact} values={result.values} />
      {result.reason && <p className="text-xs text-muted-foreground">Some samples are missing. {result.reason}</p>}
    </>
  );
}

function Plot({ draw, rows, values, compact }: ChartProps & { values: (number | null)[] }) {
  const gradient = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const last = values.length - 1;
  const index = Math.min(last, cursor ?? last);
  const label = (i: number) => readable((draw.label ? cell(rows[i], draw.label) : null) ?? i + 1);
  const bars = draw.kind === 'bars';
  const chart = draw.kind !== 'number' && last > 0;
  const finite = values.filter((v) => v !== null);
  const min = Math.min(...finite),
    max = Math.max(...finite);
  // Normalize before subtraction so that even opposite finite extremes have finite coordinates.
  const scale = Math.max(Math.abs(min), Math.abs(max)) || 1;
  const low = (bars ? Math.min(0, min) : min) / scale;
  const high = (bars ? Math.max(0, max) : max) / scale;
  const x = (i: number) => 1000 * (bars ? (i + 0.5) / values.length : i / (last || 1));
  const y = (v: number) => (high === low ? 60 : 113 - (106 * (v / scale - low)) / (high - low));
  const segments: { x: number; y: number }[][] = [];
  values.forEach((value, i) => {
    if (value === null) return;
    if (i === 0 || values[i - 1] === null) segments.push([]);
    segments[segments.length - 1].push({ x: x(i), y: y(value) });
  });
  const unit = draw.unit || '';
  const selected = values[index];
  const reading = selected === null ? 'No value' : format.format(selected) + unit;

  return (
    <div className="min-w-0 tabular-nums">
      <div className="flex flex-wrap items-baseline gap-2 break-all">
        <strong className="text-3xl font-semibold tracking-tight">
          {selected === null ? '—' : format.format(selected)}
          <span className="ml-1 text-base font-medium">{unit}</span>
        </strong>
        {draw.label && <span className="text-xs text-muted-foreground">{label(index)}</span>}
      </div>
      {chart && (
        <>
          <div className="relative my-2 text-primary">
            <svg
              aria-hidden="true"
              className={compact ? 'h-24 w-full' : 'h-40 w-full'}
              viewBox="0 0 1000 120"
              preserveAspectRatio="none"
            >
              <defs>
                <linearGradient id={gradient} x2="0" y2="1">
                  <stop stopColor="currentColor" stopOpacity=".18" />
                  <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
                </linearGradient>
              </defs>
              {[7, 60, 113].map((v) => (
                <path key={v} d={'M0 ' + v + 'H1000'} className="stroke-border" vectorEffect="non-scaling-stroke" />
              ))}
              {bars
                ? values.map((v, i) =>
                    v === null ? null : (
                      <rect
                        key={i}
                        x={x(i) - 370 / values.length}
                        width={740 / values.length}
                        y={Math.min(y(v), y(0))}
                        height={Math.abs(y(v) - y(0))}
                        fill="currentColor"
                        opacity={index === i ? 1 : 0.7}
                      />
                    ),
                  )
                : segments.map((segment, i) => (
                    <g key={i}>
                      {segment.length === 1 ? (
                        <circle cx={segment[0].x} cy={segment[0].y} r="3" fill="currentColor" />
                      ) : (
                        <>
                          <polygon
                            points={
                              segment[0].x +
                              ',120 ' +
                              segment.map((p) => p.x + ',' + p.y).join(' ') +
                              ' ' +
                              segment[segment.length - 1].x +
                              ',120'
                            }
                            fill={'url(#' + gradient + ')'}
                          />
                          <polyline
                            points={segment.map((p) => p.x + ',' + p.y).join(' ')}
                            stroke="currentColor"
                            fill="none"
                            strokeWidth="2"
                            vectorEffect="non-scaling-stroke"
                          />
                        </>
                      )}
                    </g>
                  ))}
              <path
                d={'M' + x(index) + ' 0V120'}
                stroke="currentColor"
                strokeDasharray="3 4"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <input
              aria-label="Inspect samples"
              aria-valuetext={label(index) + ' · ' + reading}
              type="range"
              min={0}
              max={last}
              value={index}
              className="absolute inset-0 h-full w-full cursor-crosshair opacity-0 focus-visible:opacity-100"
              onChange={(event) => setCursor(Number(event.target.value))}
              onPointerMove={(event) => {
                if (event.pointerType !== 'mouse') return;
                const rect = event.currentTarget.getBoundingClientRect();
                const ratio = (event.clientX - rect.left) / rect.width;
                setCursor(Math.max(0, Math.round(bars ? ratio * values.length - 0.5 : ratio * last)));
              }}
              onPointerLeave={() => setCursor(null)}
              onBlur={() => setCursor(null)}
            />
          </div>
          <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Low {format.format(min)}
              {unit}
            </span>
            <span>
              High {format.format(max)}
              {unit}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
