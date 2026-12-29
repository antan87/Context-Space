import { useId, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { Connection, ConnectionInput, SourceFilled, Vendor, Widget } from '../../../../src/shared/dashboard.js';
import { Button, Input, Switch } from '../../design/index.js';
import type { Connected } from './boardData.js';
import { fieldClass, selectClass } from './widget.js';

interface Props {
  vendor: Vendor;
  title: string;
  /** Filled in already, such as the repository of a project. */
  fields?: Record<string, string>;
  /** What an agent filled in, for the person to check. */
  filled?: SourceFilled;
  /** An agent wrote this source's description, so the person must check the address. */
  proposed?: boolean;
  fromFile?: boolean;
  hideAgentSwitch?: boolean;
  /** Why it did not work without asking. */
  problem?: string;
  /** Whether the switch for agents starts on. */
  forAgents: boolean;
  connect: (input: ConnectionInput, agentsMayRead: boolean) => Promise<Connected>;
  /** The titles of the widgets that are added when it is connected. */
  adds?: string[];
  /** Opens a chat with an agent that helps. `failed`: the person tried already. */
  onHelp?: (failed: boolean) => void;
  onConnected: (connection: Connection, agentsMayRead: boolean, added?: Widget[]) => void;
  onCancel: () => void;
}

/** One small card with everything that only a person may give: the address, the key, and whether agents may read. */
export function QuickConnect({ vendor, title, fields = {}, filled, proposed, fromFile, hideAgentSwitch, problem, forAgents, adds = [], connect, onHelp, onConnected, onCancel }: Props) {
  const { addresses, signIn } = vendor;
  const heading = useId(), agentsLabel = useId();
  const [origin, setOrigin] = useState(filled?.origin ?? addresses[0]?.origin ?? '');
  const [fromEnv, setFromEnv] = useState(false);
  const [agents, setAgents] = useState(forAgents && vendor.agentsMayRead);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(problem ?? '');
  const typed = !addresses.length;

  async function submit(data: FormData) {
    const read = (key: string) => String(data.get(key) ?? '').trim();
    const key = read('key');
    setBusy(true);
    setError('');
    try {
      const filled = Object.fromEntries(vendor.fields.map((field) => [field.id, read('field-' + field.id)]));
      const { connection, test, added } = await connect({
        vendor: vendor.id, origin, fields: filled, name: (Object.values(filled).join('/') || (typed ? origin.replace(/^https?:\/\//, '') : vendor.name)).slice(0, 80),
        key: !key ? { from: 'none' } : fromEnv ? { from: 'env', name: key } : { from: 'saved', value: key },
        ...(typed ? { test: read('test') || '/', allowPrivate: data.has('private') } : {}),
      }, agents);
      if (!connection) throw new Error(test.problem?.message ?? 'The connection could not be tested.');
      onConnected(connection, agents, added);
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  return (
    <form
      aria-labelledby={heading} autoComplete="off" className="space-y-3"
      onSubmit={(event) => { event.preventDefault(); void submit(new FormData(event.currentTarget)); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel(); } }}
    >
      <div>
        <h2 id={heading} className="text-sm font-semibold text-balance">{title}</h2>
        {!typed && (
          <p className="break-all text-xs text-muted-foreground">
            {fromFile ? 'The file suggested this address. Check it before sending a key to ' : proposed ? 'An agent suggested this address. Check that it is right, because your key goes there: ' : 'Reads from '}
            <span className={proposed ? 'font-medium text-foreground' : undefined}>{origin.replace(/^https:\/\//, '')}</span>
            {proposed ? '' : '. It cannot change anything there.'}
          </p>
        )}
        {!proposed && (filled?.origin || Object.keys(filled?.fields ?? {}).length > 0) && (
          <p className="text-xs text-muted-foreground">
            {typed && filled?.origin ? 'An agent filled in the address and what it knew. Check that it is right, because your key goes there.' : 'An agent filled in what it knew. Check it before you connect.'}
          </p>
        )}
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {addresses.length > 1 && (
          <label className={fieldClass}>
            Region
            <select className={selectClass} value={origin} onChange={(event) => setOrigin(event.target.value)}>
              {addresses.map((address) => <option key={address.id} value={address.origin}>{address.label}</option>)}
            </select>
          </label>
        )}
        {typed && (
          <>
            <label className={fieldClass}>
              Web address
              <Input required autoFocus type="url" value={origin} placeholder="https://api.example.com" onChange={(event) => setOrigin(event.target.value)} />
            </label>
            <label className={fieldClass}>
              A path that answers, to test it
              <Input name="test" placeholder="/status" />
            </label>
          </>
        )}
        {vendor.fields.map((field) => (
          <label key={field.id} className={fieldClass}>
            {field.label}
            <Input required name={'field-' + field.id} defaultValue={filled?.fields?.[field.id] ?? fields[field.id]} inputMode={field.as === 'number' ? 'numeric' : 'text'} />
            {field.help && <span className="text-xs font-normal text-muted-foreground">{field.help}</span>}
          </label>
        ))}
        {signIn.kind !== 'none' && (
          <div className="space-y-1">
            <label className={fieldClass}>
              {fromEnv ? 'Name of the environment variable' : (signIn.label ?? 'Key') + (signIn.optional ? ' (not always needed)' : '')}
              <Input
                key={String(fromEnv)} name="key" required={!signIn.optional} type={fromEnv ? 'text' : 'password'} autoComplete="new-password"
                placeholder={fromEnv ? 'METRICS_TOKEN' : 'Paste it here, never in a chat'} pattern={fromEnv ? '[A-Za-z_][A-Za-z0-9_]*' : undefined}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              {signIn.help ? signIn.help + ' ' : ''}
              {fromEnv ? '' : 'It is saved in a file on this computer, without encryption. '}
              {vendor.builtIn && signIn.createUrl?.startsWith('https://') && <><a className="text-primary underline" href={signIn.createUrl} target="_blank" rel="noopener noreferrer">Make a key</a>. </>}
              <button type="button" className="text-primary underline" onClick={() => setFromEnv(!fromEnv)}>{fromEnv ? 'Paste a key instead' : 'Use an environment variable instead'}</button>
            </p>
          </div>
        )}
        {typed && <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="private" /> It is on my own computer or network</label>}
        {!fromFile && !hideAgentSwitch && vendor.agentsMayRead && (
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <span id={agentsLabel} className="text-[13px] font-medium">Agents may read it</span>
              <p className="text-xs text-muted-foreground">They never see the key. What they read goes to the AI company behind them.</p>
            </div>
            <Switch aria-labelledby={agentsLabel} checked={agents} onCheckedChange={setAgents} />
          </div>
        )}
      </fieldset>
      {error && <p role="alert" className="break-words text-xs text-destructive">{error}</p>}
      {adds.length > 0 && <p className="text-xs text-muted-foreground">Adds to this dashboard: <span className="text-foreground">{adds.join(', ')}</span></p>}
      <div className="flex flex-wrap items-center justify-end gap-1">
        {onHelp && <Button size="sm" variant="ghost" className="-ml-2 mr-auto" disabled={busy} onClick={() => onHelp(error !== '')}><Sparkles /> {error ? 'Ask an agent what went wrong' : 'Get help from an agent'}</Button>}
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button size="sm" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Connect'}</Button>
      </div>
    </form>
  );
}
