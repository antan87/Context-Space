import { Smartphone } from 'lucide-react';
import { Button, Menu, MenuItem, MenuPopup, MenuTrigger } from '../../design/index.js';
import { usePhonesWithout } from '../../features/settings/phoneAccess.js';
import type { ShowToast } from './types.js';

const LABEL = 'Show on phone';

/** Lets a connected phone use this workspace too. Nothing when every phone already may, or there is none. */
export function ShowOnPhone({ workspaceId, showToast }: { workspaceId: string; showToast?: ShowToast }) {
  const { phones, add, adding } = usePhonesWithout(workspaceId);
  const [first] = phones;
  if (!first) return null;
  const show = (phone: typeof first) => add(phone, {
    onSuccess: () => showToast?.(`${phone.name} can now use this workspace. Change it in Settings, Phones.`, 'success'),
    onError: (error) => showToast?.(error.message, 'error'),
  });
  // Someone reading this on a small screen is not at the computer the phones belong to.
  return <div className="hidden sm:contents">
    {phones.length === 1
      ? <Button size="sm" variant="ghost" disabled={adding} title={`Let ${first.name} use this workspace`} onClick={() => show(first)}><Smartphone aria-hidden="true" size={14} /> {LABEL}</Button>
      : <Menu>
        <MenuTrigger render={<Button size="sm" variant="ghost" disabled={adding} />}><Smartphone aria-hidden="true" size={14} /> {LABEL}</MenuTrigger>
        <MenuPopup align="end">{phones.map((phone) => <MenuItem key={phone.id} onClick={() => show(phone)}>{phone.name}</MenuItem>)}</MenuPopup>
      </Menu>}
  </div>;
}
