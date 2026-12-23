/**
 * The notes of the Board: adding, changing and deleting one, and the two dialogs for it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../lib/api/client.js';
import type { BoardArea } from './areas/types.js';
import { addNoteChange, boardKey, deleteNoteChange, isBoardAreaId, updateNoteChange, useChangeBoard, type BoardView } from './boardData.js';
import { isNoteConflict } from './noteConflict.js';
import { NoteDialog, type NoteDialogProps } from './NoteDialog.js';

interface BoardNotesOptions {
  workspaceId: string;
  board: BoardView | undefined;
  areas: BoardArea[];
  /** The Area that is open: a new note goes there unless another one is named. */
  openArea: BoardArea | undefined;
  /** Shows a note that was just added. */
  jumpToItem: (item: { areaId: string; nodeId: string }, openReader?: boolean, lightOnly?: boolean) => void;
}

export function useBoardNotes({ workspaceId, board, areas, openArea, jumpToItem }: BoardNotesOptions) {
  const queryClient = useQueryClient();
  const changeBoardMutation = useChangeBoard(workspaceId);
  const boardDbId = board?.dbId;

  // A note that was just added: the board goes to it as soon as the board data has it (no fixed delay; the data may arrive after the mutation returns)
  const boardIdsRef = useRef<Set<string>>(new Set());
  const addRequest = useRef<{ body: string; requestId: string; dbId: string } | null>(null);
  useLayoutEffect(() => { boardIdsRef.current = new Set(board?.cards.map((card) => card.id) ?? []); }, [board]);
  const [addedNoteId, setAddedNoteId] = useState<string | null>(null);
  useEffect(() => {
    if (!addedNoteId) return;
    const area = areas.find((entry) => entry.cards.some((card) => card.id === addedNoteId));
    if (!area) return;
    setAddedNoteId(null);
    jumpToItem({ areaId: area.id, nodeId: addedNoteId }, false, true);
  }, [addedNoteId, areas, jumpToItem]);

  const addNote = useCallback(async (note: { title: string; body?: string; area?: string; step?: string; pinned?: boolean }) => {
    try {
      const before = boardIdsRef.current;
      const changes = [addNoteChange(note)];
      const body = JSON.stringify(changes);
      if (addRequest.current?.body !== body) {
        addRequest.current = boardDbId ? { body, requestId: crypto.randomUUID(), dbId: boardDbId } : null;
      }
      const request = addRequest.current;
      const result = await changeBoardMutation.mutateAsync({ changes, ...(request ? { requestId: request.requestId, dbId: request.dbId } : {}) });
      addRequest.current = null;
      const id = result.addedCardId ?? result.cards.findLast((card) => !before.has(card.id))?.id;
      if (id) setAddedNoteId(id);
      return true;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      console.error('Failed to add note:', err);
      return false;
    }
  }, [changeBoardMutation, boardDbId]);

  const noteConflictSeen = useRef(false);

  const updateNote = useCallback(async (id: string, updates: { title?: string; body?: string; pinned?: boolean; archived?: boolean; area?: string | null; step?: string | null; rev?: number }, dbId?: string) => {
    try {
      await changeBoardMutation.mutateAsync({ changes: [updateNoteChange(id, updates)], dbId: dbId ?? boardDbId });
      noteConflictSeen.current = false;
      return true;
    } catch (err) {
      // Surface server errors (rev conflict, 503 Busy, 409 moved/replaced, 400 validation) so the dialog shows them plainly.
      if (isNoteConflict(err)) noteConflictSeen.current = true;
      if (err instanceof ApiError) throw err;
      console.error('Failed to update note:', err);
      return false;
    }
  }, [changeBoardMutation, boardDbId]);

  const deleteNote = useCallback(async (id: string) => {
    try {
      const card = board?.cards.find((entry) => entry.id === id);
      await changeBoardMutation.mutateAsync({ changes: [deleteNoteChange(id, card?.rev)], dbId: board?.dbId, ...(board?.dbId ? { revision: board.revision } : {}) });
      return true;
    } catch (err) {
      console.error('Failed to delete note:', err);
      return false;
    }
  }, [changeBoardMutation, board]);

  const availableAreas = useMemo(() => areas
    .filter((a) => isBoardAreaId(a.id))
    .map((a) => ({
      id: a.id,
      title: a.data.title,
      steps: a.planItems?.steps?.map((s) => ({ key: s.key, text: s.text, done: s.done })),
    })), [areas]);

  const [createNoteOpen, setCreateNoteOpen] = useState(false);
  const [createNoteDefaults, setCreateNoteDefaults] = useState<{ areaId?: string; stepKey?: string }>({});
  const [editingNote, setEditingNote] = useState<(NonNullable<NoteDialogProps['note']> & { dbId?: string }) | null>(null);
  const editNote = useCallback((note: NonNullable<NoteDialogProps['note']>) => {
    setEditingNote({ ...note, dbId: boardDbId });
  }, [boardDbId]);
  useEffect(() => {
    setEditingNote(null);
    noteConflictSeen.current = false;
  }, [workspaceId]);

  const openCreateNoteDialog = useCallback((defaultAreaId?: string, defaultStepKey?: string) => {
    let targetAreaId = defaultAreaId && isBoardAreaId(defaultAreaId) ? defaultAreaId : undefined;
    if (!targetAreaId) {
      if (openArea && isBoardAreaId(openArea.id)) {
        targetAreaId = openArea.id;
      } else {
        const currentCheckpoint = areas.find((a) => a.data.kind === 'checkpoint' && a.data.current && isBoardAreaId(a.id));
        if (currentCheckpoint) {
          targetAreaId = currentCheckpoint.id;
        } else if (areas.some((a) => a.id === 'plan:own')) {
          targetAreaId = 'plan:own';
        } else {
          const firstValid = areas.find((a) => isBoardAreaId(a.id));
          targetAreaId = firstValid ? firstValid.id : undefined;
        }
      }
    }
    setCreateNoteDefaults({ areaId: targetAreaId, stepKey: defaultStepKey });
    setCreateNoteOpen(true);
  }, [openArea, areas]);

  const noteActions = useMemo(() => ({ addNote, editNote, updateNote, deleteNote, availableAreas }), [addNote, editNote, updateNote, deleteNote, availableAreas]);

  const noteDialogs = (
    <>
      <NoteDialog
        open={createNoteOpen}
        onOpenChange={(open) => {
          if (!open) addRequest.current = null;
          setCreateNoteOpen(open);
        }}
        defaultAreaId={createNoteDefaults.areaId}
        defaultStepKey={createNoteDefaults.stepKey}
        areas={availableAreas}
        onSave={async (newNote) => {
          return addNote({
            title: newNote.title ?? '',
            body: newNote.body,
            pinned: newNote.pinned,
            area: newNote.area ?? undefined,
            step: newNote.step ?? undefined,
          });
        }}
      />
      <NoteDialog
        open={editingNote !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditingNote(null);
            if (noteConflictSeen.current) {
              noteConflictSeen.current = false;
              void queryClient.invalidateQueries({ queryKey: boardKey(workspaceId) });
            }
          }
        }}
        note={editingNote}
        areas={availableAreas}
        onSave={async (updates) => (editingNote ? updateNote(editingNote.id, updates, editingNote.dbId) : false)}
      />
    </>
  );

  return { noteActions, openCreateNoteDialog, noteDialogs };
}
