import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, ArrowUp, CalendarDays, Check, ChevronDown, CircleCheck, CirclePause, Clock, Database, Download, FileUp, GripVertical, KeyRound, LayoutTemplate, MessageSquare, PanelsTopLeft, Pencil, Plus, ShieldCheck, Sparkles, Trash2, X } from 'lucide-react';
import type { BoardExample, BoardItem, BoardView, Connection, DashboardRange, FoundSource, Vendor, WidgetContent, WidgetStarter, WidgetView } from '../../../../src/shared/dashboard.js';
import { Button, Dialog, DialogPopup, DialogTitle, IconButton, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger, questionSurface } from '../../design/index.js';
import { workspaceDraftKeys } from '../../lib/draftStorage.js';
import { cn } from '../../lib/utils.js';
import type { Feature } from '../../types.js';
import { floatingChatStore } from '../../lib/places/floatingChatStore.js';
import { workspaceTitle } from '../../lib/content/workspaceTitle.js';
import { boardApi, contentOf, createPointer, nextSize, PointerContext, helpText } from './boardData.js';
import { BoardSources } from './BoardSources.js';
import { BoardFiles, type FileAction } from './BoardFiles.js';
import { BoardWidget, type WidgetAction } from './BoardWidget.js';
import { HelperPanel, type HelperQuestion } from './HelperPanel.js';
import { QuickConnect } from './QuickConnect.js';
import { VendorMark } from './VendorMark.js';
import { followsRange, starterContent } from './widget.js';
import { WidgetEditor } from './WidgetEditor.js';

const PERIODS: [DashboardRange, string, string][] = [[24, '24h', '24 hours'], [168, '7d', '7 days'], [672, '28d', '28 days']];
const FIRST_CODE = `// One bar per row. Change anything: the picture must be one <svg>.
const max = Math.max(...rows.map((row) => Number(Object.values(row).at(-1)) || 0), 1);
const step = width / rows.length;
const bars = rows.map((row, i) => {
  const size = (Number(Object.values(row).at(-1)) || 0) / max * height;
  return \`<rect x="\${i * step + 1}" y="\${height - size}" width="\${step - 2}" height="\${size}" rx="2" fill="\${colors.accent}"/>\`;
});
return \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 \${width} \${height}">\${bars.join('')}</svg>\`;`;

const PROMPT_IDEAS = ['What should I track?', 'Help me connect a source'] as const;

interface Props {
  workspaces: Feature[];
  customTitles: Record<string, { title: string } | undefined>;
}
type Editing = { vendor: Vendor; connection: Connection; content: WidgetContent; id?: string };
type Connecting = { vendor: Vendor; fields?: Record<string, string>; problem?: string; addStarters?: boolean };
type Said = { text: string; undo?: () => Promise<unknown>; tell?: () => void };

/** Moves widgets to their new places instead of jumping, when the person did not ask for less movement. */
function moveTo(change: () => void) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) change();
  else document.startViewTransition(() => flushSync(change));
}

/** The dashboards of the whole app: pages of widgets that the person names and arranges, and that agents can add to. */
export function BoardsPage({ workspaces, customTitles }: Props) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const { boardId } = useParams();
  const boards = useQuery({ queryKey: ['boards'], queryFn: boardApi.list, retry: false });
  const sources = useQuery({ queryKey: ['board-sources'], queryFn: boardApi.sources, retry: false });
  const all = boards.data?.boards ?? [];
  const current = boardId ?? all[0]?.id;
  // An agent adds widgets from a chat, so they must appear while the person looks on.
  const view = useQuery({ queryKey: ['board', current], queryFn: () => boardApi.view(current!), enabled: current !== undefined, retry: false, refetchInterval: 3000 });
  const board = view.data;
  const empty = boards.isSuccess && (current === undefined || (board !== undefined && !board.widgets.length));
  const found = useQuery({ queryKey: ['board-found'], queryFn: boardApi.found, enabled: empty, staleTime: 60_000, retry: false });
  const examples = useQuery({ queryKey: ['board-examples'], queryFn: boardApi.examples, enabled: empty, staleTime: 60_000, retry: false });

  const [range, setRange] = useState<DashboardRange>(168);
  const [picked, setPicked] = useState<string[]>([]);
  const [moving, setMoving] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [files, setFiles] = useState<FileAction | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<Connecting | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [error, setError] = useState('');
  const [wish, setWish] = useState('');
  const [helping, setHelping] = useState(false);
  const [question, setQuestion] = useState<HelperQuestion | null>(null);
  const questions = useRef(0);
  const [arrived, setArrived] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const pointer = useMemo(() => createPointer(), []);
  const { vendors = [], connections = [] } = sources.data ?? {};
  const vendorOf = (id: string) => vendors.find((vendor) => vendor.id === id);
  const titleOf = (workspace: Feature) => workspaceTitle(workspace, customTitles[workspace.branchName]?.title);

  useEffect(() => { setArrived(null); setPicked([]); setSaid(null); setError(''); setEditing(null); setReviewing(null); setFiles(null); setConnecting(null); setRenaming(false); }, [current]);

  // What the helper adds is marked until the next one comes, so the person sees what their words did.
  const seen = useRef<{ board: string; ids: string[] } | null>(null);
  useEffect(() => {
    if (!board) return;
    const ids = board.widgets.map(({ widget }) => widget.id), before = seen.current;
    seen.current = { board: board.id, ids };
    const added = before?.board === board.id ? ids.filter((id) => !before.ids.includes(id)) : [];
    if (helping && added.length) setArrived(added.at(-1)!);
  }, [board, helping]);

  const reload = () => Promise.all([client.invalidateQueries({ queryKey: ['boards'] }), client.invalidateQueries({ queryKey: ['board'] }), client.invalidateQueries({ queryKey: ['board-sources'] })]);
  async function run(action: () => Promise<Said | void>) {
    setError('');
    setSaid(null);
    try {
      const next = await action();
      await reload();
      if (next) setSaid(next);
    } catch (failure) { setError((failure as Error).message); }
  }
  /** Every change needs a dashboard, so the first one makes it. */
  async function needBoard(): Promise<string> {
    if (current !== undefined) return current;
    const { id } = await boardApi.create('My dashboard');
    navigate('/dashboards/' + id, { replace: true });
    return id;
  }

  async function addStarters(connection: Connection, only?: string[]): Promise<Said> {
    const id = await needBoard();
    const { widgets } = await boardApi.starters(id, connection.id, only);
    return {
      text: widgets.length === 1 ? `Added ${widgets[0].title}.` : `Added ${widgets.length} widgets from ${connection.name}.`,
      undo: () => Promise.all(widgets.map((widget) => boardApi.removeWidget(id, widget.id))),
    };
  }
  function connected(connection: Connection, addStarterWidgets = true) {
    setConnecting(null);
    if (!addStarterWidgets) {
      void reload();
      setSaid({ text: `${connection.name} is connected. Click Review on any paused widget to allow its query.` });
      return;
    }
    const vendor = vendorOf(connection.vendor);
    if (vendor?.starters.length) void run(() => addStarters(connection));
    else if (vendor) { void reload(); setEditing({ vendor, connection, content: starterContent(vendor) }); }
  }
  /** Something in the person's projects. Without a key it starts at once; otherwise the card asks. */
  function startWith(source: FoundSource) {
    const vendor = vendorOf(source.vendor);
    if (!vendor) return;
    const known = connections.find((connection) => connection.vendor === vendor.id && !connection.outdated && JSON.stringify(connection.fields) === JSON.stringify(source.fields));
    if (known) { connected(known); return; }
    const complete = vendor.fields.every((item) => source.fields[item.id]) && (vendor.signIn.kind === 'none' || vendor.signIn.optional) && vendor.addresses.length > 0;
    if (!complete) { setConnecting({ vendor, fields: source.fields }); return; }
    void run(async () => {
      const { connection, test } = await boardApi.connect({ vendor: vendor.id, name: source.where.slice(0, 80), origin: vendor.addresses[0].origin, fields: source.fields, key: { from: 'none' } });
      if (connection) return addStarters(connection);
      setConnecting({ vendor, fields: source.fields, problem: test.problem?.message });
    });
  }

  function arrange(layout: BoardItem[]) {
    if (!board) return;
    moveTo(() => client.setQueryData<BoardView>(['board', board.id], (before) => before && { ...before, layout }));
    void boardApi.change(board.id, { layout }).catch((failure: Error) => { setError(failure.message); void reload(); });
  }
  function shift(from: string, to: number) {
    const layout = [...(board?.layout ?? [])], at = layout.findIndex((item) => item.widget === from);
    if (at < 0 || to < 0 || to >= layout.length || at === to) return;
    layout.splice(to, 0, ...layout.splice(at, 1));
    arrange(layout);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-widget="${from}"][tabindex]`)?.focus());
  }
  function edit(entry: WidgetView, content = contentOf(entry.widget)) {
    const vendor = vendorOf(entry.widget.vendor), connection = connections.find((item) => item.id === entry.connection) ?? connections.find((item) => item.vendor === entry.widget.vendor && !item.outdated);
    if (vendor && connection) setEditing({ vendor, connection, content, id: entry.widget.id });
    else setError(`Connect ${vendor?.name ?? entry.widget.vendor} first, under Sources.`);
  }
  function act(entry: WidgetView, item: BoardItem, action: WidgetAction) {
    if (!board) return;
    const { widget } = entry, place = board.layout.indexOf(item);
    if (typeof action === 'object') void run(async () => { await boardApi.save(board.id, { ...contentOf(widget), draw: { ...widget.draw, kind: action.draw } }, widget.id); });
    else if (action === 'ask') { setPicked((before) => (before.includes(widget.id) ? before.filter((id) => id !== widget.id) : [...before, widget.id])); field.current?.focus(); }
    else if (action === 'size') arrange(board.layout.map((other) => (other === item ? { ...item, size: nextSize(item.size) } : other)));
    else if (action === 'earlier' || action === 'later') shift(widget.id, place + (action === 'later' ? 1 : -1));
    else if (action === 'review') setReviewing(widget.id);
    else if (action === 'edit') edit(entry);
    else if (action === 'code') edit(entry, { ...contentOf(widget), draw: { kind: 'code', code: widget.draw.code ?? FIRST_CODE } });
    else void run(async () => {
      const { layout } = board;
      await boardApi.removeWidget(board.id, widget.id);
      setPicked((before) => before.filter((id) => id !== widget.id));
      return {
        text: `Removed ${widget.title}.`,
        undo: async () => {
          const again = await boardApi.save(board.id, contentOf(widget), undefined, entry.allowed ? entry.connection : null);
          await boardApi.change(board.id, { layout: layout.map((other) => (other === item ? { ...item, widget: again.widget.id } : other)) });
        },
      };
    });
  }

  /** Puts a message in a chat, unsent, so that the person sees exactly what goes along. */
  function openInChat(workspace: Feature, text: string) {
    floatingChatStore.openDraft(workspace.branchName, text, true, workspaceDraftKeys(workspace).current);
  }
  /** Opens the helper beside the dashboard with a question. */
  function askHelper(text: string) {
    setHelping(true);
    // Never a number that was used before: the helper takes each question once.
    questions.current += 1;
    setQuestion({ key: questions.current, text });
  }
  const getHelp = (vendor: Vendor, failed: boolean) => void (async () => {
    const id = await needBoard();
    // The agent's own card comes in the place of this one.
    setConnecting(null);
    setSheet(false);
    askHelper(helpText(vendor, failed, id));
  })().catch((failure: Error) => setError(failure.message));
  /** Names the widgets and not their numbers: the helper reads those itself, and only from connections that agents may read. */
  function withPicked(text: string) {
    const chosen = (board?.widgets ?? []).filter(({ widget }) => picked.includes(widget.id)).map(({ widget }) => `“${widget.title}” (${widget.id})`);
    return chosen.length ? `${text}\n\nThis is about ${chosen.join(', ')}.` : text;
  }
  function ask(text = wish.trim()) {
    if (!text) return;
    askHelper(withPicked(text));
    setPicked([]);
    setWish('');
  }

  const reviewed = board?.widgets.find(({ widget }) => widget.id === reviewing);
  const paused = board?.widgets.filter((entry) => !entry.allowed) ?? [];
  const missingVendors = [...new Set(paused.map((entry) => entry.widget.vendor))]
    .filter((id) => !connections.some((connection) => connection.vendor === id && !connection.outdated))
    .map((id) => vendorOf(id))
    .filter((vendor): vendor is Vendor => vendor !== undefined);
  const request = board?.requests[0];
  const suggestions = !board || picked.length ? [] : connections.filter((connection) => !connection.outdated).flatMap((connection) => (vendorOf(connection.vendor)?.starters ?? [])
    .filter((starter) => !board.widgets.some(({ widget }) => widget.vendor === connection.vendor && widget.query === starter.query && widget.title === starter.title)).map((starter) => ({ connection, starter }))).slice(0, 3);
  const showPromptIdeas = empty && !wish && !picked.length && !connecting && !request && !said;
  const add = (connection: Connection, starter: WidgetStarter) => void run(() => addStarters(connection, [starter.id]));
  const hasPeriods = board?.widgets.some(({ widget }) => followsRange(widget.query) || widget.draw.kind === 'line' || (board.readings[widget.id]?.length ?? 0) > 1);
  const failed = boards.error ?? sources.error ?? (board ? null : view.error);

  if (editing) {
    const { vendor, connection, content, id } = editing;
    return (
      <div className="mx-auto max-w-5xl">
        <WidgetEditor
          key={id ?? 'new'} initial={content} vendor={vendor} connection={connection} editing={id !== undefined} onBack={() => setEditing(null)}
          onPreview={async (draft) => boardApi.preview(await needBoard(), connection.id, { ...draft, title: draft.title || 'Preview' }, range)}
          onSave={async (draft) => { await boardApi.save(await needBoard(), draft, id, connection.id); await reload(); setEditing(null); }}
        />
      </div>
    );
  }

  const sourceCard = connecting ? (
              <div className="p-4"><QuickConnect key={connecting.vendor.id} vendor={connecting.vendor} title={'Connect ' + connecting.vendor.name} fields={connecting.fields} problem={connecting.problem} forAgents={false}
                onHelp={(failed) => getHelp(connecting.vendor, failed)}
                connect={(input) => boardApi.connect(input)} onCancel={() => setConnecting(null)}
                onConnected={(connection, may) => void (async () => { if (may) await boardApi.agents(await needBoard(), connection.id, true); connected(connection, connecting.addStarters !== false); })().catch((failure: Error) => setError(failure.message))} /></div>
            ) : request ? (
              <div className="max-h-[65dvh] overflow-y-auto p-4">
                {board!.requests.length > 1 && <p className="mb-1 text-xs text-muted-foreground">1 of {board!.requests.length} sources to connect</p>}
                <QuickConnect key={request.id} vendor={request.vendor}
                title={request.from === 'file' ? `Connect ${request.vendor.name} for “${request.why}”` : `To show “${request.why}”, an agent needs ${request.vendor.name}`}
                filled={request.filled} proposed={request.proposed} fromFile={request.from === 'file'} forAgents={request.from !== 'file'}
                adds={request.vendor.starters.filter((starter) => request.readyMade?.includes(starter.id)).map((starter) => starter.title)}
                onHelp={(failed) => getHelp(request.vendor, failed)}
                connect={({ name, origin, fields, key, test, allowPrivate }, may) => boardApi.answer(request.id, { name, origin, fields, key, test, allowPrivate }, may)}
                onCancel={() => void run(async () => { await boardApi.decline(request.id); })}
                onConnected={(_connection, may, added = []) => void run(async () => {
                  if (request.from === 'file') return { text: `${request.vendor.name} is connected. Review each widget to allow its query.` };
                  const from = workspaces.find((workspace) => workspace.branchName === request.workspace);
                  const titles = added.map((widget) => widget.title).join(', ');
                  const news = `${request.vendor.name} is connected now, and you may read it.${titles ? ` These are on the dashboard already: ${titles}.` : ''} Go on with “${request.why}” on dashboard "${request.board}".`;
                  // The helper waits for this beside the card, so it goes on by itself.
                  if (may && !from) askHelper(`I connected ${request.vendor.name}.${titles ? ` Already on the dashboard: ${titles}.` : ''} Go on.`);
                  return { text: `${request.vendor.name} is connected.${titles ? ` Added ${titles}.` : ''}`,
                    ...(added.length ? { undo: () => Promise.all(added.map((widget) => boardApi.removeWidget(request.board, widget.id))) } : {}),
                    ...(may && from ? { tell: () => openInChat(from, news) } : {}) };
                })} /></div>
            ) : null;
  const notes = <>
                {error && <p role="alert" className="px-3.5 pt-2 text-xs text-destructive">{error}</p>}
                {said && (
                  <p role="status" className="px-3.5 pt-2 text-xs text-muted-foreground">
                    {said.text}
                    {said.undo && <button type="button" className="ml-2 min-h-6 font-medium text-primary hover:underline" onClick={() => void run(async () => { await said.undo!(); })}>Undo</button>}
                    {said.tell && <button type="button" className="ml-2 min-h-6 font-medium text-primary hover:underline" onClick={said.tell}>Tell the agent</button>}
                  </p>
                )}
  </>;
  const pickedChips = board?.widgets.filter(({ widget }) => picked.includes(widget.id)).map(({ widget }) => (
                      <Chip key={widget.id} label={'Leave out ' + widget.title} onClick={() => setPicked(picked.filter((id) => id !== widget.id))}>{widget.title} <X /></Chip>
                    ));

  return (
    <PointerContext.Provider value={pointer}>
      <div className={cn('flex min-h-full flex-col', helping && 'lg:pr-[400px]')}>
      <div className="@container mx-auto flex w-full max-w-6xl flex-1 flex-col">
        <div className="mb-4 flex min-h-8 flex-wrap items-center gap-2">
          {renaming && board ? (
            <form className="min-w-0 flex-1" onSubmit={(event) => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get('name')).trim();
              setRenaming(false);
              if (name && name !== board.name) void run(async () => { await boardApi.change(board.id, { name }); });
            }}>
              <input name="name" aria-label="Name of this dashboard" autoFocus defaultValue={board.name} maxLength={80} onBlur={(event) => event.currentTarget.form?.requestSubmit()}
                onKeyDown={(event) => { if (event.key === 'Escape') { event.currentTarget.value = board.name; setRenaming(false); } }}
                className="w-full max-w-sm rounded-md border bg-card px-2 py-1 text-lg/6 font-semibold outline-ring" />
            </form>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <Menu>
                <MenuTrigger className="-ml-2 flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-lg/6 font-semibold hover:bg-accent data-popup-open:bg-accent max-sm:text-base">
                  <h1 className="truncate">{board?.name ?? 'My dashboard'}</h1><ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                </MenuTrigger>
                <MenuPopup align="start" className="min-w-56">
                  {all.map((entry) => <MenuItem key={entry.id} onClick={() => navigate('/dashboards/' + entry.id)}><PanelsTopLeft /> <span className="truncate">{entry.name}</span> {entry.id === current && <Check aria-label="Open now" className="ml-auto" />}</MenuItem>)}
                  {all.length > 0 && <MenuSeparator />}
                  <MenuItem onClick={() => void run(async () => { navigate('/dashboards/' + (await boardApi.create(all.length ? `My dashboard ${all.length + 1}` : 'My dashboard')).id); })}><Plus /> New dashboard</MenuItem>
                  {!empty && <MenuItem onClick={() => setFiles({ kind: 'examples' })}><LayoutTemplate /> Start from an example</MenuItem>}
                  {!empty && <MenuItem onClick={() => setFiles({ kind: 'import' })}><FileUp /> Import from file</MenuItem>}
                  {board && <MenuSeparator />}
                  {board && board.widgets.length > 0 && <MenuItem onClick={() => setFiles({ kind: 'export', id: board.id })}><Download /> Export dashboard</MenuItem>}
                  {board && <MenuItem onClick={() => setRenaming(true)}><Pencil /> Rename</MenuItem>}
                  {board && <MenuItem onClick={() => {
                    if (!window.confirm(`Delete the dashboard “${board.name}”, its ${board.widgets.length} widgets and their saved numbers? This cannot be undone. Your sources stay connected.`)) return;
                    void run(async () => { await boardApi.remove(board.id); navigate('/dashboards', { replace: true }); });
                  }}><Trash2 /> Delete</MenuItem>}
                </MenuPopup>
              </Menu>
            </div>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {hasPeriods && (
              <div role="group" aria-label="Period" className="flex gap-0.5 rounded-md border border-border bg-card p-0.5">
                {PERIODS.map(([hours, label, name]) => (
                  <button key={hours} type="button" aria-label={name} title={name} aria-pressed={range === hours} onClick={() => setRange(hours)}
                    className="h-6 rounded-sm px-2 text-xs whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-foreground max-sm:px-1.5">{label}</button>
                ))}
              </div>
            )}
            {(board?.widgets.length ?? 0) > 1 && <IconButton label="Move widgets" icon={<GripVertical />} aria-pressed={moving} className="aria-pressed:bg-accent aria-pressed:text-primary" onClick={() => setMoving(!moving)} />}
            <Button size="sm" variant="outline" aria-label="Sources" onClick={() => setSheet(true)}>
              <Database />
              <span className="max-sm:sr-only">Sources</span>
              {connections.length > 0 && <span aria-hidden="true" className="ml-0.5 rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground">{connections.length}</span>}
            </Button>
          </div>
        </div>

        {failed && <p role="alert" className="mb-3 text-sm text-destructive">{failed.message} <Button size="sm" variant="ghost" onClick={() => void reload()}>Try again</Button></p>}
        {[...(boards.data?.broken ?? []), ...(board?.broken ?? [])].map((file) => <p key={file.file} role="alert" className="mb-3 break-all text-xs text-destructive">{file.file}: {file.message}</p>)}

        {!empty && board && paused.length > 0 && (
          <div role="region" aria-label="Setup next steps" className={cn(questionSurface(), 'mb-4 flex flex-wrap items-center justify-between gap-3 px-3.5 py-2')}>
            <p className="flex items-center gap-2 text-[13px] font-medium"><CirclePause aria-hidden="true" className="size-4 text-primary" /> {paused.length} paused</p>
            <div className="flex flex-wrap items-center gap-2">
              {missingVendors.length > 0
                ? missingVendors.map((vendor) => (
                  <Button key={vendor.id} size="sm" onClick={() => setConnecting({ vendor, addStarters: false })}>Connect {vendor.name}</Button>
                ))
                : <Button size="sm" onClick={() => setReviewing(paused[0].widget.id)}><ShieldCheck /> Review next</Button>}
            </div>
          </div>
        )}

        {empty ? (
          <Start found={found.data?.found ?? []} examples={examples.data?.examples ?? []} {...{ connections, vendorOf, startWith }} onConnected={connected} onOther={() => setSheet(true)} onFile={setFiles} />
        ) : board ? (
          <div className="grid auto-rows-[104px] grid-flow-dense grid-cols-2 gap-3 @3xl:grid-cols-4">
            {board.layout.map((item) => {
              const entry = board.widgets.find(({ widget }) => widget.id === item.widget);
              return entry && (
                <BoardWidget key={board.id + '/' + item.widget} board={board.id} view={entry} size={item.size} range={range} readings={board.readings[item.widget]} vendor={vendorOf(entry.widget.vendor)}
                  picked={picked.includes(item.widget)} moving={moving} arrived={helping && arrived === item.widget} onAction={(action) => act(entry, item, action)} onDropped={(from) => shift(from, board.layout.indexOf(item))} />
              );
            })}
          </div>
        ) : !failed && <p role="status" className="py-20 text-center text-sm text-muted-foreground">Opening your dashboards…</p>}

        {!helping && <div className="pointer-events-none sticky bottom-0 mt-auto pt-8">
          <div className="pointer-events-auto mx-auto max-w-[620px] rounded-xl border border-border bg-card shadow-lg focus-within:border-primary">
            {sourceCard ?? (
              <>
                {(picked.length > 0 || (suggestions.length > 0 && !said) || showPromptIdeas) && (
                  <div className={cn('flex flex-wrap gap-1.5 px-2.5 pt-2', picked.length === 0 && suggestions.length === 0 && showPromptIdeas && 'max-sm:hidden')}>
                    {pickedChips}
                    {suggestions.map(({ connection, starter }) => <Chip key={connection.id + starter.id} label={'Add ' + starter.title} onClick={() => add(connection, starter)}><Plus /> {starter.title}</Chip>)}
                    {showPromptIdeas && PROMPT_IDEAS.map((idea) => (
                      <Chip key={idea} label={'Ask: ' + idea} onClick={() => ask(idea)}>{idea}</Chip>
                    ))}
                  </div>
                )}
                {notes}
                <form className="flex items-center gap-2 p-1.5 pl-3.5" onSubmit={(event) => { event.preventDefault(); ask(); }}>
                  <Sparkles aria-hidden="true" className="size-4 shrink-0 text-primary" />
                  <input ref={field} value={wish} onChange={(event) => setWish(event.target.value)} maxLength={2000} aria-label="Ask the helper, or say what you want to see"
                    placeholder={picked.length ? (picked.length === 1 ? 'Ask about this' : `Ask about these ${picked.length}`) : 'Ask, or say what you want to see'} className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
                  <Button type="submit" size="icon-sm" aria-label="Ask" title="Ask" disabled={!wish.trim()}><ArrowUp /></Button>
                </form>
              </>
            )}
          </div>
          <div className="h-1" />
        </div>}
      </div>
      </div>
      {helping && (
        <HelperPanel question={question} onTaken={(key) => setQuestion((before) => (before?.key === key ? null : before))}
          prepare={async () => boardApi.onScreen(await needBoard())} onClose={() => setHelping(false)} asksPerson={Boolean(sourceCard)} onWritten={() => { setSaid(null); setPicked([]); }} withPicked={withPicked}
          about={picked.length > 0 && <div className="flex flex-wrap gap-1.5">{pickedChips}</div>}
          workspaces={workspaces.map((workspace) => ({ id: workspace.branchName, title: titleOf(workspace) }))}
          onSendTo={(id, text) => {
            const workspace = workspaces.find((entry) => entry.branchName === id);
            const about = `${text}\n\nIt is about my dashboard “${board?.name ?? 'My dashboard'}”. Read it with dashboard_read (dashboard "${current}").`;
            if (workspace) openInChat(workspace, about);
            else navigate('/new', { state: { initialGoal: about } });
          }}>
          {sourceCard && <div className="mx-3 shrink-0 rounded-lg border border-primary">{sourceCard}</div>}
          <div className="empty:hidden">{notes}</div>
        </HelperPanel>
      )}

      {files && <BoardFiles action={files} vendors={vendors} connections={connections} onClose={() => setFiles(null)}
        onCreated={({ id }) => { setFiles(null); navigate('/dashboards/' + id); void reload(); }} />}
      <BoardSources open={sheet} onOpenChange={setSheet} board={board} vendors={vendors} connections={connections} onChanged={reload} needBoard={needBoard}
        onAdd={(connection, starter) => { setSheet(false); add(connection, starter); }} onWrite={(vendor, connection) => { setSheet(false); setEditing({ vendor, connection, content: starterContent(vendor) }); }} onHelp={getHelp} />
      <Dialog open={reviewed !== undefined} onOpenChange={(open) => { if (!open) setReviewing(null); }}>
        <DialogPopup className="gap-3 overflow-y-auto p-5">
          {reviewed && board && <Review key={reviewed.digest} view={reviewed} vendor={vendorOf(reviewed.widget.vendor)} connections={connections.filter((connection) => connection.vendor === reviewed.widget.vendor && !connection.outdated)}
            onAllow={(connection) => { setReviewing(null); void run(async () => { await boardApi.allow(board.id, reviewed, connection); }); }}
            onConnectVendor={(vendor) => { setReviewing(null); setConnecting({ vendor, addStarters: false }); }}
            onSources={() => { setReviewing(null); setSheet(true); }} />}
        </DialogPopup>
      </Dialog>
    </PointerContext.Provider>
  );
}

function Chip({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" aria-label={label} onClick={onClick} className="flex h-6.5 items-center gap-1.5 rounded-md border px-2 text-xs hover:border-primary focus-visible:outline-2 focus-visible:outline-ring [&_svg]:size-3 [&_svg]:text-muted-foreground">{children}</button>;
}

const START_ROW = 'flex min-h-14 w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-accent focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring';

function StartGlyph({ index }: { index: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 40 24" className="h-6 w-10 shrink-0 text-primary">
      {index % 3 === 0 ? (
        <polyline points="2,19 10,14 18,16 28,7 38,9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      ) : index % 3 === 1 ? (
        <>
          <rect x="4" y="13" width="6" height="9" rx="1.5" fill="currentColor" fillOpacity={0.45} />
          <rect x="13" y="8" width="6" height="14" rx="1.5" fill="currentColor" fillOpacity={0.7} />
          <rect x="22" y="11" width="6" height="11" rx="1.5" fill="currentColor" fillOpacity={0.55} />
          <rect x="31" y="4" width="6" height="18" rx="1.5" fill="currentColor" />
        </>
      ) : (
        <>
          <polyline points="2,12 10,8 19,14 29,6 38,10" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="4" y="17" width="6" height="5" rx="1" fill="currentColor" fillOpacity={0.35} />
          <rect x="13" y="18" width="6" height="4" rx="1" fill="currentColor" fillOpacity={0.35} />
          <rect x="22" y="15" width="6" height="7" rx="1" fill="currentColor" fillOpacity={0.35} />
          <rect x="31" y="16" width="6" height="6" rx="1" fill="currentColor" fillOpacity={0.35} />
        </>
      )}
    </svg>
  );
}

function Start({ found, examples, connections, vendorOf, startWith, onConnected, onOther, onFile }: {
  onFile: (action: FileAction) => void;
  examples: BoardExample[];
  found: FoundSource[]; connections: Connection[]; vendorOf: (id: string) => Vendor | undefined; startWith: (source: FoundSource) => void; onConnected: (connection: Connection) => void; onOther: () => void;
}) {
  const known = connections.filter((connection) => !connection.outdated);
  const more = found.filter((source) => vendorOf(source.vendor) && !known.some((connection) => connection.vendor === source.vendor && JSON.stringify(connection.fields) === JSON.stringify(source.fields)));
  const rows = [
    ...known.map((connection) => ({ key: connection.id, vendor: vendorOf(connection.vendor), name: vendorOf(connection.vendor)?.name ?? connection.vendor, where: connection.name, state: 'Connected', Icon: CircleCheck, go: () => onConnected(connection) })),
    ...more.map((source) => {
      const vendor = vendorOf(source.vendor)!;
      const keyless = vendor.signIn.kind === 'none' || vendor.signIn.optional;
      return { key: source.vendor + source.where, vendor, name: vendor.name, where: source.where, state: keyless ? 'No key needed' : 'Needs a key', Icon: keyless ? Plus : KeyRound, go: () => startWith(source) };
    }),
  ].slice(0, 6);
  return (
    <section aria-labelledby="board-start" className="mx-auto mt-6 w-full max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="board-start" className="text-xl/7 font-semibold tracking-tight">What do you want to keep an eye on?</h2>
        <ol aria-label="How dashboards work" className="flex items-center gap-2 text-xs text-muted-foreground">
          {([[Database, 'Connect'], [ShieldCheck, 'Review'], [MessageSquare, 'Ask']] as const).map(([Icon, word], index) => (
            <li key={word} className="flex items-center gap-1.5">
              {index > 0 && <ArrowRight aria-hidden="true" className="mr-0.5 size-3" />}
              <Icon aria-hidden="true" className="size-4 text-primary" /> {word}
            </li>
          ))}
        </ol>
      </div>

      <div className="grid min-w-0 gap-4 @3xl:grid-cols-2">
        <div className="min-w-0 rounded-card border bg-card p-4">
          <h3 className="mb-3 flex min-h-6 items-center text-sm font-semibold">Sources</h3>
          <div className="min-w-0 divide-y overflow-hidden rounded-md border">
            {rows.map(({ key, vendor, name, where, state, Icon, go }) => (
              <button key={key} type="button" title={state} onClick={go} className={START_ROW}>
                <VendorMark vendor={vendor} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{where}</span>
                </span>
                <span className="sr-only">{state}</span>
                <Icon aria-hidden="true" className={cn('size-4 shrink-0', state === 'Connected' ? 'text-state-done' : 'text-muted-foreground')} />
              </button>
            ))}
            <button type="button" onClick={onOther} className={START_ROW}>
              <VendorMark />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{rows.length ? 'Another source' : 'Connect a source'}</span>
              <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </div>
        </div>

        <div className="min-w-0 rounded-card border bg-card p-4">
          <div className="mb-3 flex min-h-6 items-center gap-1">
            <h3 className="flex-1 text-sm font-semibold">Examples</h3>
            <IconButton label="Start from an example" icon={<LayoutTemplate />} onClick={() => onFile({ kind: 'examples' })} />
            <IconButton label="Import from file" icon={<FileUp />} onClick={() => onFile({ kind: 'import' })} />
          </div>
          {examples.length > 0 && (
            <div className="min-w-0 divide-y overflow-hidden rounded-md border">
              {examples.slice(0, 3).map((entry, index) => (
                <button key={entry.id} type="button" title={entry.about} onClick={() => onFile({ kind: 'examples', initialId: entry.id })} className={START_ROW}>
                  <StartGlyph index={index} />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{entry.name}</span>
                  <span className="sr-only">{entry.vendors.map((id) => vendorOf(id)?.name ?? id).join(', ')}</span>
                  <span className="flex shrink-0 gap-1">{entry.vendors.map((id) => <VendorMark key={id} small vendor={vendorOf(id) ?? { name: id }} />)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Review({ view, vendor, connections, onAllow, onConnectVendor, onSources }: { view: WidgetView; vendor?: Vendor; connections: Connection[]; onAllow: (connection: string) => void; onConnectVendor: (vendor: Vendor) => void; onSources: () => void }) {
  const { widget, allowed } = view;
  const [chosen, setChosen] = useState(view.connection ?? connections[0]?.id);
  const connection = connections.find((entry) => entry.id === chosen);
  const interval = widget.everyMinutes % 60 === 0
    ? widget.everyMinutes === 60 ? 'hour' : (widget.everyMinutes / 60) + ' hours'
    : widget.everyMinutes === 1 ? 'minute' : widget.everyMinutes + ' minutes';
  return (
    <>
      <DialogTitle className="pr-7 text-base break-words">{widget.title}</DialogTitle>
      {widget.about && <p className="text-[13px] break-words text-muted-foreground">{widget.about}</p>}
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs [&_li]:flex [&_li]:items-center [&_li]:gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-primary">
        {!allowed && <li className="font-medium"><CirclePause aria-hidden="true" /> Query paused</li>}
        <li><Database aria-hidden="true" /> {vendor?.name ?? widget.vendor}</li>
        <li><Clock aria-hidden="true" /> Every {interval} while open</li>
        {widget.draw.kind === 'number' && <li><CalendarDays aria-hidden="true" /> Once a day when closed</li>}
      </ul>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs break-all whitespace-pre-wrap">{widget.query}</pre>
      {widget.draw.kind === 'code' && <details>
        <summary className="cursor-pointer text-xs text-primary">View drawing code</summary>
        <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted p-3 text-xs break-all whitespace-pre-wrap">{widget.draw.code}</pre>
      </details>}
      {connections.length > 1 && (
        <label className="grid gap-1 text-[13px] font-medium">Connection
          <select className="rounded-md border bg-card p-2 font-normal" value={chosen} onChange={(event) => setChosen(event.target.value)}>{connections.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>
        </label>
      )}
      {connection && <p className="text-xs break-all text-muted-foreground">{connection.name} · {connection.origin}</p>}
      <div className="flex justify-end">
        {!connection ? <Button size="sm" onClick={() => (vendor ? onConnectVendor(vendor) : onSources())}>Connect {vendor?.name ?? 'a source'}</Button>
          : !allowed || connection.id !== view.connection ? <Button size="sm" onClick={() => onAllow(connection.id)}>Allow this query</Button>
            : <span className="text-xs text-muted-foreground">You allowed this.</span>}
      </div>
    </>
  );
}
