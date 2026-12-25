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
}

export interface StartArtifactsApi {
  upload: (workspaceId: string, file: File, name: string) => Promise<unknown>;
  addNote: (workspaceId: string, content: string) => Promise<unknown>;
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
  private readonly noted = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();
  private readonly api: StartArtifactsApi;

  constructor(api: StartArtifactsApi) {
    this.api = api;
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = () => this.jobs;

  /** Holds the artifacts while the workspace is created, so the page can warn before it is closed. */
  expect(workspaceId: string, artifacts: readonly StartArtifact[]) {
    this.put({ workspaceId, running: true, creating: true, items: artifacts.map((artifact) => ({ artifact, state: 'waiting' })) });
  }

  /** The workspace was not created, so there is nothing to add them to. */
  drop(workspaceId: string) {
    if (this.job(workspaceId)?.creating) this.remove(workspaceId);
  }

  /** Resolves when every artifact was tried once. A failure stays in the job, with its reason, for `retry`. */
  async add(workspaceId: string, artifacts: readonly StartArtifact[]): Promise<void> {
    const known = this.job(workspaceId);
    if (!artifacts.length || (known?.running && !known.creating)) return;
    this.noted.set(workspaceId, new Set());
    this.put({ workspaceId, running: true, items: artifacts.map((artifact) => ({ artifact, state: 'waiting' })) });
    await this.run(workspaceId, false);
  }

  async retry(workspaceId: string): Promise<void> {
    if (this.job(workspaceId)?.running === false) await this.run(workspaceId, true);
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
    this.noted.delete(workspaceId);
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

  private async run(workspaceId: string, again: boolean) {
    this.update(workspaceId, (job) => ({ ...job, running: true, noteError: undefined }));
    for (const { artifact, state, taken: takenBefore } of this.job(workspaceId)!.items) {
      if (state === 'added') continue;
      this.setItem(workspaceId, artifact.id, { state: 'adding' });
      try {
        if (artifact.file) await this.api.upload(workspaceId, artifact.file, artifact.name);
        this.setItem(workspaceId, artifact.id, { state: 'added' });
      } catch (error) {
        // The try before can have saved the file and lost only the answer. A name that was taken then too is another's file.
        const taken = error instanceof DocumentConflictError && error.code === 'ALREADY_EXISTS';
        this.setItem(workspaceId, artifact.id, again && taken && !takenBefore ? { state: 'added' } : { state: 'failed', error: message(error), taken });
      }
    }
    const noted = this.noted.get(workspaceId)!;
    const added = this.job(workspaceId)!.items.flatMap(({ artifact, state }) => state === 'added' && !noted.has(artifact.id) ? [artifact] : []);
    let noteError: string | undefined;
    if (added.length) {
      try {
        await this.api.addNote(workspaceId, startArtifactsNote(added));
        for (const artifact of added) noted.add(artifact.id);
      } catch (error) {
        noteError = message(error);
      }
    }
    this.update(workspaceId, (job) => ({ ...job, running: false, noteError }));
    const ended = this.job(workspaceId)!;
    // Here and not in the notice, which is not drawn while the person is in another workspace.
    if (!noteError && ended.items.every((item) => item.state === 'added')) setTimeout(() => { if (this.job(workspaceId) === ended) this.remove(workspaceId); }, DONE_SHOWN_MS);
  }
}

export const uploadStartFile: StartArtifactsApi['upload'] = (workspaceId, file, name) =>
  uploadDocument(workspaceId, { file, name, folder: START_ARTIFACTS_FOLDER, createOnly: true });
