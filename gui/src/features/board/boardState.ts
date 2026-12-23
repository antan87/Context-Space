/** What is open on the Board: the Area, and the reader beside it. */

import type { OpenerTarget } from '../workspace-shell/openRequests.js';
import type { ReaderTarget } from './boardActions.js';
import type { ReaderTrail } from './boardReaderTrail.js';

/** The Area that is open. It is still drawn while it closes. */
export type SteppedState = { areaId: string; origin: string; phase: 'open' | 'closing' } | null;

export interface OpenReader {
  target: ReaderTarget;
  request: number;
  trail: ReaderTrail;
  stepSequenceKey?: string;
  trailOpeners?: Array<OpenerTarget | null>;
  restoreOpener?: OpenerTarget | null;
}
