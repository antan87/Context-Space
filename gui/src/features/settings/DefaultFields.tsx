import { Label, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '../../design/index.js';
import type { AIAssistant, ContextSpaceConfig, DetectedEditor } from '../../types.js';

const assistants = new Map<AIAssistant | '', string>([
  ['', 'None (Prompt me)'], ['claude', 'Claude Code'], ['antigravity', 'Antigravity'],
  ['codex', 'Codex'], ['copilot', 'GitHub Copilot'], ['cursor', 'Cursor'], ['pi', 'Pi'],
]);

export function DefaultFields({ config, setConfig, editors, compact = false }: {
  config: ContextSpaceConfig;
  setConfig: (next: ContextSpaceConfig) => void;
  editors: DetectedEditor[];
  compact?: boolean;
}) {
  const known = (value: string | null | undefined) => [...assistants.keys()].find((id) => id === value?.toLowerCase());
  const assistant = known(config.defaultAssistant) ?? '';
  const selectedEditor = editors.find((ed) => ed.command === config.defaultEditor);
  const layout = compact ? 'grid grid-cols-[1fr_52%] items-center gap-2' : 'flex flex-col gap-1.5';
  return <>
    <div className={layout}>
      <Label className="text-sm">Default Assistant</Label>
      <Select
        value={assistant}
        onValueChange={(value) =>
          typeof value === 'string' && setConfig({ ...config, defaultAssistant: known(value) || null })
        }
      >
        <SelectTrigger className="min-w-0" aria-label="Default Assistant">
          <SelectValue>{assistants.get(assistant)}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {[...assistants].map(([value, name]) => <SelectItem key={value} value={value}>{name}</SelectItem>)}
        </SelectPopup>
      </Select>
      {!compact && <span className="text-xs text-muted-foreground">Your preferred workspace context manager.</span>}
    </div>

    <div className={layout}>
      <Label className="text-sm">Preferred Editor</Label>
      <Select
        value={config.defaultEditor || ''}
        onValueChange={(value) =>
          typeof value === 'string' && setConfig({ ...config, defaultEditor: value || null })
        }
      >
        <SelectTrigger className="min-w-0" aria-label="Preferred Editor">
          <SelectValue>
            {selectedEditor
              ? compact ? selectedEditor.name : `${selectedEditor.name} ${selectedEditor.detected ? '(Detected)' : '(Not found)'}`
              : config.defaultEditor || 'No preference'}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          <SelectItem value="">No preference</SelectItem>
          {editors.map((ed) => (
            <SelectItem key={ed.command} value={ed.command}>
              {ed.name} {ed.detected ? '(Detected)' : '(Not found)'}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {!compact && <span className="text-xs text-muted-foreground">Shown first in the “Open with…” workspace chooser.</span>}
    </div>
  </>;
}
