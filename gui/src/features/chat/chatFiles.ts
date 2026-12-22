import { useState } from 'react';
import {
  MAX_CHAT_FILE_BYTES, MAX_CHAT_FILES, type ConversationEntry, type ConversationFile,
} from '../../../../src/agent/conversation-types.js';
import { API_BASE } from '../../lib/apiBase.js';
import { dashboardSessionFetch } from '../terminal/client.js';
import { classifyMarkdownLink, toWorkspaceRelative } from '../../components/markdownLinks.js';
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
/** Fenced and inline code: a picture written there is shown as code. */
const CODE = /^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1|$(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/gm;
const EMBEDDED = /!\[[^\]]*\]\(<?([^)>\s]+)/g;
const SHOWN = /\.(?:png|jpe?g|gif|webp|svg|html?|pdf|csv|docx|xlsx|pptx)$/i;

export interface MadeFile { path: string; name: string; picture: boolean }

/**
 * The pages, pictures and documents an agent wrote, under the last step of the turn that touched them. Code and Markdown
 * stay in the step list: a coding turn writes many. Files outside the workspace cannot be opened, so they are left out,
 * and so is a picture the reply shows itself.
 */
export function madeFiles(entries: readonly ConversationEntry[], workspaceRoot: string): Map<number, MadeFile[]> {
  const byStep = new Map<number, MadeFile[]>();
  let turn = new Map<string, number>();
  let embedded = new Set<string>();
  const finish = () => {
    for (const [path, index] of turn) {
      if (embedded.has(path)) continue;
      byStep.set(index, [...(byStep.get(index) ?? []), { path, name: path.split('/').pop()!, picture: PICTURE.test(path) }]);
    }
    turn = new Map();
    embedded = new Set();
  };
  entries.forEach((entry, index) => {
    if (entry.kind === 'user') finish();
    if (entry.kind === 'agent' && entry.text.includes('![')) {
      for (const [, source] of entry.text.replace(CODE, '').matchAll(EMBEDDED)) {
        const target = classifyMarkdownLink(source, { workspaceRoot });
        if (target.kind === 'workspace-file') embedded.add(target.path);
      }
    }
    if (entry.kind !== 'activity' || entry.status !== 'completed') return;
    if (entry.tool === 'delete' || entry.tool === 'move') {
      for (const path of entry.paths) turn.delete(toWorkspaceRelative(path, workspaceRoot) ?? '');
    } else if (entry.tool === 'edit') {
      for (const path of entry.paths) {
        const relative = SHOWN.test(path) ? toWorkspaceRelative(path, workspaceRoot) : null;
        if (relative) turn.set(relative, index);
      }
    }
  });
  finish();
  return byStep;
}
