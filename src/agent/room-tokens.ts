/** The secret each agent gets with its session, so the room's tools know which agent of which chat is calling. */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationError } from './conversation-room.js';
import type { ConversationRoom, ParticipantSession } from './conversation-room.js';

export class RoomTokens {
  private readonly known = new Map<string, { cwd: string; roomId: string; participantId: string; sessionGeneration: number }>();

  constructor(
    /** The chat that is open in a workspace, unless that workspace is closing. */
    private readonly openRoom: (cwd: string) => ConversationRoom | undefined,
    private readonly recordsDir?: () => string,
  ) {}

  issue(cwd: string, room: ConversationRoom, participant: ParticipantSession): string {
    this.revoke(participant);
    participant.sessionGeneration += 1;
    const token = randomBytes(32).toString('hex');
    const tokenDir = this.recordsDir
      ? join(this.recordsDir(), 'tokens')
      : join(tmpdir(), 'ctxspace-room-tokens');
    mkdirSync(tokenDir, { recursive: true, mode: 0o700 });
    const tokenFile = join(tokenDir, `${randomUUID()}.tok`);
    writeFileSync(tokenFile, token, { mode: 0o600 });
    participant.activeToken = token;
    participant.activeTokenFile = tokenFile;
    this.known.set(token, {
      cwd,
      roomId: room.id,
      participantId: participant.id,
      sessionGeneration: participant.sessionGeneration,
    });
    return tokenFile;
  }

  revoke(participant: ParticipantSession): void {
    if (participant.activeToken) {
      this.known.delete(participant.activeToken);
      participant.activeToken = undefined;
    }
    if (participant.activeTokenFile) {
      rmSync(participant.activeTokenFile, { force: true });
      participant.activeTokenFile = undefined;
    }
  }

  authenticate(token: string): { cwd: string; room: ConversationRoom; participant: ParticipantSession } {
    const binding = this.known.get(token);
    if (!binding) throw new ConversationError('Invalid or expired room token.', 401);
    const room = this.openRoom(binding.cwd);
    if (!room || room.id !== binding.roomId) {
      throw new ConversationError('Invalid or expired room token.', 401);
    }
    const participant = room.participants.get(binding.participantId);
    if (!participant || participant.removing || participant.status === 'ended' || participant.sessionGeneration !== binding.sessionGeneration) {
      throw new ConversationError('Invalid or expired room token.', 401);
    }
    return { cwd: binding.cwd, room, participant };
  }
}
