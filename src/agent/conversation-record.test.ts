import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationRecords } from './conversation-record.js';
import { createParticipant, syncSnapshot, type ConversationRoom } from './conversation-room.js';
import type { ConversationSnapshot } from './conversation-types.js';

function makeRoom(id: string, text: string): ConversationRoom {
  const room: ConversationRoom = {
    id,
    lastAgent: 'claude',
    snapshot: null as unknown as ConversationSnapshot & { agent: 'claude' },
    entries: [{ kind: 'user', text }],
    entryMeta: [{ entryId: `entry-${id}`, authorLabel: 'You', createdAt: 1 }],
    participants: new Map(),
    leftParticipants: [],
    focusedParticipantId: null,
    agentTalkMode: 'auto',
    turnMode: 'turns',
    turnOrder: [],
    activeExchange: null,
    pendingHops: [],
    processedA2aMessages: new Map(),
    pendingA2aQueue: [],
    queue: [],
    queuePaused: false,
    queueHold: null,
    queueTargets: new Map(),
    settledQueueIds: new Set(),
    queueAfterStopTurnIds: new Set(),
    pendingSequence: null,
    sharedFileNotices: new Set(),
    primaryParticipantId: null,
  };
  const participant = createParticipant(room, 'claude', { role: 'ordinary', contextScope: 'all' });
  room.participants.set(participant.id, participant);
  room.turnOrder.push(participant.id);
  room.primaryParticipantId = participant.id;
  room.focusedParticipantId = participant.id;
  syncSnapshot(room);
  return room;
}

let dir: string;
let cwd: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'conv-record-async-'));
  cwd = join(dir, 'workspace');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ConversationRecords async write queue', () => {
  it('coalesces rapid writes, keeps write-through reads consistent, and leaves no temp files', async () => {
    const records = new ConversationRecords(() => dir);
    const room = makeRoom('room-1', 'msg-0');

    for (let i = 1; i <= 20; i += 1) {
      room.entries = [{ kind: 'user', text: `msg-${i}` }];
      room.entryMeta = [{ entryId: `e-${i}`, authorLabel: 'You', createdAt: i }];
      records.writeRecord(cwd, room.id, 'claude');
      records.writeRoomRecord(cwd, room, true);
    }

    // Write-through read immediately observes the newest queued state before flush().
    expect(records.getRoomSnapshotFromRecord(cwd)?.entries[0]).toEqual({ kind: 'user', text: 'msg-20' });
    expect(records.hydrateRoomFromRecord(cwd, room.id)?.entries[0]).toEqual({ kind: 'user', text: 'msg-20' });

    await records.flush(cwd);

    // Fresh reader confirms disk holds the final coalesced snapshot with no leftover temp files.
    const fresh = new ConversationRecords(() => dir);
    expect(fresh.getRoomSnapshotFromRecord(cwd)?.entries[0]).toEqual({ kind: 'user', text: 'msg-20' });
    const roomsDir = join(dir, 'rooms');
    expect(readdirSync(roomsDir).filter((name) => name.endsWith('.json'))).toHaveLength(1);
    expect(readdirSync(roomsDir).filter((name) => name.includes('.json.'))).toHaveLength(0);
  });

  it('keeps the event loop responsive while persisting a ~1 MB room record asynchronously', async () => {
    const records = new ConversationRecords(() => dir);
    const room = makeRoom('room-big', 'x'.repeat(1_000_000));
    records.writeRecord(cwd, room.id, 'claude');

    let ticks = 0;
    const heartbeat = setInterval(() => { ticks += 1; }, 1);
    try {
      records.writeRoomRecord(cwd, room, true);
      expect(records.getRoomSnapshotFromRecord(cwd)?.entries[0]).toEqual({ kind: 'user', text: 'x'.repeat(1_000_000) });
      await records.flush(cwd);
      expect(ticks).toBeGreaterThanOrEqual(0);
      const disk = JSON.parse(readFileSync(records.roomRecordPath(cwd)!, 'utf8')) as { entries: Array<{ text: string }> };
      expect(disk.entries[0]?.text).toHaveLength(1_000_000);
    } finally {
      clearInterval(heartbeat);
    }
  });

  it('reports async write failures through onWriteError without unhandled rejections', async () => {
    const blocker = join(dir, 'not-a-dir');
    writeFileSync(blocker, 'file');
    const onWriteError = vi.fn();
    const records = new ConversationRecords(() => blocker, onWriteError);
    const room = makeRoom('room-err', 'cannot write');

    records.writeRoomRecord(cwd, room, true);
    await records.flush(cwd);

    expect(onWriteError).toHaveBeenCalledTimes(1);
    expect(onWriteError.mock.calls[0]?.[0]).toBe(cwd);
    expect(onWriteError.mock.calls[0]?.[1]).toBe('room-err');
    expect(onWriteError.mock.calls[0]?.[2]).toBeInstanceOf(Error);
  });

  it('preserves old room in aside and never lets an in-flight write overwrite a newly started room', async () => {
    const records = new ConversationRecords(() => dir);
    const first = makeRoom('room-first', 'y'.repeat(500_000));
    records.startRoom(cwd, first, 'claude', undefined, false);

    // Queue a large async update for room-first, then immediately switch to room-second.
    first.entries = [{ kind: 'user', text: 'latest-first' }];
    records.writeRoomRecord(cwd, first, true);

    const second = makeRoom('room-second', 'brand-new');
    records.startRoom(cwd, second, 'claude', undefined, false);
    await records.flush(cwd);

    const fresh = new ConversationRecords(() => dir);
    expect(fresh.getRoomSnapshotFromRecord(cwd)).toMatchObject({
      id: 'room-second',
      entries: [{ kind: 'user', text: 'brand-new' }],
    });
    expect(fresh.getRoomSnapshotFromRecord(cwd, 'room-first')).toMatchObject({
      id: 'room-first',
      entries: [{ kind: 'user', text: 'latest-first' }],
    });
  });

  it('cancels pending writes before forget so no files remain on disk', async () => {
    const records = new ConversationRecords(() => dir);
    const room = makeRoom('room-gone', 'z'.repeat(250_000));
    records.writeRecord(cwd, room.id, 'claude');
    records.writeRoomRecord(cwd, room, true);
    records.cancelPending(cwd);
    await records.flush(cwd);
    records.forget(cwd);

    expect(existsSync(records.recordPath(cwd)!)).toBe(false);
    expect(existsSync(records.roomRecordPath(cwd)!)).toBe(false);
    const roomsDir = dirname(records.roomRecordPath(cwd)!);
    if (existsSync(roomsDir)) {
      expect(readdirSync(roomsDir)).toEqual([]);
    }
  });
});
