import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ChartSpline, Database, Pencil, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  DASHBOARD_RANGES,
  type Connection,
  type DashboardRange,
  type DashboardView,
  type QueryPreview,
  type Vendor,
  type WidgetContent,
  type WidgetResult,
  type WidgetView,
} from '../../../../src/shared/dashboard.js';
import { Button, Composer, IconButton, Switch } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { ConnectionForm } from './ConnectionForm.js';
import { WidgetChart } from './WidgetChart.js';
import { WidgetEditor } from './WidgetEditor.js';
import { chartValues, fieldClass, followsRange, readable, selectClass, starterContent, surface } from './widget.js';

type Screen =
  | { kind: 'home' | 'sources' | 'add' | 'import' }
  | { kind: 'connect'; vendor: Vendor; existing?: Connection; back: Screen }
  | { kind: 'choose'; vendor: Vendor; connection: Connection }
  | { kind: 'editor'; vendor: Vendor; connection: Connection; content: WidgetContent; id?: string }
  | { kind: 'review'; view: WidgetView; selected?: string };

const send = <T,>(path: string, value: unknown, method = 'POST') =>
  apiFetch<T>(path, { method, body: JSON.stringify(value) });
const widgetPath = (base: string, id: string) => base + '/widgets/' + encodeURIComponent(id);
const home: Screen = { kind: 'home' };
const askText = (what: string) =>
  'Build this on my dashboard in Insights: ' + what.trim() + '\n\nUse the dashboard_read, dashboard_query and dashboard_save_widget tools.';
const IDEAS = ['The three numbers that matter most, with what is good and bad', 'What changed this week, and why it might have'];

interface Props {
  workspaceId: string;
  onAsk?: (text: string) => void;
}

export function DashboardPage({ workspaceId, onAsk }: Props) {
  const base = '/api/workspace/' + encodeURIComponent(workspaceId) + '/dashboard';
  const [range, setRange] = useState<DashboardRange>(3);
  const [screen, setScreen] = useState<Screen>(home);
  const [description, setDescription] = useState('');
  const [wish, setWish] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const catalog = useQuery({
    queryKey: ['dashboard', workspaceId],
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    // An agent adds widgets from the chat, so they must appear while the person looks on.
    refetchInterval: 3000,
    queryFn: async () => {
      const [dashboard, { vendors, broken: vendorErrors }, { connections }] = await Promise.all([
        apiFetch<DashboardView>(base),
        apiFetch<{ vendors: Vendor[]; broken: DashboardView['broken'] }>('/api/dashboard/vendors'),
        apiFetch<{ connections: Connection[] }>('/api/dashboard/connections'),
      ]);
      return { ...dashboard, vendors, connections, broken: [...dashboard.broken, ...(vendorErrors ?? [])] };
    },
  });
  function go(next: Screen) {
    setError('');
    setScreen(next);
  }
  async function mutate(action: () => Promise<unknown>, next: Screen) {
    setBusy(true);
    setError('');
    try {
      if ((await action()) === false) return;
      await catalog.refetch();
      go(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function remove(path: string, prompt: string, next: Screen) {
    if (window.confirm(prompt)) void mutate(() => apiFetch(path, { method: 'DELETE' }), next);
  }
  const header = (title: string, back: Screen = home) => (
    <div className="flex items-center gap-2">
      <IconButton label="Back" icon={<ArrowLeft />} onClick={() => go(back)} disabled={busy} />
      <h2 className="text-base font-semibold">{title}</h2>
    </div>
  );
  const warning = error && (
    <p role="alert" className="break-words text-sm text-destructive">
      {error}
    </p>
  );
  if (!catalog.data)
    return catalog.isError ? (
      <div role="alert">
        {catalog.error.message}
        <Button variant="link" onClick={() => void catalog.refetch()}>
          Retry
        </Button>
      </div>
    ) : (
      <p role="status">Loading insights…</p>
    );
  const { widgets, vendors, connections, broken, agents } = catalog.data;
  const shared = connections.filter((c) => !c.outdated && agents.includes(c.id));
  const ranged = widgets.some(({ widget }) => followsRange(widget.query));
  const usable = (vendor: string) => connections.filter((c) => c.vendor === vendor && !c.outdated);
  function start(vendor: Vendor, connection: Connection, path?: string) {
    if (vendor.starters.length) go({ kind: 'choose', vendor, connection });
    else {
      const content = starterContent(vendor);
      if (path) content.query = path;
      go({ kind: 'editor', vendor, connection, content });
    }
  }

  if (screen.kind === 'connect')
    return (
      <ConnectionForm
        vendor={screen.vendor}
        existing={screen.existing}
        base={base}
        shared={!!screen.existing && agents.includes(screen.existing.id)}
        onBack={() => go(screen.back)}
        onConnected={(connection, path) => {
          void catalog.refetch();
          if (screen.back.kind === 'review') go({ ...screen.back, selected: connection.id });
          else if (screen.back.kind === 'sources') go(screen.back);
          else if (onAsk && screen.back.kind === 'home') go(home);
          else start(screen.vendor, connection, path);
        }}
      />
    );

  if (screen.kind === 'editor') {
    const { id, content, vendor, connection } = screen;
    return (
      <WidgetEditor
        initial={content}
        vendor={vendor}
        connection={connection}
        editing={!!id}
        onBack={() => go(home)}
        onPreview={(draft) =>
          send<QueryPreview>(base + '/preview', {
            connection: connection.id,
            widget: { ...draft, title: draft.title || 'Preview' },
            range,
          })
        }
        onSave={async (draft) => {
          const saved = await send<WidgetView>(id ? widgetPath(base, id) : base + '/widgets', draft, id ? 'PUT' : 'POST');
          await catalog.refetch();
          go(
            saved.allowed && saved.connection === connection.id
              ? home
              : { kind: 'review', view: saved, selected: connection.id },
          );
        }}
      />
    );
  }

  if (screen.kind === 'review') {
    const { widget, digest, allowed } = screen.view;
    const vendor = vendors.find((v) => v.id === widget.vendor);
    const options = usable(widget.vendor);
    const current = options.find((c) => c.id === (screen.selected ?? screen.view.connection)) ?? options[0];
    const path = widgetPath(base, widget.id);
    return (
      <div className={surface + ' mx-auto max-w-2xl space-y-4'}>
        {header(widget.title)}
        <p className="text-sm">
          Review what this widget reads from {vendor?.name ?? widget.vendor} every {widget.everyMinutes} min while the
          dashboard is open.
        </p>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
          {widget.query}
        </pre>
        {current && (
          <>
            <label className={fieldClass}>
              Connection
              <select
                className={selectClass}
                value={current.id}
                onChange={(e) => go({ ...screen, selected: e.target.value })}
              >
                {options.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.origin}
                  </option>
                ))}
              </select>
            </label>
            <div className="break-all font-mono text-xs">{current.origin}</div>
            {Object.entries(current.fields).map(([field, value]) => (
              <p key={field} className="break-all text-xs">
                {vendor?.fields.find((f) => f.id === field)?.label ?? field} · {value}
              </p>
            ))}
          </>
        )}
        {warning}
        {error && (
          <Button
            variant="link"
            onClick={async () => {
              const updated = await catalog.refetch();
              const view = updated.data?.widgets.find((item) => item.widget.id === widget.id);
              go(view ? { kind: 'review', view } : home);
            }}
          >
            Reload query
          </Button>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {current && vendor && (
            <>
              {(!allowed || current.id !== screen.view.connection) && (
                <Button
                  disabled={busy}
                  onClick={() => void mutate(() => send(path + '/allow', { digest, connection: current.id }), home)}
                >
                  <ShieldCheck /> Allow query
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => go({ kind: 'editor', content: widget, id: widget.id, vendor, connection: current })}
                disabled={busy}
              >
                Edit widget
              </Button>
            </>
          )}
          {vendor ? (
            <Button variant="ghost" disabled={busy} onClick={() => go({ kind: 'connect', vendor, back: screen })}>
              Connect {vendor.name}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => go({ kind: 'import' })}>
              Import vendor
            </Button>
          )}
          <Button
            variant="ghost"
            className="ml-auto"
            disabled={busy}
            onClick={() => remove(path, 'Delete the widget “' + widget.title + '” from this workspace?', home)}
          >
            Delete widget
          </Button>
        </div>
      </div>
    );
  }

  if (screen.kind === 'import')
    return (
      <div className={surface + ' space-y-4'}>
        {header('Import vendor', { kind: 'sources' })}
        <p className="text-sm">
          Paste a vendor description in JSON. Check the addresses and test query before importing. Keep credentials out of
          this file.
        </p>
        <Composer mono rows={12} aria-label="Vendor description" value={description} onChange={setDescription} />
        {warning}
        <Button
          disabled={!description.trim() || busy}
          onClick={() =>
            void mutate(
              async () => {
                const parsed = JSON.parse(description);
                if (
                  vendors.some((v) => !v.builtIn && v.id === parsed?.id) &&
                  !window.confirm(
                    'Replace this vendor definition on this computer? Existing connections may need to be updated.',
                  )
                )
                  return false;
                await send('/api/dashboard/vendors', parsed);
                setDescription('');
              },
              { kind: 'sources' },
            )
          }
        >
          Import vendor
        </Button>
      </div>
    );

  if (screen.kind === 'choose') {
    const { vendor, connection } = screen;
    return (
      <div className="space-y-3">
        {header('Choose a widget', { kind: 'add' })}
        <p className="text-sm text-muted-foreground">
          {vendor.name} · {connection.name}
        </p>
        {warning}
        {vendor.starters.map((s) => (
          <div key={s.id} className={surface + ' flex flex-wrap items-center gap-2'}>
            <div className="min-w-0 flex-1 basis-52">
              <h3 className="text-sm font-medium">{s.title}</h3>
              <p className="text-xs text-muted-foreground">{s.description}</p>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">What it reads</summary>
                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2">{s.query}</pre>
              </details>
            </div>
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={'Change ' + s.title + ' first'}
              onClick={() => go({ kind: 'editor', vendor, connection, content: starterContent(vendor, s) })}
            >
              Change first
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              aria-label={'Add ' + s.title}
              onClick={() =>
                void mutate(async () => {
                  const { widget, digest } = await send<WidgetView>(base + '/widgets', starterContent(vendor, s));
                  await send(widgetPath(base, widget.id) + '/allow', { digest, connection: connection.id });
                }, home)
              }
            >
              <Plus /> Add
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          onClick={() => go({ kind: 'editor', vendor, connection, content: starterContent(vendor) })}
        >
          <Plus /> Blank widget
        </Button>
      </div>
    );
  }

  if (screen.kind === 'sources' || screen.kind === 'add') {
    const manage = screen.kind === 'sources';
    return (
      <div className="space-y-4">
        {header(manage ? 'Data connections' : 'Choose a data source')}
        <p className="text-sm text-muted-foreground">
          {manage
            ? 'Connections are reusable across workspaces on this computer.'
            : 'Choose an existing connection or connect a new account to start your widget.'}
        </p>
        {warning}
        {vendors.map((vendor) => (
          <section key={vendor.id} className={surface + ' space-y-3'}>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1 basis-44 break-words">
                <h3 className="text-sm font-semibold">{vendor.name}</h3>
                <p className="text-xs text-muted-foreground">{vendor.description}</p>
              </div>
              <Button
                variant="outline"
                disabled={busy}
                aria-label={'Connect ' + vendor.name}
                onClick={() => go({ kind: 'connect', vendor, back: screen })}
              >
                <Plus /> Connect
              </Button>
            </div>
            {connections
              .filter((c) => c.vendor === vendor.id)
              .map((c) => (
                <div key={c.id} className="flex flex-wrap items-center gap-2 border-t pt-3">
                  <div className="min-w-0 flex-1 basis-36 break-words text-sm">
                    {c.name}
                    <p className="text-xs text-muted-foreground">
                      {c.outdated ? 'Reconnect · ' : ''}
                      {c.origin}
                    </p>
                  </div>
                  {manage && !c.outdated && vendor.agentsMayRead && (
                    <label className="flex items-center gap-2 text-xs">
                      <Switch
                        checked={agents.includes(c.id)}
                        disabled={busy}
                        aria-label={'Agents here may read ' + c.name}
                        onCheckedChange={(on) => void mutate(() => send(base + '/agents', { connection: c.id, on }, 'PUT'), screen)}
                      />
                      Agents here may read
                    </label>
                  )}
                  {manage || c.outdated ? (
                    <>
                      <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() => go({ kind: 'connect', vendor, existing: c, back: screen })}
                      >
                        {c.outdated ? 'Reconnect' : 'Edit'}
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          remove(
                            '/api/dashboard/connections/' + encodeURIComponent(c.id),
                            'Disconnect ' + c.name + ' across all workspaces? Widget files will be kept.',
                            screen,
                          )
                        }
                      >
                        Disconnect
                      </Button>
                    </>
                  ) : (
                    <Button variant="outline" onClick={() => start(vendor, c)}>
                      Use connection
                    </Button>
                  )}
                </div>
              ))}
          </section>
        ))}
        <Button variant="ghost" disabled={busy} onClick={() => go({ kind: 'import' })}>
          Import vendor
        </Button>
      </div>
    );
  }

  return (
    <div className="@container space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {ranged && (
          <select
            className={selectClass + ' w-auto!'}
            aria-label="Time range"
            value={range}
            onChange={(e) => setRange(Number(e.target.value) as DashboardRange)}
          >
            {DASHBOARD_RANGES.map((hours) => (
              <option value={hours} key={hours}>
                {hours > 24 ? 'Last ' + hours / 24 + ' days' : 'Last ' + hours + ' hours'}
              </option>
            ))}
          </select>
        )}
        <Button variant="ghost" className="ml-auto" onClick={() => go({ kind: 'sources' })}>
          <Database /> Data connections
        </Button>
        <Button variant={onAsk ? 'outline' : 'default'} onClick={() => go({ kind: 'add' })}>
          <Plus /> Add widget
        </Button>
      </div>
      {onAsk && shared.length > 0 && (
        <form
          className={surface + ' space-y-3'}
          onSubmit={(event) => {
            event.preventDefault();
            if (!wish.trim()) return;
            onAsk(askText(wish));
            setWish('');
          }}
        >
          <label className={fieldClass}>
            What do you want to see?
            <Composer
              className="min-h-16"
              rows={2}
              maxLength={2000}
              value={wish}
              onChange={setWish}
              placeholder="Downloads per day next to our releases, and tell me if a release helped"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {!widgets.length &&
              IDEAS.map((idea) => (
                <Button key={idea} size="sm" variant="ghost" onClick={() => setWish(idea)}>
                  {idea}
                </Button>
              ))}
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">
              Agents here can read {shared.map((c) => c.name).join(', ')}.
            </span>
            <Button type="submit" disabled={!wish.trim()}>
              Ask in chat <ArrowRight />
            </Button>
          </div>
        </form>
      )}
      {catalog.isError && (
        <p role="alert">
          {catalog.error.message}
          <Button variant="link" onClick={() => void catalog.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {broken.map((b) => (
        <p role="alert" key={b.file} className="break-words text-sm">
          {b.file} · {b.message}
        </p>
      ))}
      {!widgets.length && !(onAsk && shared.length) && (
        <div className={surface + ' space-y-3 py-12 text-center'}>
          <ChartSpline className="mx-auto size-8 text-primary" />
          <h2 className="text-base font-semibold">Monitor this workspace</h2>
          <p className="mx-auto max-w-sm text-sm text-muted-foreground">
            {onAsk
              ? 'Connect a source once. Then say in your own words what you want to see, and an agent builds it.'
              : 'Add a widget to turn data from your API into a chart, a number or a table.'}
          </p>
          {onAsk && (
            <div className="flex flex-wrap justify-center gap-2">
              {connections.length > 0 ? (
                <Button onClick={() => go({ kind: 'sources' })}>
                  <Database /> Let agents read a connection
                </Button>
              ) : (
                vendors.map((vendor) => (
                  <Button key={vendor.id} variant="outline" onClick={() => go({ kind: 'connect', vendor, back: home })}>
                    {vendor.name}
                  </Button>
                ))
              )}
            </div>
          )}
        </div>
      )}
      <div className="grid gap-4 @2xl:grid-cols-2">
        {widgets.map((view) => (
          <WidgetCard
            key={view.widget.id}
            view={view}
            base={base}
            range={range}
            ranged={ranged}
            onAsk={onAsk}
            connection={connections.find((c) => c.id === view.connection)}
            vendor={vendors.find((v) => v.id === view.widget.vendor)}
            onReview={async () => {
              const updated = await catalog.refetch();
              const latest = updated.data?.widgets.find((item) => item.widget.id === view.widget.id);
              if (latest) go({ kind: 'review', view: latest });
            }}
          />
        ))}
      </div>
    </div>
  );
}
export default DashboardPage;

function WidgetCard({
  view,
  base,
  range,
  ranged,
  vendor,
  connection,
  onReview,
  onAsk,
}: {
  view: WidgetView;
  base: string;
  range: DashboardRange;
  /** The page offers a time range, so a widget that ignores it says so. */
  ranged: boolean;
  vendor?: Vendor;
  connection?: Connection;
  onReview: () => void;
  onAsk?: Props['onAsk'];
}) {
  const { widget, allowed, digest } = view;
  const visible = usePageVisible();
  const refresh = useRef(false);
  const data = useQuery({
    // The approval digest covers the request. The same response can supply different rows and columns.
    queryKey: ['insights', base, widget.id, digest, view.connection, range, widget.shape],
    enabled: allowed && visible,
    gcTime: 0,
    retry: false,
    refetchInterval: widget.everyMinutes * 60000,
    queryFn: ({ signal }) => {
      const fresh = refresh.current;
      refresh.current = false;
      return apiFetch<WidgetResult>(widgetPath(base, widget.id) + '/data?range=' + range + '&fresh=' + (fresh ? 1 : 0), {
        signal,
      });
    },
  });
  const result = data.data;
  const latest = result?.rows && chartValues(widget.draw, result.rows).values?.at(-1);
  return (
    <article className={surface + ' space-y-4 first:col-span-full'} aria-label={widget.title}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 break-words">
          <h3 className="text-sm font-semibold">{widget.title}</h3>
          <p className="text-xs text-muted-foreground">
            {vendor?.name ?? widget.vendor}
            {connection && connection.name !== vendor?.name ? ' · ' + connection.name : ''}
          </p>
          {widget.about && <p className="mt-1 text-xs text-muted-foreground">{widget.about}</p>}
        </div>
        {allowed && (
          <IconButton
            label={'Refresh ' + widget.title}
            icon={<RefreshCw className={data.isFetching ? 'animate-spin' : ''} />}
            disabled={data.isFetching}
            onClick={() => {
              refresh.current = true;
              void data.refetch();
            }}
          />
        )}
        <IconButton label={'Manage ' + widget.title} icon={<Pencil />} onClick={onReview} />
      </div>
      {!allowed ? (
        <Button variant="outline" onClick={onReview}>
          Review query
        </Button>
      ) : (
        <>
          {data.isPending && (
            <p role="status" className="text-sm">
              Loading data…
            </p>
          )}
          {(data.error || result?.problem) && (
            <div role="alert" className="text-sm text-destructive">
              {data.error?.message ?? result?.problem?.message}
              {result?.problem?.retryAt && ' · Retry after ' + readable(result.problem.retryAt)}
              <Button variant="link" onClick={onReview}>
                Review query
              </Button>
            </div>
          )}
          {result?.rows && <WidgetChart draw={widget.draw} rows={result.rows} title={widget.title} />}
          {result?.at && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {result.problem || data.error ? 'Last good data' : 'Updated'} · {readable(result.at)}
                {result.cut ? ' · Partial results' : ''}
                {ranged && !followsRange(widget.query) ? ' · Ignores the time range' : ''}
              </span>
              {onAsk && result.rows?.length ? (
                <Button
                  variant="link"
                  onClick={() =>
                    onAsk(
                      'Help me investigate ' +
                        widget.title +
                        ' at ' +
                        result.at +
                        '.' +
                        (latest == null ? '' : ' Latest value: ' + latest + (widget.draw.unit ?? '') + '.'),
                    )
                  }
                >
                  Discuss in chat
                </Button>
              ) : null}
            </div>
          )}
        </>
      )}
    </article>
  );
}
