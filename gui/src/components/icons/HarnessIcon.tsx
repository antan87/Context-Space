import { TerminalSquare } from 'lucide-react';
import { harnessLook } from '../../harnesses/catalogue.js';
import { harnessName } from './harnessNames.js';

export { harnessName };

/** Logos identify the chosen tool; generic window/workspace actions stay neutral. */
export function HarnessIcon({ harness, className = 'size-4' }: { harness: string; className?: string }) {
  const Icon = harnessLook(harness)?.Icon ?? TerminalSquare;
  return <Icon className={className} aria-hidden="true" />;
}
