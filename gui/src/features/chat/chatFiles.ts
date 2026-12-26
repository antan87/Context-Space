import { useState } from 'react';
import {
  MAX_CHAT_FILE_BYTES, MAX_CHAT_FILES, type ConversationEntry, type ConversationFile,
} from '../../../../src/agent/conversation-types.js';
import { API_BASE } from '../../lib/apiBase.js';
import { dashboardSessionFetch } from '../terminal/client.js';
import { classifyMarkdownLink, toWorkspaceRelative } from '../../components/markdownLinks.js';
import { isAiArtifact } from '../documents/artifactFiles.js';
import { conversationPath } from './useConversationView.js';

export function chatFileUrl(workspaceId: string, file: Pick<ConversationFile, 'id' | 'name'>): string {
  return `${API_BASE}${conversationPath(workspaceId)}/files/${file.id}/${encodeURIComponent(file.name)}`;
}

export function fileSizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  return kilobytes < 1000 ? `${Math.max(1, Math.round(kilobytes))} KB` : `${(kilobytes / 1024).toFixed(1)} MB`;
}

/**
 * The files a paste carries. Office apps add a picture of the copied text: with both plain and rich text on the
 * clipboard the person means the text. A picture copied from a web page has rich text only, and a file only a name.
 */
export function pastedFiles(clipboard: Pick<DataTransfer, 'files' | 'getData'>): File[] {
  return clipboard.getData('text/plain').trim() && clipboard.getData('text/html') ? [] : [...clipboard.files];
}

/** The dropped files, and whether a folder was among them: the browser hands a folder over as a file that cannot be read. */
export function droppedFiles(transfer: DataTransfer): { files: File[]; folder: boolean } {
  const files: File[] = [];
  let folder = false;
  for (const item of transfer.items) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (item.webkitGetAsEntry?.()?.isDirectory) folder = true;
    else if (file) files.push(file);
  }
  return { files, folder };
}

async function uploadChatFile(workspaceId: string, file: File): Promise<ConversationFile> {
  const response = await dashboardSessionFetch(`${conversationPath(workspaceId)}/files?name=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  });
  const result = await response.json().catch(() => null) as (ConversationFile & { error?: string }) | null;
  if (!response.ok || !result?.id) throw new Error(result?.error ?? 'The file could not be saved.');
  return result;
}

export const FILE_COUNT_MESSAGE = `Attach up to ${MAX_CHAT_FILES} files to a message.`;

export interface FileUpload { key: string; name: string; draftKey: string }

/** Uploads files as soon as they are added, so the message only has to name them. Each goes into the draft it was added to. */
export function useFileUploads(workspaceId: string, onSaved: (draftKey: string, file: ConversationFile) => void, onError: (message: string) => void) {
  const [uploads, setUploads] = useState<FileUpload[]>([]);
  function add(files: File[], draftKey: string, attached: number) {
    const waiting = uploads.filter((upload) => upload.draftKey === draftKey).length;
    if (attached + waiting + files.length > MAX_CHAT_FILES) {
      onError(FILE_COUNT_MESSAGE);
      return;
    }
    for (const file of files) {
      if (file.size > MAX_CHAT_FILE_BYTES) {
        onError(`${file.name} is too large. Files can be up to ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB.`);
        continue;
      }
      const key = crypto.randomUUID();
      setUploads((current) => [...current, { key, name: file.name, draftKey }]);
      uploadChatFile(workspaceId, file)
        .then((saved) => onSaved(draftKey, saved))
        .catch((reason) => onError(`Could not attach ${file.name}: ${reason instanceof Error ? reason.message : 'the app did not answer.'}`))
        .finally(() => setUploads((current) => current.filter((upload) => upload.key !== key)));
    }
  }
  return { uploads, add };
}

const PICTURE = /\.(?:png|jpe?g|gif|webp|svg)$/i;
/** A picture an agent looks at. An SVG is read as code. */
const PHOTO = /\.(?:png|jpe?g|gif|webp)$/i;
const PAGE = /\.html?$/i;
const MARKDOWN = /\.(?:md|markdown)$/i;
/** Fenced and inline code: a picture written there is shown as code. */
const CODE = /^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1|$(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/gm;
const LINKED = /(!?)\[[^\]]*\]\((?:<([^<>\n]+)>|((?:[^()<>\s]|\([^()\s]*\))+))/g;
const SHOWN = /\.(?:png|jpe?g|gif|webp|svg|html?|pdf|csv|docx|xlsx|pptx)$/i;

/** Whether a text has this file name, and not only as a part of a longer one. */
function names(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (!/[\w-]/.test(text[at - 1] ?? '') && !/[\w-]/.test(text[at + name.length] ?? '')) return true;
  }
  return false;
}

export interface MadeFile {
  path: string;
  name: string;
  kind: 'picture' | 'page' | 'document';
  /** The repository of the workspace it is in. */
  repo?: string;
  /** The entry that wrote or named it last, so a page that is written again is loaded again. */
  entry: number;
  /** The newest place in the chat with this page: only that one runs it, since the file holds only its newest version. */
  live?: true;
  /** The reply only links to it, so it may not exist. */
  named?: true;
}

/**
 * The pages, pictures and documents an agent wrote, under the last step of the turn that touched them. Code stays in the
 * step list, and so does Markdown in a repository or for the AI: a coding turn writes many. A picture or page that the reply
 * only links to (a screenshot a command saved) goes under the reply, and so does one the agent looked at and then names: a
 * command made it, so no step says it was written. Files outside the workspace cannot be opened, so they
 * are left out, and so is a picture the reply shows itself.
 */
export function madeFiles(entries: readonly ConversationEntry[], workspaceRoot: string, repos: readonly string[] = []): Map<number, MadeFile[]> {
  const repoNames = new Set(repos.map((repo) => repo.split(/[\\/]/).filter(Boolean).at(-1)));
  const repoOf = (path: string) => {
    const [first, ...rest] = path.split('/');
    return rest.length > 0 && repoNames.has(first) ? first : undefined;
  };
  const isShown = (path: string) => SHOWN.test(path)
    || (MARKDOWN.test(path) && !repoOf(path) && !/(?:^|\/)\./.test(path) && !isAiArtifact(path));
  const byEntry = new Map<number, MadeFile[]>();
  const newestPage = new Map<string, MadeFile>();
  let turn = new Map<string, { entry: number; named?: true }>();
  let embedded = new Set<string>();
  /** The pictures the agent looked at in this turn. */
  let seen = new Set<string>();
  const finish = () => {
    for (const [path, { entry, named }] of turn) {
      if (embedded.has(path)) continue;
      const repo = repoOf(path);
      const file: MadeFile = {
        path, name: path.split('/').pop()!, kind: PICTURE.test(path) ? 'picture' : PAGE.test(path) ? 'page' : 'document',
        entry, ...(repo ? { repo } : {}), ...(named ? { named } : {}),
      };
      byEntry.set(entry, [...(byEntry.get(entry) ?? []), file]);
      if (file.kind === 'page') newestPage.set(path, file);
    }
    turn = new Map();
    embedded = new Set();
    seen = new Set();
  };
  entries.forEach((entry, index) => {
    if (entry.kind === 'user') finish();
    if (entry.kind === 'agent' && entry.text.includes('](')) {
      for (const [, shows, bracketed, plain] of entry.text.replace(CODE, '').matchAll(LINKED)) {
        const target = classifyMarkdownLink((bracketed ?? plain)!, { workspaceRoot });
        if (target.kind !== 'workspace-file') continue;
        if (shows) embedded.add(target.path);
        else if (PICTURE.test(target.path) || PAGE.test(target.path)) {
          // The newest reply that links to it, unless this turn wrote it.
          const known = turn.get(target.path);
          if (!known || known.named) turn.set(target.path, { entry: index, named: true });
        }
      }
    }
    if (entry.kind === 'agent') {
      for (const path of seen) if (!turn.has(path) && names(entry.text, path.split('/').pop()!)) turn.set(path, { entry: index });
    }
    if (entry.kind !== 'activity' || entry.status !== 'completed') return;
    if (entry.tool === 'delete' || entry.tool === 'move') {
      for (const path of entry.paths) {
        const relative = toWorkspaceRelative(path, workspaceRoot) ?? '';
        turn.delete(relative);
        seen.delete(relative);
      }
    } else if (entry.tool === 'read') {
      for (const path of entry.paths) {
        const relative = toWorkspaceRelative(path, workspaceRoot);
        if (relative && PHOTO.test(relative)) seen.add(relative);
      }
    } else if (entry.tool === 'edit') {
      for (const path of entry.paths) {
        const relative = toWorkspaceRelative(path, workspaceRoot);
        if (relative && isShown(relative)) turn.set(relative, { entry: index });
      }
    }
  });
  finish();
  for (const file of newestPage.values()) file.live = true;
  // An earlier reply that only links to a page needs no card: its link opens the page, and the newest card shows it.
  for (const [entry, files] of byEntry) {
    const kept = files.filter((file) => file.kind !== 'page' || file.live || !file.named);
    if (kept.length) byEntry.set(entry, kept);
    else byEntry.delete(entry);
  }
  return byEntry;
}
