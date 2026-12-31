import { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { encode } from 'uqr';

import type { PhoneShown, PhoneWorkspaces } from '../../../../src/shared/phone-access.js';
import {
  Alert, AlertDialog, AlertDialogClose, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPopup, AlertDialogTitle,
  Button, Card, Checkbox, Label, Switch,
} from '../../design/index.js';
import { agoText } from '../plan/whatsNew.js';
import { usePhoneAccess } from './phoneAccess.js';

interface Workspace { readonly id: string; readonly branchName: string }

/** Always dark on white, also in the dark theme: many cameras do not read it the other way round. */
function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { size, data } = encode(text, { ecc: 'M', border: 4 });
    return { size, path: data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('') };
  }, [text]);
  return (
    <svg role="img" aria-label="Code for your phone" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="size-56 shrink-0 rounded-card border border-border bg-white text-black">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

function ChooseWorkspaces({ workspaces, chosen, action, busy, asksApproving = false, onDone, onCancel }: {
  workspaces: readonly Workspace[]; chosen: PhoneWorkspaces; action: string; busy: boolean; asksApproving?: boolean;
  onDone: (chosen: PhoneWorkspaces, approves: boolean) => void; onCancel: () => void;
}) {
  // One that was deleted cannot be seen here, so it is not kept without a word either.
  const [ids, setIds] = useState(() => (chosen === 'all' ? [] : chosen.filter((id) => workspaces.some((workspace) => workspace.id === id))));
  const [all, setAll] = useState(chosen === 'all');
  const [approves, setApproves] = useState(true);
  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); onDone(all ? 'all' : ids, approves); }}>
      <fieldset disabled={busy}>
        <legend className="mb-2 text-sm font-medium">Workspaces this phone may use</legend>
        <Label className="mb-2 flex min-h-6 cursor-pointer items-start gap-2 text-sm font-normal">
          <Checkbox className="mt-0.5" checked={all} disabled={busy} onCheckedChange={setAll} aria-describedby="phones-all-about" />
          <span>All workspaces<span id="phones-all-about" className="block text-xs text-muted-foreground">New ones appear on this phone by themselves.</span></span>
        </Label>
        {all ? null : workspaces.length ? (
          <div className="max-h-56 space-y-1 overflow-y-auto rounded-card border border-border p-3">
            {workspaces.map(({ id, branchName }) => (
              <Label key={id} className="flex min-h-6 cursor-pointer items-center gap-2 text-sm font-normal">
                <Checkbox checked={ids.includes(id)} disabled={busy} onCheckedChange={(on) => setIds((now) => (on ? [...now, id] : now.filter((other) => other !== id)))} />
                <span className="min-w-0 break-words">{branchName}</span>
              </Label>
            ))}
          </div>
        ) : <p className="text-sm text-muted-foreground">There is no workspace yet. Create one first.</p>}
      </fieldset>
      {asksApproving && (
        <Label className="flex min-h-6 cursor-pointer items-start gap-2 text-sm font-normal">
          <Checkbox className="mt-0.5" checked={approves} disabled={busy} onCheckedChange={setApproves} aria-describedby="phones-approve-new" />
          <span>Approve commands<span id="phones-approve-new" className="block text-xs text-muted-foreground">{APPROVING}</span></span>
        </Label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || (!all && !ids.length)}>{action}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

const APPROVING = 'This phone can allow what an agent asks permission for, such as running a command, and let an agent do more without asking. It asks for the phone’s fingerprint or PIN.';

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function PhonesPanel({ workspaces }: { workspaces: readonly Workspace[] }) {
  const { access, unread, readAgain, change, busy, error, forgetError } = usePhoneAccess();
  /** What the person is choosing workspaces for: a new phone, or the one with this id. */
  const [choosing, setChoosing] = useState<'new' | { readonly id: string } | null>(null);
  /** A code was made here, and nobody has said yes or no since. */
  const [codeMade, setCodeMade] = useState(false);
  const [removing, setRemoving] = useState<PhoneShown | null>(null);

  const names = (ids: PhoneWorkspaces) => (ids === 'all' ? 'All workspaces' : workspaces.filter(({ id }) => ids.includes(id)).map(({ branchName }) => branchName).join(', ') || 'No workspaces');
  const choose = (next: typeof choosing) => { forgetError(); setCodeMade(false); setChoosing(next); };
  const endPairing = (path: string, method: 'POST' | 'DELETE', body?: object) => change({ method, path, body }, { onSuccess: () => setCodeMade(false) });

  const remove = ({ id }: PhoneShown) => change({ method: 'DELETE', path: `/${encodeURIComponent(id)}` }, { onSettled: () => setRemoving(null) });

  const pairing = access?.pairing;
  const canAdd = access?.on && !access.problem;

  return (
    <Card id="phones" className="mb-6 space-y-5 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Phones</h2>
          <p id="phones-about" className="mt-1 text-sm text-muted-foreground">
            See on your phone which chats wait for you, and answer them, on the same Wi-Fi{access?.away ? ' or away from home' : ''}. What is sent is encrypted, and you approve each phone here.
          </p>
        </div>
        {access && (
          <Switch
            aria-label="Let phones connect" aria-describedby="phones-about" className="mt-1.5" checked={access.on} disabled={busy}
            onCheckedChange={(on) => { choose(null); change({ method: 'POST', body: { on } }); }}
          />
        )}
      </div>

      {unread && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">The phones could not be loaded. <Button size="sm" variant="outline" onClick={readAgain}>Try again</Button></div>}
      {access?.problem && <Alert variant="warning"><AlertTriangle /> {access.problem}</Alert>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {access && access.phones.length > 0 && (
        <ul aria-label="Phones that may connect" className="divide-y divide-border rounded-card border border-border">
          {access.phones.map((phone) => (
            <li key={phone.id} className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{phone.name}</p>
                  <p className="mt-0.5 break-words text-xs text-muted-foreground">
                    {phone.removalNotSaved ? 'Disconnected, but not removed yet. It can connect again after ContextSpace restarts.' : <>{phone.connected ? 'Connected now' : phone.lastSeenAt ? `Last connected ${agoText(phone.lastSeenAt)}` : 'Not connected yet'} · {names(phone.workspaces)}</>}
                  </p>
                </div>
                {phone.removalNotSaved ? (
                  <Button size="sm" variant="outline" aria-label={`Remove ${phone.name} again`} disabled={busy} onClick={() => remove(phone)}>Try again</Button>
                ) : <div className="flex gap-1">
                  <Button size="sm" variant="ghost" aria-label={`Change workspaces of ${phone.name}`} disabled={busy} onClick={() => choose({ id: phone.id })}>Change workspaces</Button>
                  <Button size="sm" variant="ghost" aria-label={`Remove ${phone.name}`} onClick={() => { forgetError(); setRemoving(phone); }}>Remove</Button>
                </div>}
              </div>
              {!phone.removalNotSaved && (
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p id={`phone-approves-${phone.id}`} className="text-sm">Approve commands</p>
                    <p id={`phone-approves-about-${phone.id}`} className="mt-0.5 text-xs text-muted-foreground">{APPROVING}</p>
                  </div>
                  <Switch
                    aria-label={`Approve commands from ${phone.name}`} aria-describedby={`phone-approves-about-${phone.id}`} className="mt-0.5" checked={phone.approves} disabled={busy}
                    onCheckedChange={(approves) => change({ method: 'PUT', path: `/${encodeURIComponent(phone.id)}`, body: { approves } })}
                  />
                </div>
              )}
              {choosing !== 'new' && choosing?.id === phone.id && (
                <ChooseWorkspaces
                  workspaces={workspaces} chosen={phone.workspaces} action="Save workspaces" busy={busy} onCancel={() => choose(null)}
                  onDone={(chosen) => change({ method: 'PUT', path: `/${encodeURIComponent(phone.id)}`, body: { workspaces: chosen } }, { onSuccess: () => setChoosing(null) })}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {access?.on && access.away && (
        <div className="flex items-start justify-between gap-4">
          <div>
            <p id="phones-away" className="text-sm font-medium">Away from home</p>
            <p id="phones-away-about" className="mt-0.5 text-sm text-muted-foreground">
              Your phone and this computer meet through a server on the internet, which cannot read what is sent. After you turn this on, open the app once on your Wi-Fi.
            </p>
            {access.away.on && <p role="status" className="mt-1 text-xs text-muted-foreground">{access.away.connected ? 'Ready' : 'The server is not reached yet. ContextSpace keeps trying.'}</p>}
          </div>
          <Switch
            aria-labelledby="phones-away" aria-describedby="phones-away-about" className="mt-0.5" checked={access.away.on} disabled={busy}
            onCheckedChange={(on) => change({ method: 'POST', path: '/away', body: { on } })}
          />
        </div>
      )}

      {canAdd && pairing?.step === 'closed' && (choosing === 'new' ? (
        <ChooseWorkspaces
          workspaces={workspaces} chosen={[]} action="Show code" busy={busy} asksApproving onCancel={() => choose(null)}
          onDone={(chosen, approves) => change({ method: 'POST', path: '/pairing', body: { workspaces: chosen, approves } }, { onSuccess: () => { setChoosing(null); setCodeMade(true); } })}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="outline" onClick={() => choose('new')}>Add a phone</Button>
          {codeMade && !busy && <p role="status" className="text-sm text-muted-foreground">No phone was added. The code has stopped working.</p>}
        </div>
      ))}

      {canAdd && pairing?.step === 'code' && (
        <div className="flex flex-wrap items-start gap-6">
          <QrCode text={pairing.code} />
          <div className="min-w-0 flex-1 basis-56 space-y-3 text-sm">
            <p className="font-medium">Scan this with the ContextSpace app on your phone</p>
            <p className="text-muted-foreground">It works once, until {clock(pairing.expiresAt)}. Your phone must be on the same Wi-Fi. You approve it here before it can connect.</p>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => endPairing('/pairing', 'DELETE')}>Cancel</Button>
          </div>
        </div>
      )}

      {canAdd && pairing?.step === 'asking' && (
        <div role="group" aria-label="A phone wants to connect" className="space-y-3 rounded-card border border-border p-4">
          <p role="status" className="break-words text-sm font-medium">“{pairing.phone.name}” wants to connect. Does it show this number?</p>
          <p className="font-mono text-2xl font-semibold tabular-nums">{pairing.phone.checkNumber.replace(/(?=.{3}$)/, ' ')}</p>
          <p className="text-sm text-muted-foreground">If the number is different, or this is not your phone, choose Don’t allow.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => endPairing('/pairing/accept', 'POST', { checkNumber: pairing.phone.checkNumber })}>Allow this phone</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => endPairing('/pairing', 'DELETE')}>Don’t allow</Button>
          </div>
        </div>
      )}

      <AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{removing?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>It is disconnected at once. To use it again, you add it with a new code.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button
              variant="destructive" disabled={busy}
              onClick={() => removing && remove(removing)}
            >Remove phone</Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </Card>
  );
}
