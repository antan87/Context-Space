/**
 * Builds the Areas of the Board from the plan, the documents, the news, the notes, the files and the questions.
 */

import type { DocumentCatalogItem } from '../../documents/documentsCatalog.js';
import type { RepositoryDocumentRow } from '../../documents/repositoryDocuments.js';
import type { WorkDocument } from '../../../types.js';
import { focusOf, headingKeysOf } from '../../plan/focus.js';
import { stepsDone, type PlanFileDecision, type PlanFileStep, type PlanFileView, type PlanProof } from '../../plan/planFile.js';
import type { NewsCommit, WhatsNewView } from '../../plan/whatsNew.js';
import type { BoardCard, BoardView, WorkspaceFileEntry } from '../boardData.js';
import { buildQualifyingWorkspaceFileMap, buildWorkspaceFilesArea, extractStepFilePaths, normalizeWorkspaceFilePath, stepWorkspaceFileNodeId, type GroupedWorkspaceFile } from '../workspaceFilesArea.js';
import { buildQuestionAreas, placeQuestionAreas, type QuestionAnswerDto } from '../questionsArea.js';
import { resolveCommitContext } from '../commitContext.js';
import { bylineText } from '../boardActions.js';
import type { AreaCountItem } from '../boardCountNav.js';
import { BOARD_LIMITS, BOARD_SIZE, cardOrder, fileTypeOf, imageAlt, isFolderFallback, isFresh, newestFirst, nodeResolver, pictureName, shortStepTitle, uniqueId, type LaneCard } from '../boardLayout.js';
import type { AreaData, AreaOpenStep, AreaPicture, BoardArea, BoardAreaRepo } from './types.js';

export interface BuildBoardAreasSources {
  plan?: PlanFileView;
  documents?: WorkDocument[];
  news?: WhatsNewView;
  board?: BoardView;
  workspaceFiles?: readonly WorkspaceFileEntry[];
  artifactCatalog?: readonly DocumentCatalogItem[];
  workspaceNames?: readonly (string | undefined)[];
  recentRepositoryArtifacts?: readonly RepositoryDocumentRow[];
  /** The answers (`explain/*.md`): each is an Area of its own, after the plan's Areas and before the Workspace files. */
  questions?: readonly QuestionAnswerDto[];
  /** Optional normalized workspace-relative paths to omit from the Workspace files Area (e.g. WF2 step files). */
  excludeWorkspaceFilePaths?: Iterable<string>;
  showArchived?: boolean;
  /** When the Areas are built, for what changed within the last minute (`isFresh`). Default: the time of the call. */
  now?: number;
  /** The time the focus is worked out at (a set step runs out after a day). Default: `now`. The Board holds it still between focus changes. */
  focusNow?: number;
}

/**
 * Resolves sets of fresh document names and commit SHAs from workspace news,
 * so changed cards glow until seen.
 */
export function extractFreshSets(news?: WhatsNewView) {
  const freshShas = new Set<string>();
  const freshDocNames = new Set<string>();

  if (news && !news.empty) {
    for (const repo of news.unseenCommits ?? news.commits ?? []) {
      for (const commit of repo.commits ?? []) {
        if (commit.sha) {
          freshShas.add(commit.sha);
          freshShas.add(commit.sha.slice(0, 7));
        }
      }
    }
    for (const doc of news.documents?.items ?? []) {
      if (doc.name) {
        freshDocNames.add(doc.name);
        freshDocNames.add(doc.name.toLowerCase());
      }
    }
  }

  const isDocFresh = (doc: WorkDocument) => {
    if (doc.filename && (freshDocNames.has(doc.filename) || freshDocNames.has(doc.filename.toLowerCase()))) return true;
    if (doc.title && (freshDocNames.has(doc.title) || freshDocNames.has(doc.title.toLowerCase()))) return true;
    return false;
  };

  const isCommitFresh = (sha?: string) => {
    if (!sha) return false;
    return freshShas.has(sha) || freshShas.has(sha.slice(0, 7));
  };

  return { freshShas, freshDocNames, isDocFresh, isCommitFresh };
}

/**
 * Builds the logical areas from workspace sources and partitions items (steps, documents, commits, cards)
 * to their owning area.
 */
export function buildBoardAreas({
  plan,
  documents,
  news,
  board,
  workspaceFiles,
  artifactCatalog,
  workspaceNames,
  recentRepositoryArtifacts,
  questions,
  excludeWorkspaceFilePaths,
  showArchived = false,
  now = Date.now(),
  focusNow = now,
}: BuildBoardAreasSources): BoardArea[] {
  const taken = new Set<string>();
  const waitingKeys = new Set(plan?.waiting ?? []);
  const { isDocFresh, isCommitFresh } = extractFreshSets(news);

  type AreaDraft = {
    id: string;
    kind: 'checkpoint' | 'plan' | 'work';
    title: string;
    done: boolean;
    checkpointKey?: string;
    check?: string | null;
    proof?: PlanProof;
    detail?: string;
    outcome?: string;
    planItems?: { steps: PlanFileStep[]; decisions: PlanFileDecision[]; waitingKeys?: string[]; check?: string | null; proof?: PlanProof };
  };

  const drafts: AreaDraft[] = [];

  if (plan && ((plan.steps?.length ?? 0) > 0 || (plan.decisions ?? []).some((decision) => waitingKeys.has(decision.key)))) {
    const areaWaitingKeys = (plan.decisions ?? []).filter((d) => waitingKeys.has(d.key)).map((d) => d.key);
    const steps = plan.steps ?? [];
    const isPlanDone = steps.length > 0 ? steps.every((s) => s.done) && areaWaitingKeys.length === 0 : false;
    drafts.push({
      id: uniqueId('plan:own', taken),
      kind: 'plan',
      title: 'Plan',
      done: isPlanDone,
      planItems: { steps, decisions: plan.decisions ?? [], waitingKeys: areaWaitingKeys },
    });
  }

  for (const cp of plan?.checkpoints ?? []) {
    const areaWaitingKeys = (cp.decisions ?? []).filter((d) => waitingKeys.has(d.key)).map((d) => d.key);
    drafts.push({
      id: uniqueId(`checkpoint:${cp.key}`, taken),
      kind: 'checkpoint',
      title: cp.title,
      done: cp.done,
      checkpointKey: cp.key,
      check: cp.check,
      proof: cp.proof,
      ...(cp.detail ? { detail: cp.detail } : {}),
      ...(cp.outcome ? { outcome: cp.outcome } : {}),
      planItems: { steps: cp.steps ?? [], decisions: cp.decisions ?? [], waitingKeys: areaWaitingKeys, check: cp.check, proof: cp.proof },
    });
  }

  const qualifyingFilesMap = buildQualifyingWorkspaceFileMap(workspaceFiles);
  const rawStepFilesByDraft = new Map<string, Map<string, GroupedWorkspaceFile[]>>();
  const stepNamedPaths = new Set<string>();
  for (const draft of drafts) {
    const stepMap = new Map<string, GroupedWorkspaceFile[]>();
    for (const step of draft.planItems?.steps ?? []) {
      const extracted = extractStepFilePaths(step.text, qualifyingFilesMap);
      if (extracted.length > 0) {
        stepMap.set(step.key, extracted);
        for (const item of extracted) stepNamedPaths.add(item.path);
      }
    }
    if (stepMap.size > 0) rawStepFilesByDraft.set(draft.id, stepMap);
  }

  const combinedExcludePaths = new Set<string>(stepNamedPaths);
  if (excludeWorkspaceFilePaths) {
    for (const rawPath of excludeWorkspaceFilePaths) {
      const normalized = normalizeWorkspaceFilePath(rawPath);
      if (normalized) combinedExcludePaths.add(normalized);
    }
  }
  for (const doc of documents ?? []) {
    if (doc.filename) {
      const normalized = normalizeWorkspaceFilePath(doc.filename);
      if (normalized) combinedExcludePaths.add(normalized);
    }
  }

  const areaCards = (board?.cards ?? []).filter((card) => !card.about);
  const filesArea = buildWorkspaceFilesArea(workspaceFiles, {
    catalog: artifactCatalog,
    workspaceNames,
    repository: recentRepositoryArtifacts,
    existingCards: areaCards,
    excludePaths: combinedExcludePaths,
    now,
  });

  // The unseen news about an answer (the news' Answers group, by the answer's path) is the news of its Area: a card that says what moved, and a place among the Areas that moved
  // Once the news is marked seen ("Got it" sets `empty` and keeps the items until the next read) it is no news
  const answerNews = new Map((news && !news.empty ? news.answers?.items ?? [] : []).map((item) => [item.path, item]));
  const questionAreas = buildQuestionAreas(questions).map((area) => {
    const item = area.answer ? answerNews.get(area.answer.path) : undefined;
    if (!item) return area;
    const label = item.change === 'added' ? 'New answer' : item.change === 'changed' ? 'Answer updated' : 'Answer out of date';
    const at = Date.parse(item.at);
    return { ...area, data: { ...area.data, newsSummary: label, ...(Number.isFinite(at) ? { newestChangeTime: at } : {}) } };
  });

  if (drafts.length === 0) {
    const hasCards = areaCards.length > 0;
    const hasDocs = (documents?.length ?? 0) > 0;
    const hasNews = Boolean(news?.commits.some((r) => r.commits.length > 0 || Boolean(r.problem) || r.more > 0));
    if (!hasCards && !hasDocs && !hasNews) {
      return [...questionAreas, ...(filesArea ? [filesArea] : [])];
    }
    drafts.push({
      id: 'area:work',
      kind: 'work',
      title: 'Current work',
      done: false,
    });
  }

  const checkpoints = drafts.filter((a) => a.kind === 'checkpoint');
  // Where a card or document tied to nothing lives. It stays on the plan's own rule, so that it does not jump between Areas when the focus moves.
  const openCheckpoints = checkpoints.filter((a) => !a.done);
  const openDrafts = drafts.filter((a) => !a.done);
  const placementAreaId = openCheckpoints[0]?.id ?? openDrafts[0]?.id ?? checkpoints.at(-1)?.id ?? drafts[0]!.id;
  // Where the work is now: the Area of the focus step. The commits tied to nothing and the work not committed yet follow it.
  const focus = focusOf(plan, undefined, focusNow);
  const focusAreaId = (focus && (focus.checkpoint ? drafts.find((a) => a.checkpointKey === focus.checkpoint!.key && !a.done) : drafts.find((a) => a.kind === 'plan' && !a.done)))?.id ?? (openDrafts.length > 0 ? placementAreaId : (checkpoints.at(-1)?.id ?? drafts[0]!.id));
  const nowSet = focus?.source === 'set';

  const areaIds = new Set(drafts.map((a) => a.id));
  const links = board?.links ?? [];

  // Pre-assign item IDs & transitive link ownership
  const allCandidateIds = new Set<string>(areaIds);
  const cardList = cardOrder(areaCards);
  for (const card of cardList) {
    allCandidateIds.add(card.id);
  }

  const docTaken = new Set<string>();
  const docNodeMap = new Map<WorkDocument, string>();
  for (const doc of documents ?? []) {
    const docNodeId = uniqueId(`document:${doc.id}`, docTaken);
    docNodeMap.set(doc, docNodeId);
    allCandidateIds.add(docNodeId);
    allCandidateIds.add(`document:${doc.id}`);
  }

  const commitTaken = new Set<string>();
  const commitNodeMap = new Map<NewsCommit, string>();
  for (const repo of news?.commits ?? []) {
    const visible = newestFirst(repo.commits).slice(0, BOARD_LIMITS.commits);
    for (const commit of visible) {
      const commitNodeId = uniqueId(`commit:${repo.repo}:${commit.sha}`, commitTaken);
      commitNodeMap.set(commit, commitNodeId);
      allCandidateIds.add(commitNodeId);
      allCandidateIds.add(`commit:${repo.repo}:${commit.sha}`);
    }
  }

  const resolve = nodeResolver(allCandidateIds);
  const ownerOf = new Map<string, string>();

  // Seed ownerOf
  for (const areaId of areaIds) {
    ownerOf.set(areaId, areaId);
  }

  // The Area that holds each plan item, by the item's key (its id on the database).
  const itemToDraftId = new Map<string, string>();
  for (const draft of drafts) {
    if (draft.checkpointKey) itemToDraftId.set(draft.checkpointKey, draft.id);
    for (const step of draft.planItems?.steps ?? []) itemToDraftId.set(step.key, draft.id);
    for (const dec of draft.planItems?.decisions ?? []) itemToDraftId.set(dec.key, draft.id);
  }

  // On the database, a card linked to a plan item sits in that item's Area, whatever its `area` says. Without a known step, its `area` decides.
  // On files a card's step is only a hint (the MCP tool stores one on a card it places by Board link), so there it never decides.
  for (const card of cardList) {
    const stepArea = plan?.store === 'database' && card.step ? itemToDraftId.get(card.step) : undefined;
    if (stepArea) ownerOf.set(card.id, stepArea);
    else if (card.area && areaIds.has(card.area)) ownerOf.set(card.id, card.area);
  }

  for (const doc of documents ?? []) {
    const docNodeId = docNodeMap.get(doc)!;
    if (doc.scope?.milestoneId) {
      const milestone = doc.scope.milestoneId;
      let matchedAreaId: string | undefined;
      if (areaIds.has(milestone)) {
        matchedAreaId = milestone;
      } else if (areaIds.has(`checkpoint:${milestone}`)) {
        matchedAreaId = `checkpoint:${milestone}`;
      } else {
        const matched = drafts.find((d) => d.checkpointKey === milestone);
        if (matched) matchedAreaId = matched.id;
      }
      if (matchedAreaId) {
        ownerOf.set(docNodeId, matchedAreaId);
        ownerOf.set(`document:${doc.id}`, matchedAreaId);
      }
    }
  }

  // Map commit SHAs mentioned in steps, checks, proofs, or notes to their owning draft
  const shaToDraftId = new Map<string, string>();
  for (const draft of drafts) {
    const texts: string[] = [draft.title];
    if (draft.checkpointKey) texts.push(draft.checkpointKey);
    for (const step of draft.planItems?.steps ?? []) {
      texts.push(step.text);
    }
    for (const text of texts) {
      const matches = text.match(/\b[0-9a-f]{7,40}\b/gi);
      if (matches) {
        for (const m of matches) {
          shaToDraftId.set(m.toLowerCase().slice(0, 7), draft.id);
        }
      }
    }
  }

  // A commit that names a plan item (`Plan-Step: <id>`) belongs to the Area that holds it. Ids exist only on the database.
  if (plan?.store === 'database') {
    for (const repo of news?.commits ?? []) {
      for (const commit of repo.commits ?? []) {
        const draftId = (commit.steps ?? []).map((id) => itemToDraftId.get(id)).find((id) => id !== undefined);
        if (!draftId) continue;
        ownerOf.set(`commit:${repo.repo}:${commit.sha}`, draftId);
        const commitNodeId = commitNodeMap.get(commit);
        if (commitNodeId) ownerOf.set(commitNodeId, draftId);
      }
    }
  }

  for (const repo of news?.commits ?? []) {
    for (const commit of repo.commits ?? []) {
      if (ownerOf.has(`commit:${repo.repo}:${commit.sha}`)) continue;
      const shortSha = commit.sha.toLowerCase().slice(0, 7);
      const matchedDraftId = shaToDraftId.get(shortSha);
      if (matchedDraftId) {
        ownerOf.set(`commit:${repo.repo}:${commit.sha}`, matchedDraftId);
        const commitNodeId = commitNodeMap.get(commit);
        if (commitNodeId) ownerOf.set(commitNodeId, matchedDraftId);
      }
    }
  }

  for (const repo of news?.commits ?? []) {
    for (const commit of repo.commits ?? []) {
      if (ownerOf.has(`commit:${repo.repo}:${commit.sha}`)) continue;
      const subject = commit.subject.toLowerCase();
      for (const draft of drafts) {
        if (draft.id === focusAreaId) continue;
        const key = draft.checkpointKey?.toLowerCase();
        if (key && (subject.includes(`(${key})`) || subject.includes(`: ${key}`) || subject.includes(` ${key} `))) {
          ownerOf.set(`commit:${repo.repo}:${commit.sha}`, draft.id);
          const commitNodeId = commitNodeMap.get(commit);
          if (commitNodeId) ownerOf.set(commitNodeId, draft.id);
          break;
        }
      }
    }
  }

  // Fixed-point transitive ownership propagation
  let changed = true;
  while (changed) {
    changed = false;
    for (const link of links) {
      const from = resolve(link.from);
      const to = resolve(link.to);
      if (!from || !to) continue;
      const fromOwner = ownerOf.get(from);
      const toOwner = ownerOf.get(to);
      if (fromOwner && !toOwner) {
        ownerOf.set(to, fromOwner);
        changed = true;
      } else if (toOwner && !fromOwner) {
        ownerOf.set(from, toOwner);
        changed = true;
      }
    }
  }

  type AreaPartition = {
    draft: AreaDraft;
    cards: BoardCard[];
    documents: WorkDocument[];
    docNodeIds: string[];
    repos: Map<string, { repo: { repo: string; commits: NewsCommit[]; more: number; moreAtLeast?: boolean; problem?: string }; commits: NewsCommit[]; commitNodeIds: string[] }>;
    archivedCount: number;
    warning?: string;
    fresh: boolean;
    freshKey?: string;
    freshStepKey?: string;
    freshDecisionKey?: string;
    freshCheckpointKey?: string;
    newestChangeTime?: number;
  };

  const partitions = new Map<string, AreaPartition>();
  for (const draft of drafts) {
    partitions.set(draft.id, {
      draft,
      cards: [],
      documents: [],
      docNodeIds: [],
      repos: new Map(),
      archivedCount: 0,
      fresh: false,
    });
  }

  // 1. Cards routing
  for (const card of cardList) {
    const targetId = ownerOf.get(card.id) ?? placementAreaId;
    const partition = partitions.get(targetId) ?? partitions.get(placementAreaId)!;
    if (card.archived) {
      partition.archivedCount += 1;
    }
    if (showArchived || !card.archived) {
      partition.cards.push(card);
      if (!card.archived && isFresh(card, now)) {
        partition.fresh = true;
        partition.freshKey = card.updatedAt;
        const cardTime = card.updatedAt ? Date.parse(card.updatedAt) : 0;
        if (cardTime) partition.newestChangeTime = Math.max(partition.newestChangeTime ?? 0, cardTime);
      }
    }
  }

  // 2. Documents routing
  for (const doc of documents ?? []) {
    const docNodeId = docNodeMap.get(doc)!;
    const targetId = ownerOf.get(docNodeId) ?? ownerOf.get(`document:${doc.id}`) ?? placementAreaId;
    const partition = partitions.get(targetId) ?? partitions.get(placementAreaId)!;
    partition.documents.push(doc);
    partition.docNodeIds.push(docNodeId);
    if (isDocFresh(doc)) {
      partition.fresh = true;
      partition.freshKey = doc.updatedAt ?? doc.id;
      const docTime = doc.updatedAt ? Date.parse(doc.updatedAt) : 0;
      if (docTime) partition.newestChangeTime = Math.max(partition.newestChangeTime ?? 0, docTime);
    }
  }

  // 3. Commits routing
  for (const repo of news?.commits ?? []) {
    const visibleCommits = newestFirst(repo.commits).slice(0, BOARD_LIMITS.commits);
    const overflow = repo.more + (repo.commits.length - visibleCommits.length);
    const commitsByArea = new Map<string, { commits: NewsCommit[]; nodeIds: string[] }>();

    for (const commit of visibleCommits) {
      const commitNodeId = commitNodeMap.get(commit)!;
      const targetId = ownerOf.get(commitNodeId) ?? ownerOf.get(`commit:${repo.repo}:${commit.sha}`) ?? focusAreaId;
      if (!commitsByArea.has(targetId)) {
        commitsByArea.set(targetId, { commits: [], nodeIds: [] });
      }
      const group = commitsByArea.get(targetId)!;
      group.commits.push(commit);
      group.nodeIds.push(commitNodeId);
      if (isCommitFresh(commit.sha)) {
        const partition = partitions.get(targetId) ?? partitions.get(focusAreaId)!;
        partition.fresh = true;
        partition.freshKey = commit.sha;
        const commitTime = commit.at ? Date.parse(commit.at) : 0;
        if (commitTime) partition.newestChangeTime = Math.max(partition.newestChangeTime ?? 0, commitTime);
      }
    }

    for (const [targetId, { commits: areaCommits, nodeIds }] of commitsByArea.entries()) {
      const partition = partitions.get(targetId) ?? partitions.get(focusAreaId)!;
      const repoMore = targetId === focusAreaId ? overflow : 0;
      const repoMoreAtLeast = targetId === focusAreaId && overflow > 0 ? repo.moreAtLeast : undefined;
      partition.repos.set(repo.repo, {
        repo: { ...repo, more: repoMore, moreAtLeast: repoMoreAtLeast },
        commits: areaCommits,
        commitNodeIds: nodeIds,
      });
      if (repo.problem) {
        partition.warning = 'Could not read everything';
      }
    }

    if (!partitions.get(focusAreaId)!.repos.has(repo.repo)) {
      if ((commitsByArea.size === 0 && Boolean(repo.problem)) || overflow > 0) {
        const currentPartition = partitions.get(focusAreaId)!;
        currentPartition.repos.set(repo.repo, {
          repo: {
            ...repo,
            more: overflow,
            moreAtLeast: overflow > 0 ? repo.moreAtLeast : undefined,
          },
          commits: [],
          commitNodeIds: [],
        });
        if (repo.problem) {
          currentPartition.warning = 'Could not read everything';
        }
      }
    }
  }

  // 4. Plan changes routing
  const planKeyType = new Map<string, { draftId: string; kind: 'step' | 'decision' | 'checkpoint' }>();
  for (const draft of drafts) {
    if (draft.checkpointKey) planKeyType.set(draft.checkpointKey, { draftId: draft.id, kind: 'checkpoint' });
    for (const step of draft.planItems?.steps ?? []) {
      planKeyType.set(step.key, { draftId: draft.id, kind: 'step' });
    }
    for (const dec of draft.planItems?.decisions ?? []) {
      planKeyType.set(dec.key, { draftId: draft.id, kind: 'decision' });
    }
  }

  const freshPlanChangesByArea = new Map<string, number>();
  if (news && !news.empty) {
    for (const change of news.plan?.items ?? []) {
      const match = planKeyType.get(change.key);
      if (match) {
        const { draftId, kind } = match;
        freshPlanChangesByArea.set(draftId, (freshPlanChangesByArea.get(draftId) ?? 0) + 1);
        const partition = partitions.get(draftId);
        if (partition) {
          partition.fresh = true;
          partition.freshKey = change.at ?? change.key;
          const changeTime = change.at ? Date.parse(change.at) : 0;
          const isNewer = !partition.newestChangeTime || changeTime >= partition.newestChangeTime;
          if (changeTime) partition.newestChangeTime = Math.max(partition.newestChangeTime ?? 0, changeTime);
          if (isNewer) {
            if (kind === 'decision') {
              partition.freshDecisionKey = change.key;
              partition.freshStepKey = undefined;
              partition.freshCheckpointKey = undefined;
            } else if (kind === 'step') {
              partition.freshStepKey = change.key;
              partition.freshDecisionKey = undefined;
              partition.freshCheckpointKey = undefined;
            } else if (kind === 'checkpoint') {
              partition.freshCheckpointKey = change.key;
              partition.freshStepKey = undefined;
              partition.freshDecisionKey = undefined;
            }
          }
        }
      }
    }
  }

  // Assemble final BoardAreas
  const result: BoardArea[] = [];

  for (const draft of drafts) {
    const laneTaken = new Set<string>();
    const p = partitions.get(draft.id)!;
    const isCurrent = draft.id === focusAreaId;

    let stepsDoneCount = 0;
    let stepsTotalCount = 0;
    let waitingCount = 0;

    if (draft.kind !== 'work') {
      const { done, total } = stepsDone(draft.planItems ?? { steps: [], decisions: [] });
      stepsDoneCount = done;
      stepsTotalCount = total;
      waitingCount = draft.planItems?.decisions.filter((d) => waitingKeys.has(d.key)).length ?? 0;
    }

    const noteCount = p.cards.filter((c) => c.kind === 'note').length;
    const fileCards = p.cards.filter((c) => c.kind === 'file');
    const pictureCards = fileCards.filter((c) => fileTypeOf(c.path) === 'image');

    const realFilePathsByStep = new Map<string, Set<string>>();
    const realFilePaths = new Set<string>();
    for (const c of fileCards) {
      if (!c.path) continue;
      const normalized = normalizeWorkspaceFilePath(c.path);
      if (!normalized) continue;
      realFilePaths.add(normalized);
      if (c.step && !c.archived) {
        let onStep = realFilePathsByStep.get(c.step);
        if (!onStep) {
          onStep = new Set<string>();
          realFilePathsByStep.set(c.step, onStep);
        }
        onStep.add(normalized);
      }
    }

    const rawDraftStepFiles = rawStepFilesByDraft.get(draft.id);
    const stepFiles: Record<string, GroupedWorkspaceFile[]> = {};
    const stepFileMemberIds: string[] = [];
    const areaStepUniqueByPath = new Map<string, { file: GroupedWorkspaceFile; stepKey: string }>();
    if (rawDraftStepFiles) {
      for (const [stepKey, items] of rawDraftStepFiles.entries()) {
        const realOnStep = realFilePathsByStep.get(stepKey);
        const filtered = realOnStep ? items.filter((f) => !realOnStep.has(f.path)) : items;
        if (filtered.length > 0) {
          stepFiles[stepKey] = filtered;
          for (const item of filtered) {
            stepFileMemberIds.push(stepWorkspaceFileNodeId(stepKey, item.path));
            if (!areaStepUniqueByPath.has(item.path)) {
              areaStepUniqueByPath.set(item.path, { file: item, stepKey });
            }
          }
        }
      }
    }

    const uniqueExtraStepEntries = [...areaStepUniqueByPath.values()].filter((entry) => !realFilePaths.has(entry.file.path));
    const uniqueExtraStepPictures = uniqueExtraStepEntries.filter((entry) => entry.file.group === 'pictures');

    const fileCount = fileCards.length + uniqueExtraStepEntries.length;
    const pictureCount = pictureCards.length + uniqueExtraStepPictures.length;
    const stepTitleByKey = new Map((draft.kind === 'work' ? [] : (draft.planItems?.steps ?? [])).map((s) => [s.key, shortStepTitle(s.text)]));
    const extraPictureThumbs: AreaPicture[] = [...uniqueExtraStepPictures]
      .sort((a, b) => (b.file.modifiedAt || '').localeCompare(a.file.modifiedAt || ''))
      .slice(0, Math.max(0, 3 - pictureCards.length))
      .map(({ file, stepKey }) => {
        const ownTitle = pictureName(file.path);
        const stepTitle = stepTitleByKey.get(stepKey) ?? '';
        return {
          path: file.path,
          alt: stepTitle ? `${ownTitle} · ${stepTitle}` : ownTitle,
          title: ownTitle,
          card: stepWorkspaceFileNodeId(stepKey, file.path),
          stepKey,
          text: stepTitle ? `In step: ${stepTitle}` : draft.title,
        };
      });
    const pictures: AreaPicture[] = [
      ...pictureCards.slice(0, 3).map((c) => {
        const rawDesc = (c as { description?: string }).description ?? '';
        const stepKey = c.step && stepTitleByKey.has(c.step) ? c.step : undefined;
        const stepTitle = stepKey ? (stepTitleByKey.get(stepKey) ?? '') : '';
        const baseAlt = imageAlt({ title: c.title, description: rawDesc, path: c.path ?? '' });
        const rawFileName = (c.path ?? '').split(/[\\/]/).pop() ?? '';
        const ownTitle = rawFileName && c.title.trim().toLowerCase() === rawFileName.toLowerCase()
          ? pictureName(c.path ?? '')
          : c.title;
        const altBase = rawFileName && baseAlt.toLowerCase() === rawFileName.toLowerCase() ? pictureName(c.path ?? '') : baseAlt;
        const hasRealDesc = rawDesc.trim() !== '' && baseAlt !== c.title;
        const alt = !hasRealDesc && stepTitle ? `${altBase} · ${stepTitle}` : altBase;
        const trimmedDesc = rawDesc.trim();
        const realDesc = trimmedDesc && !isFolderFallback(trimmedDesc, c.path ?? '') ? trimmedDesc : '';
        const text = realDesc || (stepTitle ? `In step: ${stepTitle}` : draft.title);
        return {
          path: c.path,
          alt,
          title: ownTitle,
          card: c.id,
          ...(stepKey ? { stepKey } : {}),
          ...(text ? { text } : {}),
          byline: bylineText(c),
        };
      }),
      ...extraPictureThumbs,
    ];

    const documentCount = p.documents.length;
    let commitCount = 0;
    const repoEntries: BoardAreaRepo[] = [];
    const commitMemberIds: string[] = [];

    for (const [repoName, r] of p.repos.entries()) {
      commitCount += r.commits.length;
      commitMemberIds.push(...r.commitNodeIds);
      const laneId = uniqueId(`lane:commits:${repoName}`, laneTaken);
      const cards: LaneCard[] = r.commits.map((commit, index) => {
        const commitCtx = resolveCommitContext({
          repo: repoName,
          sha: commit.sha,
          plan,
          board,
          trailerSteps: commit.steps,
        });
        const pictures = commitCtx.pictures.slice(0, 3).map((pic) => ({
          path: pic.path,
          title: pic.title,
        }));
        return {
          id: r.commitNodeIds[index] ?? uniqueId(`commit:${repoName}:${commit.sha}`, commitTaken),
          type: 'commit',
          height: BOARD_SIZE.commit,
          data: {
            sha: commit.sha.slice(0, 7),
            subject: commit.subject,
            author: commit.author,
            at: commit.at,
            fresh: isCommitFresh(commit.sha),
            pictures: pictures.length > 0 ? pictures : undefined,
          },
        };
      });
      repoEntries.push({ repo: r.repo, commits: r.commits, laneId, cards });
    }

    const firstWaiting = draft.planItems?.decisions.find((d) => waitingKeys.has(d.key));
    const waitingQuestion = firstWaiting?.question;
    const newestCommit = newestFirst(repoEntries.flatMap((r) => r.commits))[0];
    const firstNote = p.cards.find((c) => c.kind === 'note');
    const preview = firstWaiting?.question ?? newestCommit?.subject ?? firstNote?.title;

    // Steps for Tier 1 and Tier 4 (skipping headings)
    const areaStepsList = draft.planItems?.steps ?? [];
    const headings = headingKeysOf(areaStepsList);
    const workableSteps = areaStepsList.filter((s) => !s.done && !headings.has(s.key));
    const nextOpenStep = workableSteps[0]?.text;

    const openSteps: AreaOpenStep[] = (isCurrent && focus?.step && !focus.step.done && !headings.has(focus.step.key))
      ? [focus.step, ...workableSteps.filter((s) => s.key !== focus.step!.key)]
          .slice(0, 3)
          .map((s) => ({ key: s.key, text: s.text, done: s.done }))
      : workableSteps.slice(0, 3).map((s) => ({ key: s.key, text: s.text, done: s.done }));

    // News summary for Tier 3 ("2 commits, 1 picture")
    let freshCommits = 0;
    for (const r of repoEntries) {
      freshCommits += r.commits.filter((c) => isCommitFresh(c.sha)).length;
    }
    const freshDocs = p.documents.filter((doc) => isDocFresh(doc));
    const freshDocPictures = freshDocs.filter((d) => fileTypeOf(d.filename ?? d.title) === 'image').length;
    const freshOtherDocs = freshDocs.length - freshDocPictures;
    const freshCards = p.cards.filter((c) => !c.archived && isFresh(c, now));
    const freshPictureCards = freshCards.filter((c) => c.kind === 'file' && fileTypeOf(c.path) === 'image').length;
    const freshNotes = freshCards.filter((c) => c.kind === 'note').length;
    const freshPictures = freshDocPictures + freshPictureCards;

    const freshPlanChanges = freshPlanChangesByArea.get(draft.id) ?? 0;
    const newsItems: AreaCountItem[] = [];
    if (freshCommits > 0) {
      const label = `${freshCommits} ${freshCommits === 1 ? 'commit' : 'commits'}`;
      newsItems.push({ kind: 'commits', count: freshCommits, label, actionLabel: `Show the ${label}` });
    }
    if (freshPictures > 0) {
      const label = `${freshPictures} ${freshPictures === 1 ? 'picture' : 'pictures'}`;
      newsItems.push({ kind: 'pictures', count: freshPictures, label, actionLabel: `Show the ${label}` });
    }
    if (freshOtherDocs > 0) {
      const label = `${freshOtherDocs} ${freshOtherDocs === 1 ? 'document' : 'documents'}`;
      newsItems.push({ kind: 'documents', count: freshOtherDocs, label, actionLabel: `Show the ${label}` });
    }
    if (freshNotes > 0) {
      const label = `${freshNotes} ${freshNotes === 1 ? 'note' : 'notes'}`;
      newsItems.push({ kind: 'notes', count: freshNotes, label, actionLabel: `Show the ${label}` });
    }
    if (freshPlanChanges > 0) {
      const label = `${freshPlanChanges} ${freshPlanChanges === 1 ? 'plan change' : 'plan changes'}`;
      newsItems.push({ kind: 'updates', count: freshPlanChanges, label, actionLabel: `Show the ${label}` });
    }
    if (newsItems.length === 0 && p.fresh) {
      newsItems.push({ kind: 'updates', count: 1, label: '1 change', actionLabel: 'Show the 1 change' });
    }
    const newsSummary = newsItems.length > 0 ? newsItems.map((item) => item.label).join(', ') : undefined;

    const allMemberNodeIds = [
      draft.id,
      ...p.cards.map((c) => c.id),
      ...stepFileMemberIds,
      ...p.docNodeIds,
      ...commitMemberIds,
    ];

    const data: AreaData = {
      kind: draft.kind,
      title: draft.title,
      done: draft.done,
      current: isCurrent,
      nowSet: isCurrent && nowSet,
      ...(isCurrent && focus ? { focusSource: focus.source } : {}),
      ...(isCurrent && focus?.step ? { focusStep: focus.step.key } : {}),
      ...(openSteps.length > 0 ? { openSteps } : {}),
      ...(nextOpenStep ? { nextOpenStep } : {}),
      ...(waitingQuestion ? { waitingQuestion } : {}),
      ...(newsSummary ? { newsSummary } : {}),
      ...(newsItems.length > 0 ? { newsItems } : {}),
      ...(p.newestChangeTime ? { newestChangeTime: p.newestChangeTime } : {}),
      stepsDone: stepsDoneCount,
      stepsTotal: stepsTotalCount,
      waitingCount,
      noteCount,
      fileCount,
      pictureCount,
      documentCount,
      commitCount,
      archivedCount: p.archivedCount,
      pictures,
      preview,
      warning: p.warning,
      fresh: p.fresh,
      ...(p.freshKey ? { freshKey: p.freshKey } : {}),
      ...(p.freshStepKey ? { freshStepKey: p.freshStepKey } : {}),
      ...(p.freshDecisionKey ? { freshDecisionKey: p.freshDecisionKey } : {}),
      ...(p.freshCheckpointKey ? { freshCheckpointKey: p.freshCheckpointKey } : {}),
      ...(freshPlanChanges > 0 ? { updateCount: freshPlanChanges } : {}),
    };

    result.push({
      id: draft.id,
      kind: draft.kind,
      checkpointKey: draft.checkpointKey,
      check: draft.check,
      proof: draft.proof,
      ...(draft.detail ? { detail: draft.detail } : {}),
      ...(draft.outcome ? { outcome: draft.outcome } : {}),
      data,
      planItems: draft.planItems,
      documents: p.documents,
      repos: repoEntries,
      cards: p.cards,
      archivedCount: p.archivedCount,
      allMemberNodeIds,
      ...(Object.keys(stepFiles).length > 0 ? { stepFiles } : {}),
    });
  }

  // An answer about an Area stands right after it; the others follow the plan's Areas, newest first
  const placement = placeQuestionAreas(result, questionAreas);
  result.splice(0, result.length, ...placement.areas, ...placement.rest);
  if (filesArea) {
    result.push(filesArea);
  }

  return result;
}
