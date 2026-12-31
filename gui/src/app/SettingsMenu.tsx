import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Folder, FolderOpen, GitBranch, Monitor, NotebookPen, Settings, Smartphone, X, Zap } from 'lucide-react';
import { Button, IconButton, Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from '../design/index.js';
import { useEditorDetect } from '../lib/api/tools.js';
import { DefaultFields } from '../features/settings/DefaultFields.js';
import { workspaceMenuPath } from '../features/workspace-shell/destinations.js';
import type { ContextSpaceConfig } from '../types.js';

export type DefaultValues = Pick<ContextSpaceConfig, 'defaultAssistant' | 'defaultEditor'>;

export interface AppDefaults {
  config: ContextSpaceConfig;
  hasDraft: boolean;
  save: (defaults: DefaultValues) => Promise<void>;
  saveStatus: 'success' | 'error' | null;
  saveError?: { message: string } | null;
}

function QuickDefaults({ config, hasDraft, save, saveStatus, saveError }: AppDefaults) {
  const editors = useEditorDetect();
  const [draft, setDraft] = useState(config);
  const [saving, setSaving] = useState(false);
  const dirty = draft.defaultAssistant !== config.defaultAssistant || draft.defaultEditor !== config.defaultEditor;
  if (hasDraft) return <p className="text-sm">Finish your unsaved changes in app settings.</p>;
  return <fieldset disabled={saving} className="min-w-0 space-y-3">
    <DefaultFields compact config={draft} setConfig={setDraft} editors={editors.data ?? []} />
    {editors.isError && <p role="alert" className="text-xs">Could not check installed editors.</p>}
    {dirty && <Button size="sm" disabled={saving} onClick={async () => {
      setSaving(true);
      try { await save({ defaultAssistant: draft.defaultAssistant, defaultEditor: draft.defaultEditor }); }
      finally { setSaving(false); }
    }}>{saving ? 'Saving…' : 'Save defaults'}</Button>}
    {!dirty && saveStatus === 'success' && <p role="status" className="text-xs">App settings saved</p>}
    {saveStatus === 'error' && <p role="alert" className="text-xs text-destructive">{saveError?.message ?? 'Could not save app settings.'}</p>}
  </fieldset>;
}

const row = 'flex min-h-10 items-center gap-2 rounded-md px-1 text-sm hover:bg-accent [&_svg:last-child]:ml-auto [&_svg]:text-muted-foreground';
const heading = 'flex items-center gap-2 text-sm font-semibold [&_svg]:shrink-0 [&_svg]:text-primary';
const scope = 'ml-auto truncate rounded bg-primary/10 px-2 py-1 text-xs font-medium text-primary';

export function SettingsMenu({ branch, title, defaults, onNavigate }: {
  branch?: string; title?: string; defaults?: AppDefaults; onNavigate: (global: boolean) => void;
}) {
  const headingRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  function navigate(global = false) {
    setOpen(false);
    onNavigate(global);
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium hover:bg-accent data-popup-open:bg-accent max-sm:px-1">
      <Settings size={16} className="max-[380px]:hidden" /> Settings
    </PopoverTrigger>
    <PopoverPopup initialFocus={headingRef} align="end" className="w-[26rem] max-w-[calc(100vw-1rem)]" viewportClassName="py-0">
      <div tabIndex={-1} ref={headingRef} className="flex items-center justify-between border-b py-2 outline-none">
        <PopoverTitle className="text-base">Settings</PopoverTitle>
        <PopoverClose render={<IconButton label="Close settings" icon={<X />} />} />
      </div>
      <section className="space-y-3 py-3">
        <h3 className={heading}><Monitor size={16} /> App settings <span className={scope}>All workspaces</span></h3>
        {open && defaults && <QuickDefaults {...defaults} />}
        <Link to="/settings" className={row} onClick={() => navigate(true)}>
          <Folder size={16} /> Folders, storage and all app settings <ChevronRight size={15} />
        </Link>
        {defaults?.config.phonePreview?.on === true && <Link to="/settings#phones" className={row} onClick={() => navigate(true)}>
          <Smartphone size={16} /> Phones <ChevronRight size={15} />
        </Link>}
      </section>
      {branch && <section className="border-t py-3">
        <h3 className={heading}><FolderOpen size={16} /><span className="shrink-0">Workspace settings</span>
          <span className={scope} title={title}>{title}</span>
        </h3>
        <Link className={row + ' mt-2'} to={workspaceMenuPath(branch, 'skills')} onClick={() => navigate()}>
          <Zap size={16} /> Skills <ChevronRight size={15} />
        </Link>
        <Link className={row} to={workspaceMenuPath(branch, 'overview')} state={{ workspaceSettings: 'brief' }} onClick={() => navigate()}>
          <NotebookPen size={16} /> Task brief and rules <ChevronRight size={15} />
        </Link>
        <Link className={row} to={workspaceMenuPath(branch, 'overview')} state={{ workspaceSettings: 'workflow' }} onClick={() => navigate()}>
          <GitBranch size={16} /> Repositories and workflow <ChevronRight size={15} />
        </Link>
      </section>}
    </PopoverPopup>
  </Popover>;
}
