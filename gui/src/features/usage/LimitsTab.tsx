import { useState } from 'react';
import { Input } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { panel, Plan, StatusWord } from './parts.js';
import { Limits } from './ToolDetails.js';
import { checkedText, type ToolRow } from './tokenUsage.js';

export const ACCOUNT_NOTES_KEY = 'ctxspace_account_notes_v1';
interface Note { cost?: string; renews?: string }

function readNotes(): Record<string, Note> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(ACCOUNT_NOTES_KEY) ?? '{}');
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(Object.entries(saved).map(([id, note]) => [id, {
      ...(typeof note?.cost === 'string' ? { cost: note.cost } : {}), ...(typeof note?.renews === 'string' ? { renews: note.renews } : {}),
    }]));
  } catch {
    return {};
  }
}

/** What the browser refused to store. It stays until the window closes, or until a later save takes it along. */
let unsaved: Record<string, Note> = {};

/** The stored notes, with the unsaved ones over them. Read each time, because another tab may have saved. */
function currentNotes(): Record<string, Note> {
  const notes = readNotes();
  for (const [tool, own] of Object.entries(unsaved)) notes[tool] = { ...notes[tool], ...own };
  return notes;
}

/** One card for each tool. No tool tells its price or renewal date, so a person can write them down; they stay in this browser. */
export function LimitsTab({ rows, now, checking }: { rows: readonly ToolRow[]; now: number; checking: boolean }) {
  const [notes, setNotes] = useState(currentNotes);
  function write(id: string, note: Note) {
    unsaved = { ...unsaved, [id]: { ...unsaved[id], ...note } };
    const next = currentNotes();
    setNotes(next);
    try {
      localStorage.setItem(ACCOUNT_NOTES_KEY, JSON.stringify(next));
      unsaved = {};
    } catch { /* Kept in `unsaved`. */ }
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {rows.map((row) => {
        const checked = checkedText(row, now);
        return (
          <section key={row.id} aria-label={`${row.name} limits`} className={cn(panel, 'flex flex-col gap-3')}>
            <div className="flex items-start gap-2">
              <AgentSign agent={row.id} size="lg" />
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold">{row.name}</h2>
                <p className="text-xs">Plan: <Plan row={row} checking={checking} /></p>
              </div>
              <StatusWord row={row} now={now} checking={checking} />
            </div>
            <Limits row={row} now={now} checking={checking} />
            {checked && <p className="text-xs text-muted-foreground">Checked {checked}</p>}
            {row.installed && (
              <div className="mt-auto grid grid-cols-2 gap-3 border-t border-border pt-3 text-xs">
                <label className="space-y-1"><span className="block text-muted-foreground">Monthly cost, added by you</span>
                  <Input size="sm" maxLength={40} placeholder="Not set" value={notes[row.id]?.cost ?? ''} onChange={(event) => write(row.id, { cost: event.target.value })} />
                </label>
                <label className="space-y-1"><span className="block text-muted-foreground">Renewal date, added by you</span>
                  <Input size="sm" type="date" value={notes[row.id]?.renews ?? ''} onChange={(event) => write(row.id, { renews: event.target.value })} />
                </label>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
