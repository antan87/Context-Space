import { useRef, useState } from 'react';
import { useSteadyCallback } from '../../../lib/useSteadyCallback.js';
import { ConversationActionError, postConversationAction } from '../conversationAction.js';
import type { QuestionAnswerContent, QuestionAnswerResult } from '../ConversationQuestionCard.js';

type Body = Record<string, unknown>;
type Result = Record<string, unknown> | null;

const messageOf = (reason: unknown) => reason instanceof Error ? reason.message : 'The app could not reach the conversation.';
/** The chat already says so itself, in a notice. */
const isReported = (reason: unknown) => reason instanceof ConversationActionError && reason.reported;

/**
 * What the person can ask of the chat, and what is on its way. Sending, starting and joining go one at a time. Answers,
 * Stop and changes of one agent's settings do not wait for them.
 */
export function useConversationActions({ path, conversationId, open, setError, focusMessageBox }: {
  path: string;
  conversationId: string | null;
  /** The chat is connected. */
  open: boolean;
  setError: (message: string) => void;
  focusMessageBox: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [stopPending, setStopPending] = useState(false);
  const [switchPending, setSwitchPending] = useState(false);
  const [changingIds, setChangingIds] = useState<ReadonlySet<string>>(() => new Set());
  // Two presses can come before the next drawing, so what is under way is also kept outside of it.
  const acting = useRef(false);
  const switching = useRef(false);
  const changing = useRef(new Set<string>());

  const post = (body: Body) => postConversationAction(path, conversationId, body);

  const errorIn = useSteadyCallback((askedIn: string | null, message: string) => {
    if (askedIn === conversationId) setError(message);
  });
  /** An answer can come when another chat shows already, and is not about that one. */
  const showError = (message: string) => errorIn(conversationId, message);

  // The stream keeps the latest state even if the request lost its connection.
  function showUnlessReported(reason: unknown) {
    if (!isReported(reason)) showError(messageOf(reason));
  }

  async function act(body: Body, after?: (result: Result) => void): Promise<boolean> {
    if (acting.current) return false;
    acting.current = true;
    setPending(true);
    setError('');
    try {
      const result = await post(body);
      after?.(result);
      return true;
    } catch (reason) {
      showUnlessReported(reason);
      return false;
    } finally {
      acting.current = false;
      setPending(false);
    }
  }

  /** Reconnects every ended participant independently so one failure does not block the rest. */
  async function reconnectAll(participants: readonly { agent: string; id: string }[]): Promise<boolean> {
    if (acting.current) return false;
    const seen = new Set<string>();
    const unique = participants.filter((participant) => {
      if (!participant.id || seen.has(participant.id)) return false;
      seen.add(participant.id);
      return true;
    });
    if (!unique.length) return false;
    acting.current = true;
    setPending(true);
    setError('');
    const failures: string[] = [];
    try {
      for (const participant of unique) {
        try {
          await post({ action: 'join', agent: participant.agent, reconnectParticipantId: participant.id });
        } catch (reason) {
          if (!isReported(reason)) failures.push(messageOf(reason));
        }
      }
      if (failures.length > 0) {
        showError(failures.join(' '));
        return false;
      }
      return true;
    } finally {
      acting.current = false;
      setPending(false);
    }
  }

  /** One change of settings at a time per agent, so a later choice never arrives before an earlier one. */
  function startChange(participantId: string): boolean {
    if (changing.current.has(participantId)) return false;
    changing.current.add(participantId);
    setChangingIds(new Set(changing.current));
    return true;
  }

  function endChange(participantId: string) {
    changing.current.delete(participantId);
    setChangingIds(new Set(changing.current));
  }

  async function changeConfig(action: 'model' | 'effort' | 'mode', participantId: string, value: string): Promise<boolean> {
    if (!open || !startChange(participantId)) return false;
    setError('');
    try {
      await post({ action, participantId, value });
      return true;
    } catch (reason) {
      showUnlessReported(reason);
      return false;
    } finally {
      endChange(participantId);
    }
  }

  /** With `letEditId`, that agent also stops asking: a change of its permission like any other, so it takes its turn. */
  async function answerPermission(requestId: string, decision: 'allow' | 'deny', letEditId?: string): Promise<boolean> {
    if (letEditId && !startChange(letEditId)) return false;
    setError('');
    try {
      await post({ action: 'permission', requestId, decision, ...(letEditId ? { letEdit: true } : {}) });
      focusMessageBox();
      return true;
    } catch (reason) {
      showError(messageOf(reason));
      return false;
    } finally {
      if (letEditId) endChange(letEditId);
    }
  }

  async function answerQuestion(
    requestId: string, decision: 'accept' | 'decline', content?: QuestionAnswerContent,
  ): Promise<QuestionAnswerResult> {
    setError('');
    try {
      await post({ action: 'answer', requestId, decision, ...(content !== undefined ? { content } : {}) });
      focusMessageBox();
      return { ok: true };
    } catch (reason) {
      const error = messageOf(reason);
      const field = reason instanceof ConversationActionError ? reason.field : undefined;
      if (!field) showError(error);
      return { ok: false, error, field };
    }
  }

  async function answerSignIn(requestId: string, decision: 'accept' | 'decline'): Promise<boolean> {
    setError('');
    try {
      await post({ action: 'sign-in', requestId, decision });
      return true;
    } catch (reason) {
      showError(messageOf(reason));
      return false;
    }
  }

  async function stop(participantId: string, turnId: string | undefined) {
    if (stopPending || !open) return;
    setStopPending(true);
    setError('');
    try {
      await post({ action: 'stop', participantId, turnId });
    } catch (reason) {
      showUnlessReported(reason);
    } finally {
      setStopPending(false);
    }
  }

  /** Gives the turn to another agent, if the turn is still where the person saw it. */
  async function switchTurn(body: {
    participantId: string;
    expectedSequenceId: string;
    expectedActiveParticipantId: string | null;
    expectedActiveTurnId: string | null;
  }) {
    if (!open || switching.current) return;
    switching.current = true;
    setSwitchPending(true);
    setError('');
    try {
      await post({ action: 'switch-turn', ...body });
    } catch (reason) {
      showUnlessReported(reason);
    } finally {
      switching.current = false;
      setSwitchPending(false);
    }
  }

  return {
    pending, stopPending, switchPending, changingIds,
    act, reconnectAll, changeConfig, answerPermission, answerQuestion, answerSignIn, stop, switchTurn,
  };
}

export type ConversationActions = ReturnType<typeof useConversationActions>;
