import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fsMock = vi.hoisted(() => ({
  openGate: null as null | (() => Promise<void>),
  onOpen: null as null | ((path: string) => void),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      fsMock.onOpen?.(String(args[0]));
      if (fsMock.openGate) await fsMock.openGate();
      return actual.open(...args);
    },
  };
});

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
  fsMock.openGate = null;
  fsMock.onOpen = null;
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
    records.writeRecord(cwd, room.id, 'claude', undefined, { sync: true });

    let releaseOpen!: () => void;
    const gate = new Promise<void>((resolve) => { releaseOpen = resolve; });
    let openStarted!: () => void;
    const enteredOpen = new Promise<void>((resolve) => { openStarted = resolve; });
    fsMock.onOpen = () => { openStarted(); };
    fsMock.openGate = () => gate;

    let ticks = 0;
    const heartbeat = setInterval(() => { ticks += 1; }, 5);
    try {
      records.writeRoomRecord(cwd, room, true);
      expect(records.getRoomSnapshotFromRecord(cwd)?.entries[0]).toEqual({ kind: 'user', text: 'x'.repeat(1_000_000) });
      await enteredOpen;
      await vi.waitFor(() => { expect(ticks).toBeGreaterThanOrEqual(2); });
      fsMock.openGate = null;
      fsMock.onOpen = null;
      releaseOpen();
      await records.flush(cwd);
      const disk = JSON.parse(readFileSync(records.roomRecordPath(cwd)!, 'utf8')) as { entries: Array<{ text: string }> };
      expect(disk.entries[0]?.text).toHaveLength(1_000_000);
    } finally {
      clearInterval(heartbeat);
      releaseOpen();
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

  it('preserves unrelated background room saves across startRoom and showRoom', async () => {
    const records = new ConversationRecords(() => dir);
    const roomA = makeRoom('room-a', 'initial-a');
    records.startRoom(cwd, roomA, 'claude', undefined, false);

    // Hold the queue open while queueing updates to both roomA (shown) and roomBg (unrelated).
    let releaseOpen!: () => void;
    const gate = new Promise<void>((resolve) => { releaseOpen = resolve; });
    fsMock.openGate = () => gate;

    roomA.entries = [{ kind: 'user', text: 'updated-a' }];
    records.writeRoomRecord(cwd, roomA, true);

    const roomBg = makeRoom('room-bg', 'bg-latest');
    records.writeRoomRecord(cwd, roomBg, false);

    const roomB = makeRoom('room-b', 'started-b');
    records.startRoom(cwd, roomB, 'claude', undefined, false);

    // Queue another unrelated update before switching back to roomA via showRoom.
    roomBg.entries = [{ kind: 'user', text: 'bg-after-start' }];
    records.writeRoomRecord(cwd, roomBg, false);
    records.showRoom(cwd, 'room-a', 'claude');

    fsMock.openGate = null;
    releaseOpen();
    await records.flush(cwd);

    const fresh = new ConversationRecords(() => dir);
    expect(fresh.getRoomSnapshotFromRecord(cwd)).toMatchObject({ id: 'room-a', entries: [{ kind: 'user', text: 'updated-a' }] });
    expect(fresh.getRoomSnapshotFromRecord(cwd, 'room-b')).toMatchObject({ id: 'room-b', entries: [{ kind: 'user', text: 'started-b' }] });
    expect(fresh.getRoomSnapshotFromRecord(cwd, 'room-bg')).toMatchObject({ id: 'room-bg', entries: [{ kind: 'user', text: 'bg-after-start' }] });
  });

  it('serializes handoffs via runSerialized and resumes queued background writes afterward', async () => {
    const records = new ConversationRecords(() => dir);
    const roomA = makeRoom('room-a', 'first');
    records.startRoom(cwd, roomA, 'claude', undefined, false);

    const events: string[] = [];
    let releaseOpen!: () => void;
    const gate = new Promise<void>((resolve) => { releaseOpen = resolve; });
    let openStarted!: () => void;
    const enteredOpen = new Promise<void>((resolve) => { openStarted = resolve; });
    fsMock.onOpen = (filePath) => {
      events.push(`open:${filePath.includes('room-b') ? 'b' : 'other'}`);
      openStarted();
    };
    fsMock.openGate = () => gate;

    roomA.entries = [{ kind: 'user', text: 'in-flight' }];
    records.writeRoomRecord(cwd, roomA, true);
    await enteredOpen;

    const roomBg = makeRoom('room-bg', 'bg-queued');
    const serialized = records.runSerialized(cwd, () => {
      events.push('handoff');
      records.writeRoomRecord(cwd, roomBg, false);
      return 'done';
    });

    // While openGate is still held, runSerialized must not have executed handoff yet.
    await Promise.resolve();
    expect(events).not.toContain('handoff');

    // Release the active write so runSerialized can proceed.
    fsMock.openGate = null;
    fsMock.onOpen = null;
    releaseOpen();
    await expect(serialized).resolves.toBe('done');
    await records.flush(cwd);

    expect(events.indexOf('open:other')).toBeLessThan(events.indexOf('handoff'));
    const fresh = new ConversationRecords(() => dir);
    expect(fresh.getRoomSnapshotFromRecord(cwd, 'room-bg')).toMatchObject({ id: 'room-bg', entries: [{ kind: 'user', text: 'bg-queued' }] });
  });

  it('reconciles shown and pointer targets even when showRoom fails and rolls back during an active write', async () => {
    const records = new ConversationRecords(() => dir);
    const roomA = makeRoom('room-a', 'a-v1');
    records.startRoom(cwd, roomA, 'claude', undefined, false);

    let releaseOpen!: () => void;
    const gate = new Promise<void>((resolve) => { releaseOpen = resolve; });
    let openStarted!: () => void;
    const enteredOpen = new Promise<void>((resolve) => { openStarted = resolve; });
    fsMock.onOpen = () => { openStarted(); };
    fsMock.openGate = () => gate;

    roomA.entries = [{ kind: 'user', text: 'a-v1' }];
    records.writeRoomRecord(cwd, roomA, true);
    await enteredOpen;

    // Queue a newer snapshot for roomA, then fail showRoom on writeRecord so it rolls back to a-v2.
    roomA.entries = [{ kind: 'user', text: 'a-v2' }];
    records.writeRoomRecord(cwd, roomA, true);
    const writeRecordSpy = vi.spyOn(records, 'writeRecord').mockImplementationOnce(() => {
      throw new Error('pointer write failed');
    });
    expect(() => records.showRoom(cwd, 'room-missing', 'claude')).toThrow('pointer write failed');
    writeRecordSpy.mockRestore();

    fsMock.openGate = null;
    fsMock.onOpen = null;
    releaseOpen();
    await records.flush(cwd);

    const fresh = new ConversationRecords(() => dir);
    expect(fresh.getRoomSnapshotFromRecord(cwd)).toMatchObject({
      id: 'room-a',
      entries: [{ kind: 'user', text: 'a-v2' }],
    });
  });
});
