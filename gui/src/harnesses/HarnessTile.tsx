import { TerminalSquare } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { harnessLook } from './catalogue.js';

const SIZES = {
  sm: { tile: 'size-5.5', glyph: 'size-2.5', logo: 'size-3.5' },
  md: { tile: 'size-6', glyph: 'size-3', logo: 'size-4' },
};

/** A harness's icon on its own small tile, as session lists show it. Unknown ids get a neutral terminal. */
export function HarnessTile({ harness, size = 'md' }: { harness: string; size?: keyof typeof SIZES }) {
  const look = harnessLook(harness);
  const Icon = look?.Icon ?? TerminalSquare;
  const sizes = SIZES[size];
  return (
    <span className={cn('grid shrink-0 place-items-center rounded-md shadow-2xs', sizes.tile, look?.tile ?? 'border border-border/80 bg-muted p-0.5')}
      title={look?.product}>
      <Icon className={look?.logo || !look ? sizes.logo : sizes.glyph} />
    </span>
  );
}
