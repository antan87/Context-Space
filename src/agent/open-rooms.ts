/**
 * The chats that are open in each workspace. Several can be open at once, and their agents go on working; one of them
 * is shown, and that is the one a reader gets who does not say which.
 */
import type { ConversationRoom } from './conversation-room.js';

export class OpenRooms {
  /** In the order they were last shown, so the first is the one looked at longest ago. */
  private readonly byWorkspace = new Map<string, Map<string, ConversationRoom>>();
  private readonly shown = new Map<string, string>();

  /** The shown chat of a workspace, when it is open. */
  get(cwd: string): ConversationRoom | undefined {
    const id = this.shown.get(cwd);
    return id === undefined ? undefined : this.find(cwd, id);
  }

  find(cwd: string, id: string): ConversationRoom | undefined {
    return this.byWorkspace.get(cwd)?.get(id);
  }

  /** Whether this very chat is still open, and not one that was closed and opened again. */
  has(cwd: string, room: ConversationRoom): boolean {
    return this.find(cwd, room.id) === room;
  }

  /** Which chat is shown, also when it is only a saved one; undefined when nothing said so yet. */
  shownId(cwd: string): string | undefined {
    return this.shown.get(cwd);
  }

  of(cwd: string): ConversationRoom[] {
    return [...this.byWorkspace.get(cwd)?.values() ?? []];
  }

  all(): Array<[cwd: string, room: ConversationRoom]> {
    return [...this.byWorkspace].flatMap(([cwd, rooms]) => [...rooms.values()].map((room): [string, ConversationRoom] => [cwd, room]));
  }

  add(cwd: string, room: ConversationRoom): void {
    const rooms = this.byWorkspace.get(cwd) ?? new Map<string, ConversationRoom>();
    this.byWorkspace.set(cwd, rooms);
    rooms.set(room.id, room);
  }

  show(cwd: string, id: string): void {
    this.shown.set(cwd, id);
    const room = this.find(cwd, id);
    if (!room) return;
    this.byWorkspace.get(cwd)!.delete(id);
    this.add(cwd, room);
  }

  remove(cwd: string, room: ConversationRoom): void {
    if (this.has(cwd, room)) this.byWorkspace.get(cwd)!.delete(room.id);
  }

  forget(cwd: string): void {
    this.byWorkspace.delete(cwd);
    this.shown.delete(cwd);
  }
}
