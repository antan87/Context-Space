import { Check, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Menu, MenuItem, MenuPopup, MenuTrigger, Spinner } from '../../design/index.js';
import { usePhonesWithout } from '../../features/settings/phoneAccess.js';
import type { ShowToast } from './types.js';

const LABEL = 'Show on phone';
const TICK_MS = 1_600;
const box = 'relative grid size-7 place-items-center rounded-md border border-border/40 bg-muted/20 transition-colors';
const press = `${box} cursor-pointer text-muted-foreground hover:border-border/70 hover:bg-muted/40 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring`;

/** Lets a connected phone use this workspace too. Nothing when every phone already may, or there is none. */
export function ShowOnPhone({ workspaceId, showToast }: { workspaceId: string; showToast?: ShowToast }) {
  const { phones, add, adding } = usePhonesWithout(workspaceId);
  /** The phone that just got it: a tick in place of the button, for a moment. */
  const [added, setAdded] = useState<string>();
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(undefined), TICK_MS);
    return () => clearTimeout(timer);
  }, [added]);
  const [first] = phones;
  if (!first && !added) return null;
  const show = (phone: NonNullable<typeof first>) => add(phone, {
    onSuccess: () => setAdded(phone.name),
    onError: (error) => showToast?.(error.message, 'error'),
  });
  const icon = adding ? <Spinner className="size-3.5" /> : <>
    <Smartphone aria-hidden="true" size={14} />
    <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary" />
  </>;
  // Someone reading this on a small screen is not at the computer the phones belong to.
  return <div className="hidden sm:contents">
    {added || !first
      ? <span role="status" title={`On ${added}`} className={`${box} text-[var(--state-done)]`}><Check aria-hidden="true" size={14} /><span className="sr-only">On {added}</span></span>
      : phones.length === 1
        ? <button type="button" disabled={adding} aria-label={LABEL} title={LABEL} onClick={() => show(first)} className={press}>{icon}</button>
        : <Menu>
          <MenuTrigger disabled={adding} aria-label={LABEL} title={LABEL} className={press}>{icon}</MenuTrigger>
          <MenuPopup align="end">{phones.map((phone) => <MenuItem key={phone.id} onClick={() => show(phone)}>{phone.name}</MenuItem>)}</MenuPopup>
        </Menu>}
  </div>;
}
