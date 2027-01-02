/**
 * @module shared/phone-waits
 * What waits for the person outside a chat: questions in the plan, changes to the plan that need a yes, and questions in a
 * terminal. Only with `waits` in the list of chats.
 *
 * | Ask      | With                                 | Answer          |
 * |----------|--------------------------------------|-----------------|
 * | `waits`  |                                      | `PhoneWaitList` |
 * | `decide` | `{ wait, requestId, answer }`, or `{ wait, requestId, yes }` | `{ outcome }` |
 *
 * `decide` takes `answer` for a `question` and `yes` for a `change`. A question in a terminal is answered there. `wait` stands
 * for exactly what the phone showed: when that changed or was answered meanwhile, the outcome is `stale` and nothing is saved.
 * The same `requestId` gets the same answer, so after a lost connection the phone sends exactly the same again.
 */

export interface PhoneWait {
  readonly wait: string;
  /** As in `PhoneChatCard`. */
  readonly workspaceName: string;
  readonly kind: 'question' | 'change' | 'terminal';
  readonly from: string;
  readonly text: string;
  /** Why it is asked. */
  readonly about?: string;
  /** What it holds up. */
  readonly holdsUp?: readonly string[];
  /** Answers to pick from, or to change. */
  readonly suggested?: readonly string[];
  /** An agent waits for this answer. It is saved in the plan, and the agent has to be told. */
  readonly waiting?: true;
  /** For a `change`: everything it does, and the words on the two answers. */
  readonly changes?: readonly { readonly does: string; readonly text: string; readonly after?: string }[];
  readonly also?: string;
  readonly yes?: string;
  readonly no?: string;
  /** Too long to show whole, so it cannot be answered here. */
  readonly long?: true;
  /** 0 when that is not known. */
  readonly at: number;
}

export interface PhoneWaitList {
  /** The one that waits longest first. */
  readonly waits: readonly PhoneWait[];
  /** The longest answer that fits in the plan. */
  readonly most: number;
  /** There are more on the computer, or a workspace could not be read. */
  readonly more?: true;
}
