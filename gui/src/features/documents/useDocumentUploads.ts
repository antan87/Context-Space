import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  parseDocumentConflict,
  suggestNumberedPath,
  uploadDocument,
  validateUploadFile,
} from './documentMutations.js';
import type { DocumentCatalogItem } from './documentsCatalog.js';
import type { CatalogUpdates } from './useCatalogUpdates.js';

/** A file whose name is taken: the person keeps both or skips it. */
export interface UploadConflict {
  id: string;
  file: File;
  folder: string;
  targetPath: string;
}

const failureText = (file: File, error: unknown) => `${file.name}: ${error instanceof Error ? error.message : 'Upload failed.'}`;

/** Files put into the shown folder, by the button or by dropping them on the list. */
export function useDocumentUploads({ workspaceId, active, readOnly, reading, folder, items, updates, showAllRepos }: {
  workspaceId: string;
  active: boolean;
  readOnly: boolean;
  /** A document is open over the list, so nothing can be dropped on it. */
  reading: boolean;
  folder: string;
  items: readonly DocumentCatalogItem[] | undefined;
  updates: Pick<CatalogUpdates, 'recordUploaded' | 'refreshCatalog'>;
  showAllRepos: () => void;
}) {
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [uploadConflicts, setUploadConflicts] = useState<UploadConflict[]>([]);
  const dragDepthRef = useRef(0);
  const { recordUploaded, refreshCatalog } = updates;

  useEffect(() => {
    if (!active) {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
    }
  }, [active]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
    };
    window.addEventListener('blur', clearDrag);
    return () => window.removeEventListener('blur', clearDrag);
  }, []);

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0 || readOnly) return;
      setUploading(true);
      const nextErrors: string[] = [];
      const nextConflicts: UploadConflict[] = [];
      let uploadedAny = false;

      for (const file of list) {
        const checked = validateUploadFile(file);
        if (!checked.ok) {
          nextErrors.push(checked.error);
          continue;
        }
        try {
          const uploaded = await uploadDocument(workspaceId, {
            file,
            folder,
            createOnly: true,
          });
          uploadedAny = true;
          recordUploaded(uploaded);
        } catch (error) {
          const parsed = parseDocumentConflict(error);
          if (parsed?.code === 'ALREADY_EXISTS') {
            const targetPath = folder ? `${folder}/${checked.fileName}` : checked.fileName;
            nextConflicts.push({
              id: `${targetPath}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              file,
              folder,
              targetPath,
            });
          } else {
            nextErrors.push(failureText(file, error));
          }
        }
      }

      if (uploadedAny) {
        showAllRepos();
        refreshCatalog();
      }
      if (nextErrors.length > 0) {
        setUploadErrors((prev) => [...prev, ...nextErrors]);
      }
      if (nextConflicts.length > 0) {
        setUploadConflicts((prev) => [...prev, ...nextConflicts]);
      }
      setUploading(false);
    },
    [readOnly, workspaceId, folder, recordUploaded, refreshCatalog, showAllRepos],
  );

  const skipUpload = useCallback((id: string) => {
    setUploadConflicts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const keepBoth = useCallback(
    async (entry: UploadConflict) => {
      setUploading(true);
      const existing = new Set((items ?? []).map((i) => i.path));
      let candidatePath = suggestNumberedPath(entry.targetPath, existing);
      try {
        for (let attempt = 0; attempt < 10; attempt += 1) {
          try {
            recordUploaded(await uploadDocument(workspaceId, {
              file: entry.file,
              folder: entry.folder,
              name: candidatePath.slice(candidatePath.lastIndexOf('/') + 1),
              createOnly: true,
            }));
            refreshCatalog();
            skipUpload(entry.id);
            showAllRepos();
            return;
          } catch (error) {
            const parsed = parseDocumentConflict(error);
            if (parsed?.code === 'ALREADY_EXISTS') {
              existing.add(candidatePath);
              candidatePath = suggestNumberedPath(entry.targetPath, existing);
              continue;
            }
            setUploadErrors((prev) => [...prev, failureText(entry.file, error)]);
            skipUpload(entry.id);
            return;
          }
        }
        setUploadErrors((prev) => [...prev, `${entry.file.name}: Could not find an available filename.`]);
        skipUpload(entry.id);
      } finally {
        setUploading(false);
      }
    },
    [items, workspaceId, recordUploaded, refreshCatalog, showAllRepos, skipUpload],
  );

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (readOnly || reading || !event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (readOnly || reading || !event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (readOnly || reading) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (readOnly || reading) return;
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    void uploadFiles(event.dataTransfer.files);
  };

  return {
    isDraggingFiles, uploading, uploadErrors, uploadConflicts, uploadFiles, keepBoth, skipUpload,
    clearUploadErrors: () => setUploadErrors([]),
    dropTarget: { onDragEnter: handleDragEnter, onDragOver: handleDragOver, onDragLeave: handleDragLeave, onDrop: handleDrop },
  };
}

export type DocumentUploads = ReturnType<typeof useDocumentUploads>;
