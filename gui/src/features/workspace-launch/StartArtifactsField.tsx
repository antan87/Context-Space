import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { File as FileIcon, Image, Link2, Paperclip, Plus, Upload, X } from 'lucide-react';
import { Button, IconButton, Input } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { fileSizeText } from '../chat/chatFiles.js';
import { UPLOAD_EXTENSIONS } from '../documents/documentMutations.js';
import { parseLink, withFiles, withLink, type StartArtifact } from './startArtifacts.js';

const ACCEPT = [...UPLOAD_EXTENSIONS].join(',');
const NOT_A_LINK = 'That does not look like a web link.';

function filesOf(data: DataTransfer): { files: File[]; folder: boolean } {
  const files: File[] = [];
  let folder = false;
  for (const item of data.items) {
    if (item.kind !== 'file') continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      folder = true;
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return { files, folder };
}

/** Files, pictures and links to start a workspace with. They are only listed here; nothing is sent before Create. */
export function StartArtifactsField({ artifacts, onChange, link, onLinkChange, className }: {
  artifacts: StartArtifact[];
  onChange: (artifacts: StartArtifact[]) => void;
  link: string;
  onLinkChange: (link: string) => void;
  className?: string;
}) {
  const [problems, setProblems] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);

  function addFiles(files: File[], folder = false) {
    const next = withFiles(artifacts, files);
    setProblems([...new Set([...next.problems, ...(folder ? ['A folder cannot be added. Add the files in it instead.'] : [])])]);
    if (next.artifacts.length !== artifacts.length) onChange(next.artifacts);
  }

  function addLink() {
    if (!link.trim()) return;
    const url = parseLink(link);
    setProblems(url ? [] : [NOT_A_LINK]);
    if (!url) return;
    onChange(withLink(artifacts, url));
    onLinkChange('');
  }

  function remove(index: number) {
    onChange(artifacts.filter((_, other) => other !== index));
    requestAnimationFrame(() => {
      const buttons = list.current?.querySelectorAll('button');
      (buttons?.[Math.min(index, buttons.length - 1)] ?? choose.current)?.focus();
    });
  }

  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const data = event.clipboardData;
    // Text copied from an office document carries a picture of itself: the text is what the person means.
    if (!data || (data.types.includes('text/plain') && data.types.includes('text/html'))) return;
    const { files, folder } = filesOf(data);
    if (!files.length && !folder) return;
    event.preventDefault();
    addFiles(files.map((file) => file.name === 'image.png' ? new File([file], 'pasted-picture.png', { type: file.type }) : file), folder);
  });
  const onDrop = useEffectEvent((event: DragEvent) => {
    setDragging(false);
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    const { files, folder } = filesOf(event.dataTransfer);
    addFiles(files, folder);
  });

  // The whole page takes a drop: a file let go beside the box would otherwise replace the app in the browser.
  useEffect(() => {
    const paste = (event: ClipboardEvent) => onPaste(event);
    const drop = (event: DragEvent) => onDrop(event);
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      setDragging(true);
    };
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false); };
    document.addEventListener('paste', paste);
    document.addEventListener('drop', drop);
    document.addEventListener('dragover', over);
    document.addEventListener('dragleave', leave);
    return () => {
      document.removeEventListener('paste', paste);
      document.removeEventListener('drop', drop);
      document.removeEventListener('dragover', over);
      document.removeEventListener('dragleave', leave);
    };
  }, []);

  return (
    <section aria-labelledby="new-workspace-artifacts" className={className}>
      <h2 id="new-workspace-artifacts" className="text-sm font-semibold">
        Artifacts
        <span className="ml-2 text-xs font-normal text-muted-foreground">optional</span>
      </h2>
      <p className="mt-0.5 text-xs text-muted-foreground">What the AI should read first: a brief, a screenshot, a design, a ticket.</p>
      <div className={cn('mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed px-3 py-3 transition-colors duration-150', dragging ? 'border-primary bg-primary/10' : 'border-border')}>
        <Button ref={choose} type="button" variant="outline" size="sm" onClick={() => picker.current?.click()}><Paperclip /> Choose files</Button>
        <span className={cn('flex items-center gap-1.5 text-xs', dragging ? 'font-medium text-primary' : 'text-muted-foreground')}>
          {dragging && <Upload size={14} aria-hidden="true" className="animate-rise" />}{dragging ? 'Let go to add' : 'or drop files here, or paste a picture'}
        </span>
        <input ref={picker} type="file" multiple hidden accept={ACCEPT} aria-label="Artifact files" onChange={(event) => {
          addFiles([...(event.target.files ?? [])]);
          event.target.value = '';
        }} />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Input type="text" inputMode="url" aria-label="Link to add" placeholder="Paste a link" value={link} onChange={(event) => onLinkChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            addLink();
          }} />
        <Button type="button" variant="outline" size="sm" disabled={!link.trim()} onClick={addLink}><Plus /> Add link</Button>
      </div>
      {problems.length > 0 && <div role="alert" className="mt-2 text-xs text-destructive">{problems.map((problem) => <p key={problem}>{problem}</p>)}</div>}
      {artifacts.length > 0 && <ul ref={list} aria-label="Artifacts to add" className="mt-2 divide-y divide-[var(--divider)]">
        {artifacts.map((artifact, index) => {
          const Kind = !artifact.file ? Link2 : artifact.file.type.startsWith('image/') ? Image : FileIcon;
          return <li key={artifact.id} className="flex min-h-9 animate-rise items-center gap-2 text-xs">
          <Kind size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate" title={artifact.url ?? artifact.name}>{artifact.name}</span>
          <span className="shrink-0 text-muted-foreground">{artifact.file ? fileSizeText(artifact.file.size) : 'Link'}</span>
          <IconButton label={`Remove ${artifact.name}`} icon={<X />} onClick={() => remove(index)} />
          </li>;
        })}
      </ul>}
    </section>
  );
}
