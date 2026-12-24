import { ChevronDown, Code2, Sparkles, Terminal } from 'lucide-react';
import { useState } from 'react';
import { VscVscode, VscVscodeInsiders } from 'react-icons/vsc';
import { AntigravityIcon } from '../../components/icons/AntigravityIcon.js';
import { IconButton, Menu, MenuItem, MenuPopup, MenuTrigger, Spinner } from '../../design/index.js';
import { useWorkspaceLaunchTargets } from '../../features/workspace-launch/launchRequests.js';
import { apiFetch } from '../../lib/api/client.js';
import { useConfig } from '../../lib/api/config.js';
import { cn } from '../../lib/utils.js';
import { preferredEditor } from './preferredEditor.js';
import type { ShowToast } from './types.js';

function EditorIcon({ id, name }: { id: string; name: string }) {
  const known = `${id} ${name}`.toLowerCase();
  if (known.includes('insiders')) return <VscVscodeInsiders size={15} className="text-[#24C05A] shrink-0" />;
  if (known.includes('code')) return <VscVscode size={15} className="text-[#007ACC] shrink-0" />;
  if (known.includes('antigravity')) return <AntigravityIcon className="size-3.5 shrink-0" />;
  if (known.includes('cursor')) return <Sparkles size={14} className="text-purple-400 shrink-0" />;
  if (known.includes('powershell') || known.includes('pwsh')) return <Terminal size={14} className="text-info-foreground shrink-0" />;
  if (known.includes('cmd') || known.includes('command prompt')) return <Terminal size={14} className="text-warning-foreground shrink-0" />;
  return <Code2 size={14} className="shrink-0" />;
}

/** Opens the workspace in the person's editor, or in another one that is installed. Nothing when there is none. */
export function OpenInEditor({ workspaceId, showToast }: { workspaceId: string; showToast?: ShowToast }) {
  const targets = useWorkspaceLaunchTargets();
  const config = useConfig().data?.config;
  const [opening, setOpening] = useState<string | null>(null);
  const editors = targets.data?.filter((target) => target.kind === 'editor' && target.available) ?? [];
  const first = preferredEditor(editors, config?.defaultEditor);
  if (!first) return null;

  const open = async (targetId: string) => {
    if (opening) return;
    setOpening(targetId);
    try {
      await apiFetch(`/api/workspace/${encodeURIComponent(workspaceId)}/launch`, { method: 'POST', body: JSON.stringify({ targetId }) });
      showToast?.(`Opened workspace in ${targetId}.`, 'success');
    } catch (e) {
      showToast?.(`Failed to open ${targetId}: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setOpening(null);
    }
  };
  const label = `Open in ${first.name}`;
  const icon = opening === first.id ? <Spinner className="size-3.5" /> : <EditorIcon id={first.id} name={first.name} />;
  // On a phone the title and the menu need the room; the editor opens on the computer, not the phone.
  return (
    <div className="hidden sm:contents">{editors.length > 1 ? (
      <div className="inline-flex h-7 items-center rounded-md border border-border/40 bg-muted/20 text-xs transition-colors">
        <button type="button" disabled={Boolean(opening)} onClick={() => void open(first.id)} title={label} aria-label={label}
          className="inline-flex h-full items-center px-2 text-foreground hover:bg-muted/40 transition-colors cursor-pointer rounded-l-md disabled:opacity-50">
          {icon}
        </button>
        <Menu>
          <MenuTrigger aria-label="Choose editor" title="Choose editor" className="inline-flex h-full w-6 items-center justify-center text-muted-foreground hover:bg-muted/40 hover:text-foreground transition-colors cursor-pointer rounded-r-md border-l border-border/30">
            <ChevronDown size={11} />
          </MenuTrigger>
          <MenuPopup align="end" className="w-52">
            <div className="px-2 py-1 text-xs font-medium text-muted-foreground">Open in Editor</div>
            {editors.map((editor) => (
              <MenuItem key={editor.id} onClick={() => void open(editor.id)}
                className={cn('flex items-center justify-between text-xs py-1.5', editor.id === first.id && 'font-bold text-primary bg-primary/5')}>
                <div className="flex items-center gap-2 min-w-0">
                  <EditorIcon id={editor.id} name={editor.name} />
                  <span className="truncate">{editor.name}</span>
                </div>
                {editor.id === first.id && <span className="text-xs text-primary font-mono">(default)</span>}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </div>
    ) : <IconButton size="sm" label={label} disabled={Boolean(opening)} onClick={() => void open(first.id)} icon={icon} />}</div>
  );
}
