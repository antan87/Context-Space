/**
 * The Board's reader: what it shows, the way back through what was followed from it, and walking to the next card.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { describeOpener, documentRequests, invalidateReferenceIntent, openCodeWindow, referenceIntentIsCurrent, useDocumentRequest } from '../workspace-shell/openRequests.js';
import { useOpenFileReference } from '../workspace-shell/useOpenFileReference.js';
import type { BoardArea } from './areas/types.js';
import type { ReaderTarget } from './boardActions.js';
import { fileTitle } from './boardDock.js';
import { isPicturePath, pictureName } from './boardLayout.js';
import { collectAreaReaderTargets, findReaderTargetIndex, isSameReaderTarget, pictureFallback, useReaderLayout } from './boardReaderLayout.js';
import { backLabel, backTarget, backTrail, pushTrail, startTrail } from './boardReaderTrail.js';
import type { OpenReader, SteppedState } from './boardState.js';
import { BOARD_NODE, nodeById } from './canvasView.js';
import { commitOpenFor } from './commitSequence.js';
import { isAnswerCardId } from './questionsArea.js';

interface BoardReaderOptions {
  workspaceId: string;
  workspacePath: string | undefined;
  active: boolean;
  areas: BoardArea[];
  activeArea: BoardArea | undefined;
  stepped: SteppedState;
  /** The open Area and its title as they are now, for an answer that arrives later. */
  steppedRef: RefObject<SteppedState>;
  activeAreaTitleRef: RefObject<string | undefined>;
  setThreadSelectedId: Dispatch<SetStateAction<string | null>>;
}

export function useBoardReader({ workspaceId, workspacePath, active, areas, activeArea, stepped, steppedRef, activeAreaTitleRef, setThreadSelectedId }: BoardReaderOptions) {
  const [reader, setReader] = useState<OpenReader | null>(null);
  const [layout, setLayout] = useReaderLayout();
  const requests = useRef(0);
  const openerRef = useRef<HTMLElement | null>(null);
  /** Which node and control the opener was, to find it again when the rows were laid out again and its button was drawn anew. */
  const openerWasRef = useRef<{ node: string; label: string } | null>(null);
  const pressedLinkRef = useRef<HTMLElement | null>(null);

  const show = useCallback((target: ReaderTarget, from: HTMLElement | null, preserveIntent = false) => {
    if (!preserveIntent) invalidateReferenceIntent();
    // A commit opens in the Code window (its Commits mode), with the commits of the row it was pressed in, in the order the row shows them.
    const commitOpen = commitOpenFor(areas, target);
    if (commitOpen) {
      openCodeWindow(workspaceId, { opener: from ?? pressedLinkRef.current, commit: commitOpen, area: commitOpen.sequence?.label ?? activeAreaTitleRef.current, preserveIntent: true });
      return;
    }
    openerRef.current = from ?? pressedLinkRef.current;
    const openerNode = openerRef.current?.closest(BOARD_NODE);
    const node = target.card && openerNode?.matches(nodeById(target.card)) ? target.card : openerNode?.getAttribute('data-id');
    const label = openerRef.current?.getAttribute('aria-label') ?? (openerRef.current instanceof HTMLAnchorElement ? openerRef.current.textContent?.trim() : null);
    openerWasRef.current = node && label ? { node, label } : null;
    requests.current += 1;
    const orderedAreas = stepped
      ? [...areas.filter((a) => a.id === stepped.areaId), ...areas.filter((a) => a.id !== stepped.areaId)]
      : areas;
    const allTargets = orderedAreas.flatMap((a) => collectAreaReaderTargets(a));
    const matching = allTargets.find((t) =>
      isSameReaderTarget(t, target)
      || (!target.card && !t.source && !target.source && !t.repo && !target.repo && !t.commit && !target.commit && !isAnswerCardId(t.card) && t.path === target.path),
    );
    const unmatchedPicture = !matching && !target.source && !target.commit && !target.knowledge && isPicturePath(target.path);
    const fallback = unmatchedPicture ? pictureFallback(target.path, target.repo) : null;
    const resolved: ReaderTarget = matching
      ? {
          ...matching,
          ...target,
          ...(matching.title && isPicturePath(matching.path) && !from?.closest('[data-board-artifacts]') ? { title: matching.title } : {}),
          ...(matching.card ? { card: matching.card } : {}),
          stepKey: matching.stepKey,
          ...(matching.text ? { text: matching.text } : {}),
          ...(matching.byline ? { byline: matching.byline } : {}),
        }
      : fallback
        ? {
            ...target,
            stepKey: undefined,
            ...(!target.title || target.title === fileTitle(target.path) || target.title === fallback.title ? { title: fallback.title } : {}),
            ...(target.text ? {} : { text: fallback.text }),
          }
        : target;
    const stepSequenceKey = target.stepKey && matching?.stepKey && isPicturePath(resolved.path) ? matching.stepKey : undefined;
    setReader({ target: resolved, request: requests.current, trail: startTrail(resolved), ...(stepSequenceKey ? { stepSequenceKey } : {}) });
  }, [areas, stepped, workspaceId, activeAreaTitleRef]);

  const openInReader = useCallback((target: ReaderTarget, from: HTMLElement | null) => show(target, from), [show]);
  const closeReader = useCallback(() => {
    invalidateReferenceIntent();
    setReader(null);
    setThreadSelectedId(null);
  }, [setThreadSelectedId]);

  // Following something from inside the reader is a step deeper: the place left stays on the trail, and Back, Alt+Left and Escape return to it.
  // (The card the trail started from keeps the keyboard and the light; the opener is not touched.)
  const openFileReference = useOpenFileReference(workspaceId, workspacePath ?? '', [], () => activeAreaTitleRef.current);
  const areasRef = useRef(areas);
  useLayoutEffect(() => {
    areasRef.current = areas;
  }, [areas]);
  const openLinked = useCallback((path: string, line?: number, root = workspacePath, openerEl?: HTMLElement | null) => {
    const trigger = openerEl ?? pressedLinkRef.current;
    const triggerDesc = describeOpener(trigger);
    const fromMarkdownPic = Boolean(trigger?.hasAttribute('data-markdown-image'));
    void openFileReference({ path, line, cwd: root, onReader: (resolved, intent) => {
      requests.current += 1;
      const request = requests.current;
      setReader((current) => {
        if (!current || !referenceIntentIsCurrent(intent)) return current;
        const activeId = steppedRef.current?.areaId;
        const currentArea = activeId
          ? areasRef.current.find((a) => a.id === activeId)
          : areasRef.current.find((a) => collectAreaReaderTargets(a).some((t) => isSameReaderTarget(t, current.trail.origin)));
        const orderedAreas = currentArea
          ? [currentArea, ...areasRef.current.filter((a) => a !== currentArea)]
          : areasRef.current;
        const allTargets = orderedAreas.flatMap((a) => collectAreaReaderTargets(a));
        const repo = resolved.origin.kind === 'repository' ? { name: resolved.origin.repoName, path: resolved.origin.repoPath } : undefined;
        const preferredStepKey = current.stepSequenceKey ?? current.trail.origin.stepKey;
        const candidates = !repo ? allTargets.filter((t) => !t.source && !t.repo && !t.commit && !isAnswerCardId(t.card) && t.path === resolved.file) : [];
        const matched = (preferredStepKey ? candidates.find((t) => t.stepKey === preferredStepKey) : undefined) ?? candidates[0];
        const target = matched
          ?? (fromMarkdownPic && isPicturePath(resolved.file)
            ? {
                path: resolved.file,
                ...pictureFallback(resolved.file, repo),
                ...(repo ? { repo } : {}),
              }
            : {
                path: resolved.file,
                title: fileTitle(resolved.file),
                ...(repo ? { repo } : {}),
              });
        const trail = pushTrail(current.trail, target);
        if (trail === current.trail) return { ...current, request, restoreOpener: null };
        const trailOpeners = [...(current.trailOpeners ?? []), triggerDesc].slice(-(trail.entries.length - 1));
        return {
          target,
          request,
          trail,
          ...(current.stepSequenceKey ? { stepSequenceKey: current.stepSequenceKey } : {}),
          trailOpeners,
          restoreOpener: null,
        };
      });
    } });
  }, [openFileReference, workspacePath, steppedRef]);
  const goBack = useCallback(() => {
    invalidateReferenceIntent();
    requests.current += 1;
    const request = requests.current;
    setReader((current) => {
      const target = current && backTarget(current.trail);
      if (!current || !target) return current;
      const trail = backTrail(current.trail);
      const trailOpeners = current.trailOpeners ?? [];
      const restoreOpener = trailOpeners.length > 0 ? (trailOpeners[trailOpeners.length - 1] ?? null) : null;
      return {
        target,
        request,
        trail,
        ...(current.stepSequenceKey ? { stepSequenceKey: current.stepSequenceKey } : {}),
        trailOpeners: trailOpeners.slice(0, -1),
        restoreOpener,
      };
    });
  }, []);
  const documentRequest = useDocumentRequest(workspaceId);
  useEffect(() => {
    if (!active || !documentRequest) return;
    const { name, title, repo, opener: from, intent } = documentRequest.request;
    if (intent === undefined || referenceIntentIsCurrent(intent)) {
      pressedLinkRef.current = null;
      show({ path: name, title: title ?? (isPicturePath(name) ? pictureName(name) : fileTitle(name)), repo }, from ?? null, intent !== undefined);
    }
    documentRequests.acknowledge(workspaceId, documentRequest.id);
  }, [active, documentRequest, show, workspaceId]);

  /** The card on the Board that is lit while the reader is open. */
  const activeReaderCardId = useMemo(() => {
    // The card lit is the one the trail started from, not the file followed from it
    const lit = reader?.trail.origin;
    if (!lit) return null;
    if (lit.card) return lit.card;
    if (activeArea) {
      if (lit.path && !lit.repo && !lit.source && !lit.commit) {
        const match = activeArea.cards.find((c) => 'path' in c && c.path === lit.path);
        if (match) return match.id;
      }
      const allTargets = collectAreaReaderTargets(activeArea);
      const found = allTargets.find((t) => isSameReaderTarget(t, lit));
      if (found?.card) return found.card;
      if (lit.path && !lit.repo && !lit.source && !lit.commit) {
        const byPath = allTargets.find((t) => !t.repo && !t.source && !t.commit && t.path === lit.path);
        if (byPath?.card) return byPath.card;
      }
    }
    return null;
  }, [reader, activeArea]);

  // Reader sequential element navigation within the active area (or the area owning the Level 0 open target)
  const readerArea = useMemo(() => {
    if (activeArea) return activeArea;
    if (!reader) return null;
    return areas.find((a) => collectAreaReaderTargets(a).some((t) =>
      isSameReaderTarget(t, reader.target)
      || (!reader.target.card && !t.source && !reader.target.source && !t.repo && !reader.target.repo && !t.commit && !reader.target.commit && t.path === reader.target.path),
    )) ?? null;
  }, [activeArea, reader, areas]);

  const readerSequenceKey = reader?.stepSequenceKey;
  const areaReaderTargets = useMemo(() => {
    if (!readerArea) return [];
    return readerSequenceKey
      ? collectAreaReaderTargets(readerArea, readerSequenceKey)
      : collectAreaReaderTargets(readerArea);
  }, [readerArea, readerSequenceKey]);

  const currentReaderIndex = useMemo(() => {
    if (!reader) return -1;
    return findReaderTargetIndex(areaReaderTargets, reader.trail.origin);
  }, [areaReaderTargets, reader]);

  const hasPreviousTarget = currentReaderIndex > 0;
  const hasNextTarget = currentReaderIndex >= 0 && currentReaderIndex < areaReaderTargets.length - 1;
  const previousTarget = hasPreviousTarget ? areaReaderTargets[currentReaderIndex - 1] : null;
  const nextTarget = hasNextTarget ? areaReaderTargets[currentReaderIndex + 1] : null;

  const readerBackTarget = reader ? backTarget(reader.trail) : null;
  const readerBack = readerBackTarget ? backLabel(readerBackTarget) : null;

  const readerIndexInfo = currentReaderIndex >= 0 && areaReaderTargets.length > 0
    ? { current: currentReaderIndex + 1, total: areaReaderTargets.length }
    : undefined;

  const navigateToReaderTarget = useCallback(
    (target: ReaderTarget) => {
      invalidateReferenceIntent();
      requests.current += 1;
      const targetArea = readerArea ?? activeArea;
      const resolvedCard = target.card ?? (targetArea ? collectAreaReaderTargets(targetArea).find((t) => isSameReaderTarget(t, target))?.card : undefined);
      const resolvedTarget = resolvedCard ? { ...target, card: resolvedCard } : target;
      const nextRequest = requests.current;
      setReader((current) => ({
        target: resolvedTarget,
        request: nextRequest,
        trail: startTrail(resolvedTarget),
        ...(current?.stepSequenceKey ? { stepSequenceKey: current.stepSequenceKey } : {}),
      }));
    },
    [readerArea, activeArea],
  );

  return {
    reader, setReader, layout, setLayout,
    show, openInReader, closeReader, openLinked, goBack,
    /** The control the reader was opened from, and where it was, for when the reader closes. */
    openerRef, openerWasRef,
    /** The link that was pressed last on the Board. */
    pressedLinkRef,
    activeReaderCardId, readerBack, readerIndexInfo, previousTarget, nextTarget, navigateToReaderTarget,
  };
}
