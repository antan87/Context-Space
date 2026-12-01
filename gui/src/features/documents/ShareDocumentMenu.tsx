import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Share2 } from 'lucide-react';
import { Button, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '../../design/index.js';
import { copyPictureToClipboard, safeCopyToClipboard } from '../../lib/clipboard.js';
import type { DocumentKind } from '../work-guidance/DocumentPreview.js';

export interface ShareDocumentMenuProps {
  docPath: string;
  kind: DocumentKind;
  content?: string;
  fileUrl: string;
  downloadHref: string;
  resolveImageUrl?: (src: string) => string | null;
  disabled?: boolean;
  compact?: boolean;
  positionerClassName?: string;
}

const sourceLabels = {
  markdown: 'Copy Markdown',
  text: 'Copy text',
  html: 'Copy HTML source',
} as const;

export function ShareDocumentMenu({
  docPath, kind, content, fileUrl, downloadHref, resolveImageUrl, disabled, compact, positionerClassName,
}: ShareDocumentMenuProps) {
  const operation = useRef<AbortController | null>(null);
  const statusGeneration = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [status, setStatus] = useState<{ message: string; generation: number } | null>(null);
  const cancelOperation = useCallback(() => {
    operation.current?.abort();
    clearTimeout(timer.current);
  }, []);
  useLayoutEffect(() => {
    setStatus(null);
    return cancelOperation;
  }, [cancelOperation, docPath, kind, disabled]);

  const run = async (action: (signal: AbortSignal) => Promise<string | undefined>, errorMessage: string) => {
    cancelOperation();
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    const generation = ++statusGeneration.current;
    setStatus(null);
    let message: string | undefined;
    try {
      message = await action(signal);
    } catch {
      message = errorMessage;
    }
    if (message && !signal.aborted) {
      setStatus({ message, generation });
      timer.current = setTimeout(() => {
        if (!signal.aborted) setStatus(null);
      }, 2500);
    }
  };

  const filename = docPath.split(/[\\/]/).at(-1) || 'document';
  const textKind = kind === 'markdown' || kind === 'text' || kind === 'html' ? kind : null;
  const canExport = textKind === 'markdown' || textKind === 'text';
  const copyFormatted = () => {
    if (!textKind || content === undefined) return;
    void run(async signal => {
      const { copyFormattedDocument } = await import('./documentShare.js');
      signal.throwIfAborted();
      return (await copyFormattedDocument({ kind: textKind, content })).message;
    }, 'Could not copy document');
  };
  const copySource = () => {
    if (!textKind || content === undefined) return;
    void run(async () => {
      if (!await safeCopyToClipboard(content)) return 'Could not copy document';
      if (textKind === 'markdown') return 'Copied Markdown';
      return textKind === 'html' ? 'Copied HTML source' : 'Copied text';
    }, 'Could not copy document');
  };
  const copyPicture = () => {
    void run(async signal => {
      const result = await copyPictureToClipboard({ src: fileUrl, fallbackPath: docPath, isCurrent: () => !signal.aborted });
      return result.kind === 'image' ? 'Copied picture' : result.message;
    }, 'Could not copy picture');
  };
  const shareStandalone = (print: boolean) => {
    if (!textKind || content === undefined) return;
    void run(async signal => {
      const {
        buildStandaloneHtmlDocument,
        downloadStandaloneHtml,
        exportFilenameFor,
        inlineLocalImages,
        printStandaloneHtml,
        renderMarkdownToSanitizedHtml,
      } = await import('./documentShare.js');
      signal.throwIfAborted();
      const inlineImages = textKind === 'markdown' && resolveImageUrl
        ? await inlineLocalImages(renderMarkdownToSanitizedHtml(content), resolveImageUrl, undefined, signal)
        : undefined;
      signal.throwIfAborted();
      const html = buildStandaloneHtmlDocument({ title: filename, path: docPath, kind: textKind, content, inlineImages });
      if (print) return (await printStandaloneHtml(html, { signal })).message;
      downloadStandaloneHtml(exportFilenameFor(docPath, 'html'), html);
      return 'Exported HTML';
    }, print ? 'Could not open print dialog' : 'Could not export HTML');
  };

  return (
    <>
      <Menu modal={false}>
        <MenuTrigger
          disabled={disabled}
          render={<Button size="sm" variant="outline" className={compact ? 'h-6 gap-1 px-1.5' : 'gap-1 px-2'} />}
        >
          <Share2 aria-hidden="true" size={13} />
          Share
        </MenuTrigger>
        <MenuPopup align="end" className="w-52" positionerClassName={positionerClassName}>
          {textKind && (
            <>
              <MenuItem disabled={content === undefined} onClick={copyFormatted}>Copy formatted</MenuItem>
              <MenuItem disabled={content === undefined} onClick={copySource}>{sourceLabels[textKind]}</MenuItem>
            </>
          )}
          {kind === 'image' && <MenuItem disabled={!fileUrl} onClick={copyPicture}>Copy picture</MenuItem>}
          {(textKind || kind === 'image') && <MenuSeparator />}
          <MenuItem
            render={<a href={downloadHref} download={filename} />}
            onClick={() => {
              cancelOperation();
              setStatus(null);
            }}
          >
            Download original
          </MenuItem>
          {canExport && (
            <MenuItem disabled={content === undefined} onClick={() => shareStandalone(false)}>Export standalone HTML</MenuItem>
          )}
          {textKind && (
            <MenuItem disabled={content === undefined} onClick={() => shareStandalone(true)}>Print / Save as PDF</MenuItem>
          )}
        </MenuPopup>
      </Menu>
      <span role="status" aria-live="polite" aria-atomic="true" className={status ? 'min-w-0 max-w-40 truncate text-xs text-muted-foreground' : 'sr-only'} title={status?.message}>
        {status && <span key={status.generation}>{status.message}</span>}
      </span>
    </>
  );
}
