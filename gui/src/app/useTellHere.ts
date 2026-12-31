import { useEffect } from 'react';
import { dashboardSessionFetch } from '../features/terminal/client.js';

const EVERY_MS = 60_000;
/** No phone wants to be rung now, so it is enough to ask that now and then. */
const NOBODY_MS = 10 * 60_000;
const SIGNS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;

/** Tells at most once a minute that the person does something. `tell` answers whether a phone wants to be rung now. */
export function tellWhenHere(where: EventTarget, tell: () => Promise<boolean>): () => void {
  let next = 0;
  const sign = () => {
    const now = Date.now();
    if (now < next) return;
    next = now + EVERY_MS;
    tell().catch(() => false).then((ringing) => { if (!ringing) next = now + NOBODY_MS; });
  };
  for (const name of SIGNS) where.addEventListener(name, sign, { capture: true, passive: true });
  return () => { for (const name of SIGNS) where.removeEventListener(name, sign, { capture: true }); };
}

/** So the person's phone is not rung for what they can see in this window. It stays on this computer. */
export function useTellHere(phones: boolean): void {
  useEffect(() => (phones ? tellWhenHere(window, async () => {
    const response = await dashboardSessionFetch('/api/phones/here', { method: 'POST' });
    return (await response.json() as { ringing?: boolean }).ringing === true;
  }) : undefined), [phones]);
}
