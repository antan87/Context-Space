/**
 * Which Areas stand out on the overview, which come after them and which are folded away.
 */

import type { AreaFoldData, BoardArea } from '../areas/types.js';
import { isStepless } from '../areas/words.js';

export interface OverviewTiers {
  tier1: BoardArea[];
  tier2: BoardArea[];
  tier3: BoardArea[];
  tier4: BoardArea[];
  tier5: BoardArea[];
}

/**
 * Pure function partitioning the Areas into the 5 tiers of Level 0:
 * 1. The focus Area, large (the one under way or first open checkpoint)
 * 2. Waits for you: Areas holding a question
 * 3. Moved since you looked: Areas with something new from news data
 * 4. Everything else still open, in plan order
 * 5. Done: finished Areas
 *
 * Rules: each Area appears once, in the first tier that fits it. Tier 4 preserves plan order.
 */
function partitionTiers(areas: BoardArea[]): OverviewTiers {
  if (areas.length === 0) {
    return { tier1: [], tier2: [], tier3: [], tier4: [], tier5: [] };
  }
  const allDone = areas.every((a) => a.data.done && (a.data.waitingCount ?? 0) === 0);
  if (allDone) {
    return { tier1: [], tier2: [], tier3: [], tier4: [], tier5: [...areas] };
  }
  const focusArea =
    areas.find((a) => !isStepless(a.data.kind) && a.data.current && !a.data.done) ??
    areas.find((a) => !isStepless(a.data.kind) && !a.data.done) ??
    areas.find((a) => !a.data.done);
  if (!focusArea) {
    const tier2 = areas.filter((a) => (a.data.waitingCount ?? 0) > 0);
    const tier5 = areas.filter((a) => (a.data.waitingCount ?? 0) === 0);
    return { tier1: [], tier2, tier3: [], tier4: [], tier5 };
  }
  const tier1 = [focusArea];
  let remaining = areas.filter((a) => a.id !== focusArea.id);

  const tier2 = remaining.filter((a) => a.data.waitingCount > 0);
  remaining = remaining.filter((a) => a.data.waitingCount === 0);

  // Tier 3: Moved since you looked: Areas with something new from news data.
  // Capped to at most 3 Areas with the newest changes so the tier still means something.
  // Any areas beyond the cap stay in Tier 4 in plan order.
  const tier3Candidates = remaining.filter((a) => Boolean(a.data.newsSummary));
  const sortedTier3 = [...tier3Candidates].sort((a, b) => (b.data.newestChangeTime ?? 0) - (a.data.newestChangeTime ?? 0));
  const MAX_TIER3 = 3;
  const tier3 = sortedTier3.slice(0, MAX_TIER3);
  const tier3Set = new Set(tier3.map((a) => a.id));
  remaining = remaining.filter((a) => !tier3Set.has(a.id));

  const tier5 = remaining.filter((a) => a.data.done);
  const tier4 = remaining.filter((a) => !a.data.done);

  return { tier1, tier2, tier3, tier4, tier5 };
}

/** How many of these are Areas: an answer standing beside its Area is not counted, so a label never says "2 done" for one Area and its answer. */
export const areasIn = (list: readonly BoardArea[]) => list.filter((area) => !area.data.about).length;

export function doneFoldLabels(areas: readonly BoardArea[]): Pick<AreaFoldData, 'doneCheckpointCount' | 'planDone'> {
  const planDone = areas.some(area => area.data.kind === 'plan' && area.data.done);
  return planDone ? {
    doneCheckpointCount: areas.filter(area => area.data.kind === 'checkpoint' && area.data.done).length,
    planDone,
  } : {};
}

/**
 * The first `count` of a list of Areas, except that an answer never ends up on the other side of the cut from the Area it is about:
 * when the cut would fall between them, the Area goes too (with its answers), unless that would show nothing.
 */
export function keepAnswersWithTheirArea(list: readonly BoardArea[], count: number): BoardArea[] {
  let n = Math.max(0, Math.min(count, list.length));
  const wanted = n;
  while (n > 0 && n < list.length) {
    const about = list[n]!.data.about?.id;
    if (!about || !list.slice(0, n).some((area) => area.id === about)) break;
    n -= 1;
  }
  return list.slice(0, n > 0 ? n : wanted);
}

/** Counts the work in a fold; finished cards with news can also overflow. */
export function foldedWork(tiers: OverviewTiers, shownNews: number, shownOpen: number) {
  const hiddenNews = tiers.tier3.slice(shownNews);
  const finished = [...tiers.tier5, ...hiddenNews.filter(area => area.data.done)];
  return {
    ...doneFoldLabels(finished),
    doneCount: areasIn(finished),
    moreCount: areasIn(hiddenNews.filter(area => !area.data.done)) + areasIn(tiers.tier4.slice(shownOpen)),
  };
}

/**
 * Partitions the Areas into the 5 tiers (see `partitionTiers`), with each answer placed beside its Area (`data.about`) standing right
 * after that Area in the same tier. The answers of the focus Area, which stands alone in tier 1, lead tier 4. An answer never changes
 * which Area is the focus or whether everything is done.
 */
export function partitionOverviewTiers(areas: BoardArea[]): OverviewTiers {
  const ids = new Set(areas.map((area) => area.id));
  const beside = areas.filter((area) => area.data.about && ids.has(area.data.about.id));
  if (beside.length === 0) return partitionTiers(areas);
  const placed = new Set(beside.map((area) => area.id));
  // News on an answer moves its Area, with the answer, to "moved since you looked": it never stays behind plainer Areas
  const answerNews = new Map<string, BoardArea['data']>();
  for (const answer of beside) {
    if (!answer.data.newsSummary && !answer.data.fresh) continue;
    const host = answer.data.about!.id;
    const held = answerNews.get(host);
    // Answers come newest first: the group keeps the newest time of them, and the summary of the newest with one
    if (!held || (answer.data.newestChangeTime ?? 0) > (held.newestChangeTime ?? 0)) answerNews.set(host, { ...answer.data, newestChangeTime: Math.max(answer.data.newestChangeTime ?? 0, held?.newestChangeTime ?? 0) });
  }
  const tiers = partitionTiers(areas.filter((area) => !placed.has(area.id)).map((area) => {
    const news = answerNews.get(area.id);
    if (!news || area.data.newsSummary) return area;
    return { ...area, data: { ...area.data, newsSummary: news.newsSummary ?? '1 answer', newestChangeTime: Math.max(area.data.newestChangeTime ?? 0, news.newestChangeTime ?? 0) || Date.now() } };
  }));
  const answersOf = (host: BoardArea) => beside.filter((area) => area.data.about!.id === host.id);
  const withAnswers = (list: BoardArea[]) => list.flatMap((area) => [area, ...answersOf(area)]);
  return {
    tier1: tiers.tier1,
    tier2: withAnswers(tiers.tier2),
    tier3: withAnswers(tiers.tier3),
    tier4: [...tiers.tier1.flatMap(answersOf), ...withAnswers(tiers.tier4)],
    tier5: withAnswers(tiers.tier5),
  };
}

/** The id of the overview's one last row of folded Areas. */
export const OVERVIEW_FOLD = 'overview:fold';
