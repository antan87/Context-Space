import { DocumentConflictError, uploadDocument, validateUploadFile } from '../documents/documentMutations.js';

/** Where the files of a new workspace go, inside the workspace. */
export const START_ARTIFACTS_FOLDER = 'artifacts';

/** A file or a link chosen before the workspace exists. Nothing of a file is read until it is uploaded. */
export type StartArtifact =
  | { id: string; name: string; file: File; url?: undefined }
  | { id: string; name: string; url: string; file?: undefined };

export type StartArtifactState = 'waiting' | 'adding' | 'added' | 'failed';
export interface StartArtifactProgress {
  artifact: StartArtifact;
  state: StartArtifactState;
  error?: string;
  /** There was a file of this name already. */
  taken?: boolean;
  /** The id of the note that names it to the AI, and whether that note is there. */
  note?: string;
  told?: boolean;
}

let lastId = 0;
const nextId = () => `start-artifact-${lastId += 1}`;

function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  for (let index = 2; ; index += 1) {
    const candidate = `${name.slice(0, dot)}-${index}${name.slice(dot)}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Adds files to the list. The same file is listed once; another file of the same name gets a number. */
export function withFiles(artifacts: readonly StartArtifact[], files: readonly File[]): { artifacts: StartArtifact[]; problems: string[] } {
  const next = [...artifacts];
  const problems: string[] = [];
  for (const file of files) {
    const valid = validateUploadFile(file);
    if (!valid.ok) {
      problems.push(valid.error);
      continue;
    }
    if (next.some(({ file: other }) => other && other.name === file.name && other.size === file.size && other.lastModified === file.lastModified)) continue;
    const taken = new Set(next.flatMap((artifact) => artifact.file ? [artifact.name.toLowerCase()] : []));
    next.push({ id: nextId(), name: freeName(valid.fileName, taken), file });
  }
  return { artifacts: next, problems };
}

/** The web address a person typed, with https:// when they left it out. Null when it is not one. */
export function parseLink(text: string): string | null {
  const typed = text.trim();
  if (!typed || /\s/.test(typed)) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
    const named = url.hostname.includes('.') || url.hostname === 'localhost';
    return ['http:', 'https:'].includes(url.protocol) && named && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function withLink(artifacts: readonly StartArtifact[], url: string): StartArtifact[] {
  if (artifacts.some((artifact) => artifact.url === url)) return [...artifacts];
  return [...artifacts, { id: nextId(), name: url.replace(/^https?:\/\//, '').replace(/\/$/, ''), url }];
}

/** The page the AI is told to read first: it names the files and links, so it knows they are there. */
export function startArtifactsNote(artifacts: readonly StartArtifact[]): string {
  const files = artifacts.filter((artifact) => artifact.file).map((artifact) => `- ${START_ARTIFACTS_FOLDER}/${artifact.name}`);
  const links = artifacts.flatMap((artifact) => artifact.url ? [`- <${artifact.url}>`] : []);
  return [
    '# Artifacts to start from', '', 'The owner added these when they created this workspace. Read them before you start.', '',
    ...(files.length ? ['## Files', '', 'Paths are inside this workspace.', '', ...files, ''] : []),
    ...(links.length ? ['## Links', '', ...links, ''] : []),
  ].join('\n');
}

export interface StartArtifactsJob {
  workspaceId: string;
  items: StartArtifactProgress[];
  /** Files are up but the page that tells the AI about them is not. */
  noteError?: string;
  running: boolean;
  /** The workspace does not exist yet. */
  creating?: boolean;
  /** The browser has saved it as it is now, so a reload does not lose it. */
  kept?: boolean;
}

export interface StartArtifactsApi {
  upload: (workspaceId: string, file: File, name: string) => Promise<unknown>;
  /** Adding a note with the same id again adds nothing. */
  addNote: (workspaceId: string, id: string, content: string) => Promise<unknown>;
}

/** Where jobs are saved until they are done. */
export interface StartArtifactsKeep {
  save: (job: StartArtifactsJob) => Promise<void>;
  forget: (workspaceId: string) => Promise<void>;
  /** The jobs an earlier page did not finish and no other window works on. */
  load: () => Promise<StartArtifactsJob[]>;
}

/** How long the notice of a finished job stays. */
const DONE_SHOWN_MS = 5000;

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Adds the artifacts of new workspaces in the background. It lives outside the pages, so opening the workspace, or
 * leaving it, does not stop the upload. Files go one at a time: only one is in memory, and the app stays responsive.
 */
export class StartArtifactsStore {
  private jobs: readonly StartArtifactsJob[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly api: StartArtifactsApi;
  private readonly keep: StartArtifactsKeep;

  constructor(api: StartArtifactsApi, keep: StartArtifactsKeep) {
    this.api = api;
    this.keep = keep;
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = () => this.jobs;

  /** Holds the artifacts while the workspace is created. */
  expect(workspaceId: string, artifacts: readonly StartArtifact[]) {
    this.put({ workspaceId, running: true, creating: true, items: artifacts.map((artifact) => ({ artifact, state: 'waiting' })) });
    void this.save(workspaceId);
  }

  /** The workspace was not created, so there is nothing to add them to. */
  drop(workspaceId: string) {
    if (this.job(workspaceId)?.creating) this.remove(workspaceId);
  }

  /** Resolves when every artifact was tried once. A failure stays in the job, with its reason, for `retry`. */
  async add(workspaceId: string, artifacts: readonly StartArtifact[]): Promise<void> {
    const known = this.job(workspaceId);
    if (!artifacts.length || (known?.running && !known.creating)) return;
    this.put({ workspaceId, running: true, items: artifacts.map((artifact) => ({ artifact, state: 'waiting' })) });
    await this.run(workspaceId);
  }

  async retry(workspaceId: string): Promise<void> {
    if (this.job(workspaceId)?.running === false) await this.run(workspaceId);
  }

  /** Takes over what an earlier page did not finish. The caller goes on with the ones that were running. */
  async restore(): Promise<StartArtifactsJob[]> {
    const saved = (await this.keep.load().catch(() => [])).filter((job) => !this.job(job.workspaceId));
    for (const job of saved) this.put({ ...job, kept: true });
    return saved;
  }

  /** Goes on with a restored job where the earlier page was. */
  async resume(workspaceId: string): Promise<void> {
    if (this.job(workspaceId)) await this.run(workspaceId);
  }

  dismiss(workspaceId: string) {
    if (!this.job(workspaceId)?.running) this.remove(workspaceId);
  }

  private put(job: StartArtifactsJob) {
    this.jobs = [...this.jobs.filter((other) => other.workspaceId !== job.workspaceId), job];
    this.emit();
  }

  private remove(workspaceId: string) {
    this.jobs = this.jobs.filter((job) => job.workspaceId !== workspaceId);
    void this.keep.forget(workspaceId).catch(() => {});
    this.emit();
  }

  private job(workspaceId: string) {
    return this.jobs.find((job) => job.workspaceId === workspaceId);
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  private update(workspaceId: string, change: (job: StartArtifactsJob) => StartArtifactsJob) {
    this.jobs = this.jobs.map((job) => job.workspaceId === workspaceId ? change(job) : job);
    this.emit();
  }

  private setItem(workspaceId: string, id: string, now: Omit<StartArtifactProgress, 'artifact'>) {
    this.update(workspaceId, (job) => ({ ...job, items: job.items.map((item) => item.artifact.id === id ? { artifact: item.artifact, ...now } : item) }));
  }

  /** Without room to save it the artifacts are still added; the page then warns before it is closed. */
  private async save(workspaceId: string) {
    const kept = await this.keep.save(this.job(workspaceId)!).then(() => true, () => false);
    if (kept !== Boolean(this.job(workspaceId)?.kept)) this.update(workspaceId, (job) => ({ ...job, kept }));
  }

  private async run(workspaceId: string) {
    this.update(workspaceId, (job) => ({ ...job, running: true, noteError: undefined }));
    for (const { artifact, state, taken: takenBefore } of this.job(workspaceId)!.items) {
      if (state === 'added') continue;
      this.setItem(workspaceId, artifact.id, { state: 'adding', taken: takenBefore });
      // Saved before it is sent, so a page that takes over knows that it may be there.
      await this.save(workspaceId);
      try {
        if (artifact.file) await this.api.upload(workspaceId, artifact.file, artifact.name);
        this.setItem(workspaceId, artifact.id, { state: 'added' });
      } catch (error) {
        // The try before can have saved the file and lost only the answer. A name that was taken then too is another's file.
        const taken = error instanceof DocumentConflictError && error.code === 'ALREADY_EXISTS';
        this.setItem(workspaceId, artifact.id, state !== 'waiting' && taken && !takenBefore ? { state: 'added' } : { state: 'failed', error: message(error), taken });
      }
    }
    const noteError = await this.tell(workspaceId);
    this.update(workspaceId, (job) => ({ ...job, running: false, noteError }));
    const ended = this.job(workspaceId)!;
    if (noteError || ended.items.some((item) => item.state !== 'added')) return this.save(workspaceId);
    // Here and not in the notice, which is not drawn while the person is in another workspace.
    await this.keep.forget(workspaceId).catch(() => {});
    setTimeout(() => { if (this.job(workspaceId) === ended) this.remove(workspaceId); }, DONE_SHOWN_MS);
  }

  /** Tells the AI about what was added since the last note. A note keeps its id and its artifacts until it is known to be there. */
  private async tell(workspaceId: string): Promise<string | undefined> {
    const next = crypto.randomUUID();
    this.update(workspaceId, (job) => ({ ...job, items: job.items.map((item) => item.state === 'added' && !item.note ? { ...item, note: next } : item) }));
    const untold = this.job(workspaceId)!.items.filter((item) => item.note && !item.told);
    if (!untold.length) return undefined;
    await this.save(workspaceId);
    for (const note of new Set(untold.map((item) => item.note!))) {
      try {
        await this.api.addNote(workspaceId, note, startArtifactsNote(untold.filter((item) => item.note === note).map((item) => item.artifact)));
      } catch (error) {
        return message(error);
      }
      this.update(workspaceId, (job) => ({ ...job, items: job.items.map((item) => item.note === note ? { ...item, told: true } : item) }));
    }
    return undefined;
  }
}

export const uploadStartFile: StartArtifactsApi['upload'] = (workspaceId, file, name) =>
  uploadDocument(workspaceId, { file, name, folder: START_ARTIFACTS_FOLDER, createOnly: true });
