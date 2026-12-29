/** What happens after an agent reached its usage limit: tell the person when it resets, or go on by itself. */
import { hasNextInQueue, type ConversationLimitResume } from './conversation-types.js';
import { CONTINUE_MESSAGE, RESUME_MISSED_MS, resumeStep } from './limit-resume.js';
import { limitAttention, newestLimits } from './usage-limits.js';
import { ConversationError, appendEntry, clearLimitResume, isRoomBusy } from './conversation-room.js';
import type { ConversationRoom, ParticipantSession } from './conversation-room.js';
import type { ChatHost } from './chat-host.js';
import type { ConversationQueue } from './conversation-queue.js';
import type { LimitHandovers } from './conversation-handover.js';

export class LimitResumes {
  constructor(
    private readonly chat: ChatHost,
    private readonly queue: ConversationQueue,
    private readonly handovers: LimitHandovers,
    /** The person's "Always continue" setting, read when a limit stops an agent. */
    private readonly alwaysContinue?: () => Promise<boolean>,
  ) {}

  /**
   * After a limit stopped an agent: continue by itself when that limit resets, or only say that it has. Decided for this
   * chat and this reset; if the limit is reached again, the person is asked again.
   */
  plan(cwd: string, room: ConversationRoom, participantId: string, action: 'continue' | 'notify'): void {
    const participant = room.participants.get(participantId);
    if (!participant || participant.removing || participant.status !== 'ready' || !participant.adapter) {
      throw new ConversationError('The agent is not ready. Try again when it is.', 409);
    }
    const attention = limitAttention(newestLimits(room.participants.values(), participant.agent));
    if (!attention?.reached) throw new ConversationError('The limit is not reached any more. You can write to the agent.', 409);
    if (attention.resetsAt === null) throw new ConversationError(`${participant.alias} did not say when this limit resets.`, 409);
    clearLimitResume(room);
    room.limitResume = {
      participantId, action, state: 'waiting', limit: attention.window?.label ?? null, resetsAt: attention.resetsAt,
    };
    // What is queued waits for the reset too, instead of being spent on a limit that refuses it.
    if (action === 'continue' && hasNextInQueue(room.queue)) room.queuePaused = true;
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
    this.step(cwd, room, room.limitResume);
  }

  /**
   * A turn failed, maybe at a limit: the chat's backup agent takes over. Without one, and with "Always continue" on, it
   * is planned as if the person had pressed "Continue at reset". The caller counted it in `planningResumes`.
   */
  async afterFailedTurn(cwd: string, room: ConversationRoom, participant: ParticipantSession, turnId: string): Promise<void> {
    try {
      if (!this.alwaysContinue && !room.backupParticipantId) return;
      if (await this.handovers.takeOver(cwd, room, participant, turnId)) return;
      if (this.alwaysContinue) await this.planIfAlways(cwd, room, participant, turnId, this.alwaysContinue);
    } finally {
      room.planningResumes = Math.max(0, (room.planningResumes ?? 0) - 1);
      this.chat.changed(cwd, room);
    }
  }

  private async planIfAlways(
    cwd: string, room: ConversationRoom, participant: ParticipantSession, turnId: string, alwaysContinue: () => Promise<boolean>,
  ): Promise<void> {
    if (!await alwaysContinue().catch(() => false)) return;
    await participant.adapter?.refreshQuota?.();
    // Since then the person wrote, chose something themselves, or left the chat.
    if (this.chat.isDisposed() || this.chat.isEnding(cwd) || !this.chat.isOpen(cwd, room) || room.limitResume || participant.turnId !== turnId || participant.status !== 'ready') return;
    const attention = limitAttention(newestLimits(room.participants.values(), participant.agent));
    if (!attention?.reached || attention.resetsAt === null) return;
    if (room.limitResumedAt !== undefined && attention.resetsAt < room.limitResumedAt + RESUME_MISSED_MS) return;
    try {
      this.plan(cwd, room, participant.id, 'continue');
    } catch {
      // Not possible after all: the chat offers it as usual.
    }
  }

  /** The person's own click, after a missed reset or after being told of it. */
  async continueNow(cwd: string, room: ConversationRoom): Promise<void> {
    const plan = room.limitResume;
    if (!plan || plan.state === 'waiting') throw new ConversationError('There is nothing to continue now.', 409);
    if (isRoomBusy(room) || room.participants.get(plan.participantId)?.status !== 'ready') {
      throw new ConversationError('The conversation is not ready. Try again when it is ready.', 409);
    }
    await this.run(cwd, room, plan);
  }

  private step(cwd: string, room: ConversationRoom, plan: ConversationLimitResume): void {
    if (this.chat.isDisposed() || !this.chat.isOpen(cwd, room) || room.limitResume !== plan || plan.state !== 'waiting') return;
    const again = (ms: number) => {
      room.limitResumeTimer = setTimeout(() => this.step(cwd, room, plan), ms);
      room.limitResumeTimer.unref?.();
    };
    const step = resumeStep(plan.resetsAt, Date.now());
    if (step.do === 'wait') return again(step.ms);
    if (plan.action === 'notify' || step.do === 'missed') {
      plan.state = plan.action === 'notify' ? 'reset' : 'missed';
      this.chat.changed(cwd, room);
      return;
    }
    // Another agent is at work, or the workspace is closing: look again shortly, until it counts as missed.
    if (this.chat.isEnding(cwd) || room.queueHold || isRoomBusy(room) || room.participants.get(plan.participantId)?.status !== 'ready') return again(5_000);
    void this.run(cwd, room, plan);
  }

  private async run(cwd: string, room: ConversationRoom, plan: ConversationLimitResume): Promise<void> {
    const participant = room.participants.get(plan.participantId)!;
    // An agent that can be asked says whether the limit is really free; for the others the reset time has to do.
    await participant.adapter?.refreshQuota?.();
    if (this.chat.isDisposed() || !this.chat.isOpen(cwd, room) || room.limitResume !== plan) return;
    const attention = limitAttention(newestLimits(room.participants.values(), participant.agent));
    if (attention?.reached) {
      clearLimitResume(room);
      const name = attention.window ? attention.window.label.toLowerCase() : 'usage limit';
      appendEntry(room, { kind: 'notice', text: `Did not continue: ${participant.alias}'s ${name} is still reached.` }, { authorLabel: 'ContextSpace' });
      this.chat.trySave(cwd, room);
      this.chat.changed(cwd, room);
      return;
    }
    // Something else began while the limit was read: wait for it like before.
    if (isRoomBusy(room) || participant.status !== 'ready') return this.step(cwd, room, plan);
    clearLimitResume(room);
    room.limitResumedAt = Date.now();
    const time = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    appendEntry(room, { kind: 'notice', text: `Continued at ${time}, after the ${plan.limit?.toLowerCase() ?? 'usage limit'} reset.` }, { authorLabel: 'ContextSpace' });
    // What was written to it meanwhile says better what to do than "continue".
    this.queue.release(room, Date.now(), { skipInGrace: true });
    if (hasNextInQueue(room.queue)) {
      room.queuePaused = false;
      this.queue.advance(cwd, room);
    } else {
      try {
        this.chat.send(cwd, room, CONTINUE_MESSAGE, { targetParticipantIds: [participant.id] });
      } catch (error) {
        appendEntry(room, { kind: 'notice', text: `Could not continue: ${error instanceof Error ? error.message : String(error)}` }, { authorLabel: 'ContextSpace' });
      }
    }
    this.chat.trySave(cwd, room);
    this.chat.changed(cwd, room);
  }
}
