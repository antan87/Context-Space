import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartColumn, ChartLine, ChevronDown, ChevronRight, CodeXml, Download, FileUp, Hash, ShieldCheck, Table2 } from 'lucide-react';
import type { Board, BoardExample, BoardFilePreview, Connection, Vendor } from '../../../../src/shared/dashboard.js';
import { Button, Dialog, DialogPopup, DialogTitle, Pill } from '../../design/index.js';
import { boardApi } from './boardData.js';
import { QuickConnect } from './QuickConnect.js';
import { fieldClass, selectClass } from './widget.js';

export type FileAction = { kind: 'examples'; initialId?: string } | { kind: 'import' } | { kind: 'export'; id: string };
interface Props {
  action: FileAction;
  vendors: Vendor[];
  connections: Connection[];
  onClose: () => void;
  onCreated: (board: Board) => void;
}

const FILE_LIMIT = 1024 * 1024;
const count = (n: number) => n === 1 ? '1 widget' : n + ' widgets';
const drawing = { line: ChartLine, bars: ChartColumn, number: Hash, table: Table2, code: CodeXml };

function exampleKeyBadge(vendorIds: string[], vendors: Vendor[]) {
  const matched = vendorIds.map((id) => vendors.find((vendor) => vendor.id === id));
  if (matched.every((vendor) => vendor && vendor.signIn.kind === 'none')) return { label: 'No key needed', tone: 'done' as const };
  if (matched.every((vendor) => vendor && (vendor.signIn.kind === 'none' || vendor.signIn.optional))) return { label: 'Optional key', tone: 'neutral' as const };
  return { label: 'Needs key', tone: 'neutral' as const };
}

function Queries({ widgets, sources }: Pick<BoardFilePreview, 'widgets' | 'sources'>) {
  return (
    <div className="divide-y rounded-card border">
      {widgets.map(({ title, kind, query, vendor, about }, i) => {
        const Icon = drawing[kind];
        return (
          <details key={i} className="group">
            <summary className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent">
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 break-words">{title}
                <span className="block text-xs text-muted-foreground">{sources.find((s) => s.vendor === vendor)?.name ?? vendor}{kind === 'code' && ' · Custom code'}</span>
              </span>
              <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
            </summary>
            {about && <p className="px-3 pb-2 text-xs break-words text-muted-foreground">{about}</p>}
            <pre className="max-h-44 overflow-auto bg-muted p-3 text-xs break-all whitespace-pre-wrap">{query}</pre>
          </details>
        );
      })}
    </div>
  );
}

function download(name: string, text: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  link.download = (name.replace(/[^\p{L}\p{N} _-]/gu, '-').trim() || 'Dashboard') + '.dashboard.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Only mounted while the person opens a file or chooses a starting point. Never cache an export or a file preview. */
export function BoardFiles({ action, vendors, connections, onClose, onCreated }: Props) {
  const client = useQueryClient();
  const [connecting, setConnecting] = useState<Vendor>();
  const [picked, setPicked] = useState<BoardExample>();
  const autoPicked = useRef(false);
  const [selected, setSelected] = useState(new Map<string, string>());
  const [incoming, setIncoming] = useState<{ file: unknown; preview: BoardFilePreview }>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const examples = useQuery({ queryKey: ['board-examples'], queryFn: boardApi.examples, enabled: action.kind === 'examples', retry: false });
  useEffect(() => {
    if (autoPicked.current || action.kind !== 'examples' || !action.initialId || !examples.data) return;
    const match = examples.data.examples.find((entry) => entry.id === action.initialId);
    if (match) { autoPicked.current = true; setPicked(match); }
  }, [action, examples.data]);
  const outgoing = useQuery({
    queryKey: ['board-export', action.kind === 'export' ? action.id : null],
    queryFn: async () => {
      if (action.kind !== 'export') return null;
      const result = await boardApi.export(action.id);
      const text = JSON.stringify(result.file, null, 2);
      return { ...result, text };
    },
    enabled: action.kind === 'export', retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const vendorName = (id: string) => vendors.find((vendor) => vendor.id === id)?.name ?? id;
  const { preview } = incoming ?? {};
  const transfer = outgoing.data;
  const error = problem || (action.kind === 'examples' ? examples.error?.message : outgoing.error?.message);
  const title = picked?.name ?? (action.kind === 'examples' ? 'Start from an example' : action.kind === 'export' ? 'Export dashboard' : 'Import dashboard');
  async function run(task: () => Promise<void>) {
    setProblem('');
    setBusy(true);
    try { await task(); } catch (failure) { setProblem((failure as Error).message); } finally { setBusy(false); }
  }
  async function open(file: File) {
    setIncoming(undefined);
    if (file.size > FILE_LIMIT) throw new Error('Choose a dashboard file no larger than 1 MB.');
    const text = await file.text();
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new Error('This file cannot be read. Choose a dashboard exported from the app.'); }
    setIncoming({ file: value, preview: await boardApi.readFile(value) });
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogPopup className="max-w-lg gap-3 p-5 text-[13px]" showCloseButton={!busy}>
        <DialogTitle className="pr-7 text-base break-words">{title}</DialogTitle>
        <div className="min-h-0 space-y-3 overflow-y-auto">
          {(examples.isLoading || outgoing.isLoading) && <p role="status">Opening…</p>}
          {action.kind === 'examples' && !picked && examples.data && (
            <>
              <p className="text-muted-foreground">Choose a layout. You can connect your data later.</p>
              {!examples.data.examples.length && <p>No examples are available.</p>}
              <div className="divide-y overflow-hidden rounded-card border">
                {examples.data.examples.map((entry) => {
                  const badge = exampleKeyBadge(entry.vendors, vendors);
                  return (
                    <button type="button" className="flex w-full items-center gap-3 p-3 text-left hover:bg-accent focus-visible:-outline-offset-2" key={entry.id} onClick={() => setPicked(entry)}>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{entry.name}</span>
                          <Pill tone={badge.tone} className="shrink-0">{badge.label}</Pill>
                        </span>
                        <span className="block text-xs text-muted-foreground">{entry.about}</span>
                        <span className="mt-1 block text-xs text-primary">{count(entry.widgets.length)} · {entry.vendors.map(vendorName).join(' + ')}</span>
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {connecting && (
            <QuickConnect vendor={connecting} title={'Connect ' + connecting.name} forAgents={false} hideAgentSwitch
              onCancel={() => setConnecting(undefined)}
              connect={(input) => boardApi.connect(input)}
              onConnected={(saved) => {
                client.setQueryData<Awaited<ReturnType<typeof boardApi.sources>>>(['board-sources'], (previous) =>
                  previous && { ...previous, connections: [...previous.connections, saved] });
                setSelected(new Map(selected).set(saved.vendor, saved.id));
                setConnecting(undefined);
              }} />
          )}
          {picked && !connecting && (
            <>
              <p>{picked.about}</p>
              <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                Connect a source now to load live widgets right away, or create the layout first and connect later.
              </p>
              <ul className="divide-y rounded-card border">
                {picked.widgets.map((name, i) => (
                  <li className="flex items-center gap-2.5 px-3 py-2" key={i}>
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary/60" />
                    {name}
                  </li>
                ))}
              </ul>
              {picked.vendors.map((id) => {
                const vendor = vendors.find((entry) => entry.id === id);
                const mine = connections.filter((item) => item.vendor === id && !item.outdated);
                return mine.length ? (
                  <label key={id} className={fieldClass}>{vendorName(id)}
                    <select className={selectClass} value={selected.get(id) ?? ''} disabled={busy} onChange={(event) => setSelected(new Map(selected).set(id, event.target.value))}>
                      <option value="">Connect later</option>
                      {mine.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.origin}</option>)}
                    </select>
                  </label>
                ) : vendor ? (
                  <div className="flex items-center justify-between gap-3 rounded-md border bg-card px-3 py-2" key={id}>
                    <span className="min-w-0 truncate">{vendor.name}</span>
                    <Button size="sm" variant="outline" aria-label={'Connect ' + vendor.name} disabled={busy} onClick={() => setConnecting(vendor)}>Connect</Button>
                  </div>
                ) : <p key={id}>{id} · Source unavailable</p>;
              })}
              <p className="text-xs text-muted-foreground">{[...selected.values()].some(Boolean)
                ? 'Widgets can read from the selected connections. The others stay paused.'
                : 'You can create the layout now and connect later. All widgets will stay paused.'}</p>
            </>
          )}
          {action.kind === 'import' && (
            <>
              <label className="flex cursor-pointer items-center gap-2 rounded-md border p-3 hover:bg-accent focus-within:ring-2 focus-within:ring-ring">
                <FileUp className="size-4" />{preview ? 'Choose a different file' : 'Choose a dashboard file'}
                <input type="file" className="sr-only" accept=".json,application/json" disabled={busy} onChange={(event) => {
                  const input = event.currentTarget, file = input.files?.[0];
                  input.value = '';
                  if (file) void run(() => open(file));
                }} />
              </label>
              {preview && (
                <>
                  <div><h3 className="font-medium break-words">{preview.name} · {count(preview.widgets.length)}</h3>{preview.about && <p className="break-words text-muted-foreground">{preview.about}</p>}</div>
                  {preview.sources.map((source) => (
                    <div className="text-xs break-all" key={source.vendor}>
                      <p className="font-medium">{source.name} · {{ connected: 'Connected', known: 'Connect later', new: 'Address supplied by the file', missing: 'Add this source separately' }[source.state]}</p>
                      {source.origins.map((origin) => <p key={origin} className="text-muted-foreground">{origin}</p>)}
                      {source.differs && <p className="text-warning-foreground">This source differs here. Your local settings will be used.</p>}
                    </div>
                  ))}
                  <Queries {...preview} />
                </>
              )}
              <p className="flex gap-2 text-muted-foreground"><ShieldCheck className="size-4 shrink-0 text-primary" />A new copy opens with every query paused. Review each widget before allowing it to read.</p>
            </>
          )}
          {transfer && (
            <>
              <p className="font-medium break-words">{transfer.file.name} · {count(transfer.file.widgets.length)}</p>
              <p>Includes the layout, queries and custom code. Saved connections, keys, permissions and readings stay on this computer.</p>
              <p className="text-muted-foreground">Check for private details you typed into widgets before sharing.</p>
              {transfer.notes.map((note, i) => <p key={i} className="break-words text-warning-foreground">{note}</p>)}
              <details><summary className="cursor-pointer font-medium text-primary">View file contents</summary>
                <pre className="mt-2 max-h-60 overflow-auto rounded-md bg-muted p-3 text-xs break-all whitespace-pre-wrap">{transfer.text}</pre>
              </details>
            </>
          )}
        </div>
        {error && <p role="alert" className="max-h-24 overflow-auto text-xs break-words text-destructive">{error}</p>}
        {!connecting && <div className="flex justify-end gap-2">
          {picked ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPicked(undefined); setSelected(new Map()); setProblem(''); }}>Back</Button>
            : <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>}
          {picked && <Button size="sm" disabled={busy} onClick={() => void run(async () => onCreated(await boardApi.startExample(picked.id, [...selected.values()].filter(Boolean))))}>Create dashboard</Button>}
          {incoming && <Button size="sm" disabled={busy} onClick={() => void run(async () => onCreated(await boardApi.import(incoming.file)))}>Import copy</Button>}
          {transfer && <Button size="sm" onClick={() => { download(transfer.file.name, transfer.text); onClose(); }}><Download />Download file</Button>}
        </div>}
      </DialogPopup>
    </Dialog>
  );
}
