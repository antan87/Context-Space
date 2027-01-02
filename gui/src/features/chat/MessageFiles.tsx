import { useRef, useState } from 'react';
import { Download, File, FileImage, FileText, Paperclip, X } from 'lucide-react';
import type { ConversationFile } from '../../../../src/agent/conversation-types.js';
import { Dialog, DialogHeader, DialogPopup, DialogTitle, IconButton, Spinner } from '../../design/index.js';
import { documentFileUrl } from '../board/boardActions.js';
import { LivePage } from './LivePage.js';
import { LiveVideo } from './LiveVideo.js';
import { chatFileUrl, fileSizeText, type FileUpload, type MadeFile } from './chatFiles.js';

const CARD = 'inline-flex min-h-9 min-w-0 max-w-full items-center gap-2 rounded-card border border-border bg-card px-2.5 py-1.5 text-left text-xs text-foreground hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const PICTURE_FRAME = 'max-w-full overflow-hidden rounded-card border border-border bg-card hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** The files of a message: pictures shown, and opened large on a click; anything else as a card that downloads it. */
export function MessageFiles({ workspaceId, files }: { workspaceId: string; files: readonly ConversationFile[] }) {
  const [open, setOpen] = useState<ConversationFile | null>(null);
  const [shown, setShown] = useState(false);
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  if (!files.length) return null;
  return (
    <div className="not-prose mt-2 flex flex-wrap items-start gap-2" data-message-files="">
      {files.map((file) => {
        const url = chatFileUrl(workspaceId, file);
        if (missing.has(file.id)) return (
          <span key={file.id} className={`${CARD} text-muted-foreground`}>
            <FileImage className="size-4 shrink-0" aria-hidden /><span className="truncate">{file.name} is no longer saved</span>
          </span>
        );
        if (file.picture) return (
          <button key={file.id} type="button" aria-label={`Open ${file.name}`} title={file.name} className={PICTURE_FRAME}
            onClick={() => { setOpen(file); setShown(true); }}>
            <img src={url} alt={file.name} className="max-h-60 min-h-6 min-w-6 max-w-full object-contain"
              onError={() => setMissing((current) => new Set(current).add(file.id))} />
          </button>
        );
        return (
          <a key={file.id} href={url} download={file.name} className={CARD} aria-label={`Download ${file.name}`}>
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate font-medium" title={file.name}>{file.name}</span>
            <span className="shrink-0 text-muted-foreground">{fileSizeText(file.size)}</span>
          </a>
        );
      })}
      <Dialog open={shown} onOpenChange={setShown}>
        {open && (
          <DialogPopup className="max-w-5xl">
            <DialogHeader className="flex-row items-center gap-2 pr-14">
              <DialogTitle className="min-w-0 flex-1 truncate text-sm">{open.name}</DialogTitle>
              <a href={chatFileUrl(workspaceId, open)} download={open.name} aria-label={`Download ${open.name}`} title="Download"
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Download className="size-4" aria-hidden />
              </a>
            </DialogHeader>
            <div className="flex min-h-0 justify-center overflow-auto px-6 pb-6">
              <img src={chatFileUrl(workspaceId, open)} alt={open.name} className="max-h-[75vh] max-w-full object-contain" />
            </div>
          </DialogPopup>
        )}
      </Dialog>
    </div>
  );
}

/** Pages, pictures and documents an agent made in the workspace: they open in the reader beside the chat. */
export function MadeFiles({ workspaceId, files, onOpen, onOpenInBrowser }: {
  workspaceId: string;
  files: readonly MadeFile[];
  onOpen: (path: string) => void;
  onOpenInBrowser?: (url: string, title?: string) => void;
}) {
  // By the entry that wrote it too: a file that is written again gets a new try.
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className="mt-2 flex flex-wrap items-start gap-2" data-made-files="">
      {files.map((file) => {
        const { path, name, kind, repo } = file;
        const version = `${file.entry} ${path}`;
        const isBroken = broken.has(version);
        const breaks = () => setBroken((current) => new Set(current).add(version));
        if (isBroken && file.named) return null;
        if (kind === 'picture' && !isBroken) return (
          <button key={path} type="button" aria-label={`Open ${name}`} title={path} className={PICTURE_FRAME} onClick={() => onOpen(path)}>
            <img src={documentFileUrl(workspaceId, path)} alt={name} className="max-h-60 min-h-6 min-w-6 max-w-full object-contain"
              onError={breaks} />
          </button>
        );
        if (file.live && !isBroken) return <LivePage key={path} workspaceId={workspaceId} file={file} onOpen={onOpen} onRefused={breaks} onOpenInBrowser={onOpenInBrowser} />;
        if (kind === 'video' && !isBroken) return <LiveVideo key={path} workspaceId={workspaceId} file={file} onOpen={onOpen} onRefused={breaks} />;
        return (
          <button key={path} type="button" aria-label={`Open ${name}`} title={path} className={CARD} onClick={() => onOpen(path)}>
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate font-medium">{name}</span>
            {repo && <span className="min-w-0 truncate text-muted-foreground">{repo}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** What the message being written will carry, with each file's own remove button. */
export function AttachedFiles({ workspaceId, files, uploads, onRemove }: {
  workspaceId: string;
  files: readonly ConversationFile[];
  uploads: readonly FileUpload[];
  onRemove: (file: ConversationFile) => void;
}) {
  if (!files.length && !uploads.length) return null;
  return (
    <ul aria-label="Attached files" className="flex flex-wrap gap-1.5 px-1 pb-1 pt-1.5">
      {files.map((file) => (
        <li key={file.id} className="inline-flex h-9 min-w-0 max-w-60 items-center gap-1.5 rounded-md border border-border bg-card pl-1 pr-0.5 text-xs">
          {file.picture
            ? <img src={chatFileUrl(workspaceId, file)} alt="" className="size-7 shrink-0 rounded-sm object-cover" />
            : <File className="ml-1 size-4 shrink-0 text-muted-foreground" aria-hidden />}
          <span className="min-w-0 truncate" title={`${file.name}, ${fileSizeText(file.size)}`}>{file.name}</span>
          <IconButton type="button" label={`Remove ${file.name}`} icon={<X className="size-3.5" aria-hidden />} onClick={() => onRemove(file)} />
        </li>
      ))}
      {uploads.map((upload) => (
        <li key={upload.key} role="status" className="inline-flex h-9 min-w-0 max-w-60 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0 truncate">Attaching {upload.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function AttachButton({ disabled, connecting = false, onFiles }: { disabled: boolean; connecting?: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" multiple hidden data-chat-file-input="" onChange={(event) => {
        const files = [...(event.currentTarget.files ?? [])];
        // The same file can be chosen again after it was removed.
        event.currentTarget.value = '';
        if (files.length) onFiles(files);
      }} />
      <IconButton type="button" size="sm" label="Attach files" icon={<Paperclip className="size-3.5" aria-hidden />}
        disabled={disabled} className={connecting ? 'disabled:opacity-100' : undefined} onClick={() => input.current?.click()} />
    </>
  );
}
