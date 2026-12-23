/**
 * @module shared/board
 * The Board: its cards, the lines between them, the files beside it, and the answers about how something works.
 */

interface CardBase {
  /** A uuid. It is also the card's node id. */
  id: string;
  pinned: boolean;
  archived: boolean;
  /** `user`, or the name of the AI tool that made it. */
  by: string;
  at: string;
  updatedBy: string;
  updatedAt: string;
  title: string;
  /** The board area (`checkpoint:<plan key>` or `plan:own`) the card belongs to. Cards without one go to a linked area or the current checkpoint. */
  area?: string;
  /** The key of the plan step (a `PlanLine.key` in PLAN.md) the card is about. */
  step?: string;
  /** The commit node id (`commit:<repo>:<sha>`) this note is attached to, keeping it off Areas. */
  about?: string;
  /** One line on why a person should look at the card, and when it was set (set by the board, never by the caller). */
  look?: string;
  lookAt?: string;
}

export interface BoardNote extends CardBase { kind: 'note'; body: string }

export interface BoardFile extends CardBase {
  kind: 'file';
  /** A file inside the workspace that the documents panel can open, relative to the workspace folder, with `/`. */
  path: string;
  description: string;
}

export type BoardCard = BoardNote | BoardFile;

export interface BoardLink {
  id: string;
  /** Node ids: a card, or a generated node (see {@link isBoardNodeId}). */
  from: string;
  to: string;
  label?: string;
  by: string;
  at: string;
}

export interface BoardPoint { x: number; y: number }

export interface WorkspaceFileEntry {
  path: string;
  modifiedAt: string;
  size: number;
}

export type CodeCheckStatus = 'matches' | 'moved' | 'changed' | 'gone' | 'not-in-workspace' | 'unreadable' | 'none';

export interface CodeCheck {
  status: CodeCheckStatus;
  /** Where the copy is now, for `moved`. */
  start?: number;
  end?: number;
  /** The lines now, for `changed`. */
  current?: string;
}

export type QuestionCard =
  | { kind: 'text'; text: string }
  | {
    kind: 'code';
    language: string;
    copy: string;
    /** As written in the fence: `NexusFlow/src/http/auth.ts`. Missing for a plain code card. */
    where?: string;
    repo?: string;
    repoPath?: string;
    /** The path inside the repository (or the workspace when `repo` is missing). */
    file?: string;
    start?: number;
    end?: number;
    check: CodeCheck;
  }
  | { kind: 'picture'; alt: string; /** As written. */ path: string; /** The workspace path when the picture is there, else null. */ src: string | null }
  | { kind: 'diagram'; source: string };

export interface QuestionPart {
  /** "In short" for the short answer, else the `##` heading as written. */
  title: string;
  /** The heading the reader scrolls to; null for the short answer. */
  heading: string | null;
  cards: QuestionCard[];
}

export interface QuestionAnswer {
  /** The file, from the workspace folder: `explain/<name>.md`. */
  path: string;
  question: string;
  /** The first line of the short answer, as written. */
  summary: string;
  /** The Area it is about (`checkpoint:<plan key>` or `plan:own`), from the front matter; missing when the file names none. */
  area?: string;
  modifiedAt: string;
  parts: QuestionPart[];
}

/** A note an AI left on lines of a file. `anchor` is the text of those lines then, cut short when `anchorCut`. */
export interface LineNote {
  id: string; path: string; repo?: string; line: number; endLine: number; text: string;
  tag: 'question' | 'risk' | 'todo'; harness: string; createdAt: string; doneAt?: string;
  anchor: string; anchorCut: boolean;
}
