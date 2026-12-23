/**
 * How large the cards of the overview are, and what fits on each: the card, the large one of the Area worked on, the small one and the line.
 */

import { areaCountItems } from '../boardCountNav.js';
import type { AreaData, BoardArea } from '../areas/types.js';
import { areaFocusWord, isStepless, stepCountWidth, stepsText, textEm, waitingText } from '../areas/words.js';

/** An Area card at Level 0. `height` is the least one (a title, its steps and nothing else): `areaCardHeight` is what the content needs. */
export const AREA_SIZE = { width: 320, height: 100, gapX: 32, gapY: 24 } as const;

/** The overview as one-line rows: the width a row is drawn at least and at most, its height, and the space between rows and between columns of them. */
export const AREA_ROW = { minWidth: 320, maxWidth: 560, height: 40, gap: 4, gapX: 16 } as const;

/** The overview as small cards, two columns or more: least and most width, least, comfortable and most height, and the space between. Text never scales. */
export const AREA_MINI = { minWidth: 208, maxWidth: 360, minHeight: 76, comfyHeight: 100, maxHeight: 124, gap: 12 } as const;

/** What the overview leaves free of its stage: a corner above for the pane's icons, the library's credit below, and room at the sides. */
export const OVERVIEW_INSET = { top: 44, bottom: 32, side: 20 } as const;

/** What an Area card is made of, in px at life size, for its height (`areaCardHeight`): the header line, a line of title, a line of text, and the bar of steps. */
const CARD = { pad: 12, head: 20, gap: 6, line: 20, text: 16, steps: 30, pictures: 72, more: 8, footer: 33 } as const;
/** The width of the text of a card, and how wide Inter draws a letter in em: narrow ones, wide ones, the rest. */
const CARD_TEXT_WIDTH = AREA_SIZE.width - 2 * CARD.pad - 2;

/**
 * How many lines a text takes in a card, 1 or 2 (a card cuts it at two): the width of its letters at that size, against the width of the
 * card less a tenth, since a line breaks at a word. It is a guess made without the browser; a text that is a little long takes the room
 * of a second line, and one that is a little short of the width stays on its one.
 */
function cardTextLines(text: string, size: number, weight = 1, width = CARD_TEXT_WIDTH): 1 | 2 {
  return textEm(text) * size * weight > width * 0.92 ? 2 : 1;
}

/** How high the interactive footer needs to be: each count is at least 24px tall, with spacing, wrapping cleanly if there are many counts. */
export function cardFooterHeight(data: AreaData, width: number = AREA_SIZE.width): number {
  const items = areaCountItems(data);
  if (items.length === 0 && !data.warning) return 0;
  const availableWidth = Math.max(100, width - 2 * CARD.pad - 2);
  let currentLineWidth = 0;
  let lines = 1;
  for (let i = 0; i < items.length; i++) {
    const itemWidth = textEm(items[i]!.label) * 12 + 16;
    if (currentLineWidth > 0 && currentLineWidth + itemWidth + 12 > availableWidth) {
      lines += 1;
      currentLineWidth = itemWidth;
    } else {
      currentLineWidth += itemWidth + (i > 0 ? 12 : 0);
    }
  }
  if (data.warning) {
    const warningWidth = textEm(data.warning) * 12 + 8;
    if (currentLineWidth > 0 && currentLineWidth + warningWidth + 12 > availableWidth) {
      lines += 1;
    }
  }
  return 8 + 8 + 1 + lines * 24 + (lines - 1) * 2 + 2;
}

/** How high an Area card needs to be for what it shows: its pictures or its preview, and its counts, only when it has them. */
export function areaCardHeight(data: AreaData): number {
  if (data.artifactSummary) return artifactCardHeight(data.artifactSummary);
  const title = cardTextLines(data.title, 14);
  const middle = data.pictures.length > 0
    ? CARD.pictures
    : data.preview ? CARD.more + cardTextLines(data.preview, 13.5, 0.93) * CARD.text : 0;
  const footer = cardFooterHeight(data, AREA_SIZE.width);
  const hasSteps = !isStepless(data.kind);
  return 2 * CARD.pad + CARD.head + CARD.gap + title * CARD.line + (hasSteps ? CARD.steps : 0) + middle + footer;
}

function artifactCardHeight(summary: NonNullable<AreaData['artifactSummary']>) {
  return 52 + summary.rows.length * 36 + (summary.total > summary.rows.length || summary.ai > 0 ? 36 : 0);
}

export interface HeroCardOptions {
  width?: number;
  showPictures?: boolean;
  showPreview?: boolean;
  showFooter?: boolean;
  openStepLimit?: number;
}

/** How high the Tier 1 focus Area card needs to be for what it shows: title, open steps, pictures, counts. */
export function heroCardHeight(data: AreaData, options: HeroCardOptions | number = AREA_SIZE.width): number {
  if (data.artifactSummary) return artifactCardHeight(data.artifactSummary);
  const opts: HeroCardOptions = typeof options === 'number' ? { width: options } : options;
  const width = opts.width ?? AREA_SIZE.width;
  const textWidth = Math.max(100, width - 2 * CARD.pad - 2);
  const title = cardTextLines(data.title, 14, 1.05, textWidth);

  const stepLimit = opts.openStepLimit ?? 3;
  const openSteps = (data.openSteps ?? []).slice(0, stepLimit);
  const openStepsHeight = openSteps.length > 0 ? (openSteps.length * 28 + 8) : 0;
  const progressHeight = !isStepless(data.kind) ? CARD.steps : 0;
  const stepsHeight = progressHeight + openStepsHeight;

  const showPics = opts.showPictures ?? true;
  const showPrev = opts.showPreview ?? true;
  const middle = (showPics && data.pictures.length > 0)
    ? CARD.pictures
    : (showPrev && data.preview) ? CARD.more + cardTextLines(data.preview, 13.5, 0.93, textWidth) * CARD.text : 0;

  const showFoot = opts.showFooter ?? true;
  const footer = showFoot ? cardFooterHeight(data, width) : 0;

  return 2 * CARD.pad + CARD.head + CARD.gap + title * CARD.line + stepsHeight + middle + footer + 2;
}

/** Computes what fits in the hero card whole without mid-line clipping. */
export function fitHeroCard(data: AreaData, width: number, maxAvailableHeight: number, compact = false): {
  height: number;
  config: { heroShowPictures: boolean; heroShowPreview: boolean; heroShowFooter: boolean; heroOpenStepLimit: number };
} {
  // A compact hero (a short or narrow stage) starts without thumbnails and preview, and with one line of steps
  let config = compact
    ? { heroShowPictures: false, heroShowPreview: false, heroShowFooter: true, heroOpenStepLimit: 1 }
    : { heroShowPictures: true, heroShowPreview: true, heroShowFooter: true, heroOpenStepLimit: 3 };
  let height = heroCardHeight(data, { width, showPictures: config.heroShowPictures, showPreview: config.heroShowPreview, showFooter: config.heroShowFooter, openStepLimit: config.heroOpenStepLimit });
  if (height <= maxAvailableHeight) {
    return { height, config };
  }

  // 1. Drop preview or pictures whole
  config = { ...config, heroShowPictures: false, heroShowPreview: false };
  height = heroCardHeight(data, { width, showPictures: config.heroShowPictures, showPreview: config.heroShowPreview, showFooter: config.heroShowFooter, openStepLimit: config.heroOpenStepLimit });
  if (height <= maxAvailableHeight) {
    return { height, config };
  }

  // 2. Drop footer whole
  config = { ...config, heroShowFooter: false };
  height = heroCardHeight(data, { width, showPictures: config.heroShowPictures, showPreview: config.heroShowPreview, showFooter: config.heroShowFooter, openStepLimit: config.heroOpenStepLimit });
  if (height <= maxAvailableHeight) {
    return { height, config };
  }

  // 3. Drop open steps: 2 steps, then 1 step (never drop below 1 if open steps exist)
  const minLimit = (data.openSteps && data.openSteps.length > 0) ? 1 : 0;
  for (const limit of [2, 1]) {
    if (limit < minLimit) break;
    if (limit > config.heroOpenStepLimit) continue;
    config = { ...config, heroOpenStepLimit: limit };
    height = heroCardHeight(data, { width, showPictures: config.heroShowPictures, showPreview: config.heroShowPreview, showFooter: config.heroShowFooter, openStepLimit: config.heroOpenStepLimit });
    if (height <= maxAvailableHeight || limit === minLimit) {
      return { height, config };
    }
  }

  return { height, config };
}

/** How high each line of cards is: as high as the highest card in it, so the cards of a line stand level and no line has blank space. */
export function cardLines(areas: BoardArea[], cols: number): number[] {
  const heights: number[] = [];
  areas.forEach((area, index) => {
    const line = Math.floor(index / cols);
    heights[line] = Math.max(heights[line] ?? AREA_SIZE.height, areaCardHeight(area.data));
  });
  return heights;
}

/** The smallest a small card is for a picture to sit beside its text. */
export const MINI_PICTURE = { minWidth: 240, minHeight: 92 } as const;
/** From this height on, "Now" and "Waiting" get a line under the title; below it they share the line of the steps. */
export const MINI_STATUS_LINE = 96;

/** What a subtitle (the next step, the first words of a question) needs to be worth drawing: about 12 characters at 12 px, and the least a progress bar is drawn. */
export const MINI_SUBTITLE_MIN = 80;
export const MINI_BAR_MIN = 32;
/** The widest a subtitle is drawn (22ch). */
export const MINI_SUBTITLE_MAX = 160;

/**
 * What the second line of a small card draws: a subtitle, "5 of 12" and a bar. The words of "5 of 12" always stand. The subtitle is
 * drawn with at least about 12 characters before its ellipsis or not at all (it stays in the card's title and description), and the
 * bar only where it is at least 32 px wide ("5 of 12" already says it). `room` is what the line has, `other` what else shares it.
 */
export function miniSecondLine(input: { room: number; stepsPx: number; subtitle?: string; hasSteps: boolean; other?: number }): { subtitle: boolean; subtitleMax: number; bar: boolean } {
  const gap = 8;
  const other = input.other ?? 0;
  let left = input.room - (other > 0 ? other + gap : 0) - (input.hasSteps ? input.stepsPx + gap : 0);
  let subtitle = false;
  let subtitleMax = 0;
  if (input.subtitle) {
    const natural = Math.min(MINI_SUBTITLE_MAX, Math.ceil(textEm(input.subtitle) * 12) + 2);
    if (left >= Math.min(MINI_SUBTITLE_MIN, natural)) {
      subtitle = true;
      subtitleMax = Math.min(natural, left);
      left -= subtitleMax + gap;
    }
  }
  const bar = input.hasSteps && left >= MINI_BAR_MIN;
  return { subtitle, subtitleMax, bar };
}

/**
 * The small card's second line with its count: "5 of 12 steps". Only where the unit would leave the next step (or the question)
 * no room does the count stand as "5 of 12"; the card's name keeps the unit.
 */
export function miniCountLine(input: { room: number; data: Pick<AreaData, 'stepsDone' | 'stepsTotal'>; subtitle?: string; hasSteps: boolean; other?: number }): ReturnType<typeof miniSecondLine> & { steps: string } {
  const { data, ...rest } = input;
  const lineFor = (steps: string) => ({ ...miniSecondLine({ ...rest, stepsPx: stepCountWidth(steps) + 4 }), steps });
  const full = lineFor(stepsText(data));
  if (!input.subtitle || full.subtitle || !data.stepsTotal) return full;
  const short = lineFor(`${data.stepsDone} of ${data.stepsTotal}`);
  return short.subtitle ? short : full;
}

/**
 * What the secondary words of a one-line overview row (`BoardAreaRow`) have room to draw.
 * The Area's title and fixed status/counts ("1 question", "7 of 28", focus word, Waiting) claim their room first;
 * secondary words (next step, waiting question, news summary/items, file/answer counts) only show when at least
 * `MINI_SUBTITLE_MIN` (~12 characters) or their full natural width fits without squeezing the title.
 */
export function areaRowSecondaryRoom(
  data: AreaData,
  width: number,
  options: { fileCounts?: string } = {},
): { room: number; showSecondary: boolean } {
  const rowWidth = width > 0 ? width : AREA_ROW.minWidth;
  const inner = Math.max(0, rowWidth - 24);
  const gap = 10;

  const hasFreshDot = Boolean(data.fresh && !data.current && !data.done);
  const titleTextPx = Math.ceil(textEm(data.title) * 14.5) + 4;
  const titlePx = 16 + gap + (hasFreshDot ? 12 : 0) + titleTextPx;

  const hasFocus = !data.done && data.current && !isStepless(data.kind);
  const hasWaitingBadge = data.waitingCount > 0 && data.tier !== 2;
  const hasSteps = !isStepless(data.kind) && data.stepsTotal > 0;
  const barAlways = !(
    data.waitingCount > 0 ||
    Boolean(data.nextOpenStep) ||
    (data.tier === 3 && Boolean(data.newsSummary)) ||
    (data.tier === 2 && Boolean(data.waitingQuestion)) ||
    (!data.done && data.current)
  );
  const hasBar = hasSteps && (barAlways || rowWidth >= 448);

  let fixedPx = 0;
  if (hasFocus) fixedPx += Math.ceil(textEm(areaFocusWord(data)) * 12) + 2 + gap;
  if (hasWaitingBadge) fixedPx += 62 + gap;
  if (data.questionItem) fixedPx += Math.ceil(textEm(data.questionItem.label) * 12) + 8 + gap;
  if (hasSteps) fixedPx += stepCountWidth(stepsText(data)) + 4 + gap;
  if (hasBar) fixedPx += 48 + gap;

  const room = Math.max(0, inner - titlePx - fixedPx - gap);

  let naturalSecondary = 0;
  if (data.tier === 2 && (data.waitingQuestion || data.waitingCount > 0)) {
    const text = data.waitingQuestion ?? waitingText(data.waitingCount);
    naturalSecondary = 10 + Math.ceil(textEm(text) * 12) + 2;
  } else if (data.tier === 3) {
    const firstNews = data.newsItems?.find((item) => item.kind !== 'question');
    if (firstNews) {
      naturalSecondary = Math.ceil(textEm(firstNews.label) * 12) + 8;
    } else if (!data.newsItems?.length && data.newsSummary) {
      naturalSecondary = Math.ceil(textEm(data.newsSummary) * 12) + 2;
    }
  } else if (data.tier === 4 && data.nextOpenStep) {
    naturalSecondary = Math.ceil(textEm(data.nextOpenStep) * 12) + 2;
  } else if (options.fileCounts) {
    naturalSecondary = Math.ceil(textEm(options.fileCounts) * 12) + 2;
  }

  const showSecondary = naturalSecondary > 0 && room >= Math.min(MINI_SUBTITLE_MIN, naturalSecondary);
  return { room, showSecondary };
}

/**
 * Whether a small card of this size shows its picture. Not where "Now" and "Waiting" share the line of the steps (under
 * MINI_STATUS_LINE): that line and the picture would not both fit beside each other.
 */
export function miniShowsPicture(width: number, height: number, hasStatus: boolean): boolean {
  if (width < MINI_PICTURE.minWidth || height < MINI_PICTURE.minHeight) return false;
  return !hasStatus || height >= MINI_STATUS_LINE;
}
