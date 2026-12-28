/**
 * @module shared/roads
 * The Board's roads: how each goal went since the person last knew the plan. A road is straight where things went as they knew them
 * and bends where an agent left that plan. Everything is worked out from the plan's own history.
 */

/**
 * What left the plan the person knew:
 * - `dropped`: open steps were removed;
 * - `rewritten`: a step now says something else;
 * - `moved`: steps went to another goal;
 * - `added`: steps joined a goal that was already being worked on, without a word on who asked.
 *
 * What an agent chose while doing a step is no surprise: agents say something of the kind about nearly every step. It is told with the
 * finished step (`RoadStep.chose`) and asks for nothing.
 */
export type SurpriseKind = 'dropped' | 'rewritten' | 'moved' | 'added';

/** What a person can do about one, besides saying it is fine. `null` when only the agent can. */
export type SurpriseWayBack = 'restore' | 'reword' | 'move' | null;

export interface SurpriseItem { id: string; title: string; /** For a move: the goal it went to. */ to?: string }

export interface RoadSurprise {
  /** Stable for one happening, so "Fine by me" stays said. */
  id: string;
  kind: SurpriseKind;
  /** `big` ones change what the person gets and are asked about one by one; `small` ones are answered together. */
  size: 'big' | 'small';
  goal: string;
  at: string;
  /** `user` never surprises themselves; anything else is an AI tool's name. */
  by: string;
  /** The steps it is about. */
  items: SurpriseItem[];
  /** The reason the agent gave. */
  why?: string;
  /** What the person said when the agent asked them first. It is not asked about again; it is told when the roads are played. */
  agreed?: string;
  /** For `rewritten`: the words before and after. For `dropped`: what came instead, when something did. */
  before?: string;
  after?: string;
  instead?: SurpriseItem[];
  back: SurpriseWayBack;
}

export interface RoadStep {
  id: string;
  title: string;
  at: string;
  by: string;
  /** `asked`: the person asked for it on the way; `added`: it joined later without saying who asked; `plan`: it was there. */
  origin: 'plan' | 'asked' | 'added';
  askedFor?: string;
  /** An agent added it and the person said yes to that on the Board. */
  agreed?: true;
  /** What the agent chose for the person while doing it, in its words. */
  chose?: string;
  /** What nobody has tried for real, in the agent's words. */
  notTried?: string;
}

export interface RoadNext {
  id: string;
  title: string;
  /** The agents that said they are working on it. */
  agents?: string[];
  /** It waits for the person: a decision without an answer. */
  yours?: true;
}

export interface RoadGoal {
  id: string;
  title: string;
  done: boolean;
  /** Finished in the time shown, oldest first. */
  finished: RoadStep[];
  finishedBefore: number;
  next: RoadNext[];
  /** Open steps beyond the ones in `next`. */
  loose: number;
  /** The goal itself was removed from the plan. */
  gone?: true;
  /** No goal of the plan, but its steps and decisions that belong to none. Its id is empty, as in `goal` of a surprise about one of them. */
  outside?: true;
}

/** A change that waits for the person's yes. */
export interface RoadHeld {
  id: string;
  by: string;
  at: string;
  /** The goal it is about; null for a step outside the goals. */
  goal: string | null;
  /** `after`: what a step would say, or the goal it would go to. */
  asks: Array<{ kind: AskFirstKind; id: string; title: string; after?: string }>;
  why?: string;
  /** Other changes the agent sent that belong to it and are made with it. */
  also?: number;
}

export interface RoadsView {
  dbId: string;
  revision: number;
  /** The time the roads start: when the person last knew the plan, or a week ago. */
  from: string;
  to: string;
  /** Goals with something to show, in plan order. */
  goals: RoadGoal[];
  /** Goals where nothing happened, finished or not. */
  quiet: { open: number; done: number };
  /** Not answered yet, oldest first. */
  surprises: RoadSurprise[];
  /** The ones the person said are fine, or had agreed to, and that are still in the time shown, so a replay can tell the story. */
  known: RoadSurprise[];
  /** What an agent may only do once the person says yes, oldest first. The app does it then. */
  held: RoadHeld[];
  /** What the app holds until an agent has asked the person, and how often each would have been asked about in the last seven days. */
  askFirst: { on: AskFirstKind[]; week: Record<AskFirstKind, number> };
}

/** The kinds of change the app can hold. */
export type AskFirstKind = SurpriseKind;
