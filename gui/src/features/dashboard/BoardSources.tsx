import { useState } from 'react';
import { CodeXml, Pencil, Plus, Unplug } from 'lucide-react';
import type { BoardView, Connection, Vendor, WidgetStarter } from '../../../../src/shared/dashboard.js';
import { Button, IconButton, Pill, questionSurface, Sheet, SheetPopup, SheetTitle, Switch } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { boardApi, boardPath } from './boardData.js';
import { ConnectionForm } from './ConnectionForm.js';
import { QuickConnect } from './QuickConnect.js';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  board: BoardView | undefined;
  vendors: Vendor[];
  connections: Connection[];
  /** Something was saved. */
  onChanged: () => Promise<unknown>;
  /** Gives the dashboard to work on, and makes one when there is none yet. */
  needBoard: () => Promise<string>;
  onAdd: (connection: Connection, starter: WidgetStarter) => void;
  onWrite: (vendor: Vendor, connection: Connection) => void;
  /** Opens a chat with an agent that helps to connect. */
  onHelp?: (vendor: Vendor, failed: boolean) => void;
}

/** Where the data comes from: connect once, use on every dashboard. */
export function BoardSources({ open, onOpenChange, board, vendors, connections, onChanged, needBoard, onAdd, onWrite, onHelp }: Props) {
  const [form, setForm] = useState<{ vendor: Vendor; existing?: Connection } | null>(null);
  const [error, setError] = useState('');
  const agents = board?.agents ?? [];
  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); await onChanged(); } catch (failure) { setError((failure as Error).message); }
  };
  const done = () => { setForm(null); void onChanged(); };
  const connectedVendors = vendors.filter((vendor) => connections.some((connection) => connection.vendor === vendor.id));
  const availableVendors = vendors.filter((vendor) => !connections.some((connection) => connection.vendor === vendor.id));
  const renderVendor = (vendor: Vendor) => {
    const mine = connections.filter((connection) => connection.vendor === vendor.id);
    return (
      <section key={vendor.id} aria-label={vendor.name} className="rounded-card border bg-card p-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13px] font-medium">{vendor.name}</h3>
              {!mine.length && vendor.signIn.kind === 'none' && <Pill tone="done">No key needed</Pill>}
            </div>
            {!mine.length && <p className="mt-0.5 text-xs text-muted-foreground">{vendor.description}</p>}
          </div>
          <IconButton label={(mine.length ? 'Connect another ' : 'Connect ') + vendor.name} icon={<Plus />} onClick={() => setForm({ vendor })} />
        </div>
        {mine.map((connection) => (
          <div key={connection.id} className="mt-2 rounded-md border bg-background">
            <div className="flex items-center gap-1 px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate text-[13px]" title={connection.origin}>{connection.name}</span>
              <IconButton label={'Edit ' + connection.name} icon={<Pencil />} onClick={() => setForm({ vendor, existing: connection })} />
              <IconButton label={'Disconnect ' + connection.name} icon={<Unplug />} onClick={() => {
                if (window.confirm(`Disconnect ${connection.name} for all dashboards and workspaces? Widgets stay, but stop reading.`)) void run(() => boardApi.disconnect(connection.id));
              }} />
            </div>
            {connection.outdated ? (
              <p className="border-t px-3 py-2 text-xs text-warning-foreground">This source changed. Edit it to connect again.</p>
            ) : (
              <>
                {vendor.agentsMayRead && (
                  <label className="flex items-center gap-2 border-t px-3 py-2 text-xs">
                    <span className="flex-1">Agents may read it</span>
                    <Switch checked={agents.includes(connection.id)} aria-label={'Agents may read ' + connection.name} onCheckedChange={(on) => void run(async () => boardApi.agents(await needBoard(), connection.id, on))} />
                  </label>
                )}
                <div className="flex flex-wrap gap-1 border-t p-1.5">
                  {vendor.starters.map((starter) => (
                    <Button key={starter.id} size="sm" variant="ghost" title={starter.description} onClick={() => onAdd(connection, starter)}><Plus /> {starter.title}</Button>
                  ))}
                  <Button size="sm" variant="ghost" onClick={() => onWrite(vendor, connection)}><CodeXml /> Write your own</Button>
                </div>
              </>
            )}
          </div>
        ))}
      </section>
    );
  };
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) setForm(null); onOpenChange(next); }}>
      <SheetPopup side="right" className="w-[min(440px,100vw)] max-w-none">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <div className={form ? 'sr-only' : 'space-y-3 pr-8'}>
            <SheetTitle className="text-base">Sources</SheetTitle>
            <p className={cn(questionSurface(), 'px-3 py-2 text-xs text-muted-foreground')}>
              Connect once on this computer, then reuse across every dashboard. Toggle <span className="font-medium text-foreground">Agents may read it</span> when you want workspace agents to query a source and build charts.
            </p>
          </div>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          {form?.existing ? (
            <ConnectionForm vendor={form.vendor} existing={form.existing} base={board ? boardPath(board.id) : async () => boardPath(await needBoard())} shared={agents.includes(form.existing.id)} readers="Agents" onBack={() => setForm(null)} onConnected={done} />
          ) : form ? (
            <QuickConnect
              vendor={form.vendor} title={'Connect ' + form.vendor.name} forAgents={false} onHelp={onHelp && ((failed) => onHelp(form.vendor, failed))} connect={(input) => boardApi.connect(input)} onCancel={() => setForm(null)}
              onConnected={(connection, may) => void run(async () => { if (may) await boardApi.agents(await needBoard(), connection.id, true); setForm(null); })}
            />
          ) : (
            <>
              {connectedVendors.length > 0 && (
                <div className="space-y-2">
                  <h2 className="text-xs font-medium text-muted-foreground">Connected</h2>
                  <div className="space-y-2">{connectedVendors.map(renderVendor)}</div>
                </div>
              )}
              {availableVendors.length > 0 && (
                <div className="space-y-2">
                  <h2 className="text-xs font-medium text-muted-foreground">Available sources</h2>
                  <div className="space-y-2">{availableVendors.map(renderVendor)}</div>
                </div>
              )}
            </>
          )}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
