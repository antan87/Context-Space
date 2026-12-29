import { useRef, useState } from 'react';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import type { Connection, ConnectionInput, QueryPreview, Vendor } from '../../../../src/shared/dashboard.js';
import { Button, IconButton, Input } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { fieldClass, selectClass, surface } from './widget.js';

interface Props {
  vendor: Vendor;
  existing?: Connection;
  /** The page to change who may read with it. */
  base: string | (() => Promise<string>);
  /** Agents in this workspace may already read with it. */
  shared: boolean;
  /** Who may read with it when the switch is on. */
  readers?: string;
  onBack: () => void;
  onConnected: (connection: Connection, path?: string) => void;
}

export function ConnectionForm({ vendor, existing, base, shared, readers = 'Agents in this workspace', onBack, onConnected }: Props) {
  const { addresses, signIn } = vendor;
  const [origin, setOrigin] = useState(existing?.origin ?? addresses[0]?.origin ?? '');
  const [mode, setMode] = useState(
    existing && !existing.outdated ? 'keep' : signIn.kind === 'none' || signIn.optional ? 'none' : 'env',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Saved, but a later step failed: trying again must change it, not add a second one.
  const savedId = useRef(existing?.id);
  const customPath = !addresses.length && vendor.language === 'path';
  const canKeep = existing && !existing.outdated && origin === existing.origin;

  async function connect(data: FormData) {
    const read = (key: string) => String(data.get(key) ?? '').trim();
    const input: ConnectionInput = {
      id: savedId.current,
      vendor: vendor.id,
      name: read('name'),
      origin,
      fields: Object.fromEntries(vendor.fields.map((f) => [f.id, read('field-' + f.id)])),
      test: customPath ? read('test') : undefined,
      allowPrivate: data.has('private'),
      key:
        mode === 'keep'
          ? undefined
          : mode === 'none'
            ? { from: 'none' }
            : mode === 'env'
              ? { from: 'env', name: read('env') }
              : { from: 'saved', value: read('secret') },
    };
    setBusy(true);
    setError('');
    try {
      // The server tests before saving. Keep the submitted credential out of the query cache.
      const result = await apiFetch<{ connection: Connection | null; test: QueryPreview }>('/api/dashboard/connections', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      if (!result.connection) throw new Error(result.test.problem?.message ?? 'Could not test this connection.');
      savedId.current = result.connection.id;
      const agents = data.has('agents');
      if (agents !== shared) {
        const target = typeof base === 'function' ? await base() : base;
        await apiFetch(target + '/agents', { method: 'PUT', body: JSON.stringify({ connection: result.connection.id, on: agents }) });
      }
      onConnected(result.connection, input.test);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className={surface + ' mx-auto max-w-xl space-y-4'}
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void connect(new FormData(event.currentTarget));
      }}
    >
      <div className="flex items-center gap-2">
        <IconButton label="Back" icon={<ArrowLeft />} disabled={busy} onClick={onBack} />
        <h2 className="text-base font-semibold">{existing ? 'Edit connection' : 'Connect ' + vendor.name}</h2>
      </div>
      <p className="text-sm text-muted-foreground">{vendor.description}</p>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <label className={fieldClass}>
          Connection name
          <Input required name="name" maxLength={80} defaultValue={existing?.name ?? vendor.name} />
        </label>
        <label className={fieldClass}>
          Server address
          {addresses.length ? (
            <select className={selectClass} value={origin} onChange={(e) => setOrigin(e.target.value)}>
              {addresses.map((a) => (
                <option key={a.id} value={a.origin}>
                  {a.label} · {a.origin}
                </option>
              ))}
            </select>
          ) : (
            <Input
              required
              type="url"
              value={origin}
              placeholder="https://api.example.com"
              onChange={(e) => setOrigin(e.target.value)}
            />
          )}
        </label>
        {customPath && (
          <label className={fieldClass}>
            Test path
            <Input required name="test" defaultValue="/" placeholder="/metrics" />
          </label>
        )}
        {vendor.fields.map((field) => (
          <label key={field.id} className={fieldClass}>
            {field.label}
            <Input
              required
              name={'field-' + field.id}
              defaultValue={existing?.fields[field.id]}
              inputMode={field.as === 'number' ? 'numeric' : 'text'}
            />
            {field.help && <span className="text-xs font-normal text-muted-foreground">{field.help}</span>}
          </label>
        ))}
        {signIn.kind !== 'none' && (
          <>
            <label className={fieldClass}>
              {signIn.label ?? 'API key'}
              <select className={selectClass} value={mode} onChange={(e) => setMode(e.target.value)}>
                {existing && !existing.outdated && (
                  <option value="keep" disabled={!canKeep}>
                    Keep existing credentials
                  </option>
                )}
                {(signIn.optional || existing?.key.from === 'none') && <option value="none">No key</option>}
                <option value="env">Use an environment variable</option>
                <option value="saved">Save a key on this computer</option>
              </select>
            </label>
            {mode === 'env' && (
              <label className={fieldClass}>
                Environment variable name
                <Input
                  name="env"
                  required
                  pattern="[A-Za-z_][A-Za-z0-9_]*"
                  placeholder="METRICS_TOKEN"
                  defaultValue={existing?.key.from === 'env' ? existing.key.name : ''}
                />
              </label>
            )}
            {mode === 'saved' && (
              <label className={fieldClass}>
                Key
                <Input type="password" autoComplete="new-password" name="secret" required />
                <span className="text-xs font-normal">
                  Saved in a local file without encryption. Use an environment variable to avoid saving the key here.
                </span>
              </label>
            )}
            {mode === 'keep' && !canKeep && <p className="text-sm">Choose fresh credentials for the new address.</p>}
            {signIn.help && <p className="text-xs text-muted-foreground">{signIn.help}</p>}
            {vendor.builtIn && signIn.createUrl?.startsWith('https://') && (
              <a
                className="text-sm text-primary underline"
                href={signIn.createUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Create a key at {vendor.name}
              </a>
            )}
          </>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="private" defaultChecked={existing?.allowPrivate} />
          Allow this server on my private network
        </label>
        {vendor.agentsMayRead && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" name="agents" defaultChecked={existing ? shared : true} />
            <span>
              {readers} may read with it
              <span className="block text-xs text-muted-foreground">
                They can build charts and answer questions without asking you each time. They never see the key and cannot change
                anything at {vendor.name}. What they read goes to the AI company behind them.
              </span>
            </span>
          </label>
        )}
      </fieldset>
      <div className="flex items-start gap-2 break-words rounded-md bg-muted p-3 text-xs">
        <ShieldCheck className="size-4 shrink-0" />
        {origin ? 'Test against ' + origin + ' before saving. ' : 'Enter an address to test. '}The connection is available to
        your other workspaces on this computer.
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onBack}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || (mode === 'keep' && !canKeep)}>
          {busy ? 'Testing…' : 'Test and save'}
        </Button>
      </div>
    </form>
  );
}
