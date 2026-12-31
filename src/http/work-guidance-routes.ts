import * as path from 'node:path';
import type * as fs from 'node:fs/promises';
import { readPlanningNotes, savePlanningNotes } from '../core/plan/planning-notes.js';
import type { Hono, Context, Handler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { addWorkDocument, getWorkContext, readWorkDocument, updateWorkDocument, updateWorkGuidance } from '../core/plan/work-guidance.js';
import { loadWorkspaceLifecycle, updateLifecyclePlan } from '../core/plan/lifecycle.js';
import {
  DocumentConflictError,
  createRootFolder,
  listRootDocuments,
  moveRootDocument,
  openRootDocumentForStream,
  previewRootDocument,
  uploadRootDocument,
  writeRootDocument,
} from '../core/documents/root-documents.js';
import { buildDocumentCatalog, extractDocumentMetadata } from '../core/documents/document-catalog.js';
import {
  artifactPathKey,
  readArtifactAuthors,
  resolveArtifactAuthorship,
  resolveCleanGitDocAuthor,
  scanSessionArtifactWrites,
  type ArtifactAuthorEntry,
  type CurrentFileStats,
  type RepoScopePath,
} from '../core/documents/artifact-authors.js';
import { recentRepositoryDocuments, searchRepositoryDocuments } from '../core/documents/repository-documents.js';
import { refreshPlanningContext } from '../workspaces/planning-refresh.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import { resolveFeatureRepoPath } from '../utils/feature.js';
import { resolveDocumentRoot } from '../core/workspace/document-scope.js';
import { createFileByteStream } from '../core/documents/workspace-file-stream.js';
import { ArchivedWorkspaceError } from '../core/workspace/archive-guard.js';
import { DOCUMENT_DRAFT_LIMIT, DraftPathError, StaleDocumentDraftError, deleteDocumentDraft, documentDraftInput, documentDraftWriteIds, listDocumentDrafts, saveDocumentDraft } from '../core/documents/document-drafts.js';
import { getErrorCode } from '../utils/errors.js';

/** The workspace-relative folders that hold a repository's checkout. A repository outside the workspace folder has none. */
export async function repositoryScope(root: string): Promise<{ repoFolders: string[]; repos: RepoScopePath[] }> {
  try {
    const feature = await loadFeatureConfig(root);
    if (!feature) return { repoFolders: [], repos: [] };
    const repoFolders: string[] = [];
    const repos: RepoScopePath[] = [];
    for (const repoPath of feature.repos) {
      const resolved = path.resolve(resolveFeatureRepoPath(feature, root, repoPath));
      repos.push({ repoName: path.basename(repoPath), repoPath: resolved });
      const relative = path.relative(root, resolved);
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
        repoFolders.push(relative.split(path.sep).join('/'));
      }
    }
    return { repoFolders, repos };
  } catch {
    // The listing of documents does not depend on the manifest being readable; without it every data file is listed.
    return { repoFolders: [], repos: [] };
  }
}

async function resolveWorkspaceArtifactAuthorship(
  root: string,
  relPath: string,
  options: {
    repo?: string;
    repoRoot?: string;
    content?: string;
    kind?: 'markdown' | 'text' | 'html' | 'pdf' | 'image' | 'video' | 'download';
    currentFile?: CurrentFileStats;
    signal?: AbortSignal;
  },
) {
  const { repos } = await repositoryScope(root);
  const meta = options.content !== undefined && options.kind
    ? extractDocumentMetadata(options.kind, relPath, options.content)
    : undefined;
  const [stored, sessionWrites] = await Promise.all([
    options.repo ? Promise.resolve<Record<string, ArtifactAuthorEntry>>({}) : readArtifactAuthors(root),
    scanSessionArtifactWrites(root, repos, options.signal),
  ]);
  const key = artifactPathKey(relPath);
  const sessionKey = options.repo ? `repo:${options.repo}:${key}` : `ws:${key}`;
  const sessionWrite = sessionWrites.get(sessionKey);
  const gitAuthor = options.repo && options.repoRoot && !meta?.frontmatterAuthor && !meta?.generated && !sessionWrite
    ? await resolveCleanGitDocAuthor(options.repoRoot, relPath, options.signal)
    : undefined;
  return resolveArtifactAuthorship({
    frontmatterAuthor: meta?.frontmatterAuthor,
    generated: meta?.generated,
    storeEntry: options.repo ? undefined : stored[key],
    sessionWrite,
    gitAuthor,
    currentFile: options.currentFile,
  });
}

/** Mounted behind the server's existing local-origin boundary. */
export function registerWorkGuidanceRoutes(app: Hono, resolveWorkspace: (id: string) => Promise<string | null>) {
  const bounded = bodyLimit({ maxSize: 600_000 });
  const handle = (action: (workspacePath: string, c: Context) => Promise<object>): Handler => async (c) => {
    try {
      const root = await resolveWorkspace(z.string().min(1).parse(c.req.param('id')));
      if (!root) return c.json({ error: 'Workspace not found.' }, 404);
      return c.json(await action(root, c));
    } catch (error) {
      if (error instanceof DocumentConflictError) {
        return c.json({
          error: error.message,
          code: error.code,
          currentRevision: error.currentRevision,
          currentContent: error.currentContent,
          currentModifiedAt: error.currentModifiedAt,
        }, 409);
      }
      const message = error instanceof Error ? error.message : String(error);
      if (c.req.path.endsWith('/documents/preview') && getErrorCode(error) === 'ENOENT') {
        return c.json({ error: 'Document not found.' }, 404);
      }
      return c.json({ error: message }, error instanceof z.ZodError ? 400 : /changed.*session|Reload/.test(message) ? 409 : 400);
    }
  };
  app.get('/api/workspace/:id/planning-notes', handle((root) => readPlanningNotes(root)));
  app.get('/api/workspace/:id/documents', handle(async (root, c) => {
    const folder = c.req.query('folder') ?? '';
    const recursive = c.req.query('recursive') === '1';
    const { repoFolders } = await repositoryScope(root);
    return listRootDocuments(root, folder, recursive, { repoFolders });
  }));
  app.get('/api/workspace/:id/documents/catalog', handle(async (root, c) => {
    const { repoFolders, repos } = await repositoryScope(root);
    return buildDocumentCatalog(root, { repoFolders, repos, signal: c.req.raw.signal });
  }));
  app.get('/api/workspace/:id/documents/repo-search', handle((root, c) => {
    c.header('Cache-Control', 'no-store');
    return searchRepositoryDocuments(root, z.string().max(4096).parse(c.req.query('q') ?? ''), c.req.raw.signal);
  }));
  app.get('/api/workspace/:id/documents/repo-recent', handle((root, c) => {
    c.header('Cache-Control', 'no-store');
    return recentRepositoryDocuments(root, c.req.raw.signal);
  }));
  app.get('/api/workspace/:id/documents/preview', handle(async (root, c) => {
    const repo = c.req.query('repo');
    const docRoot = await resolveDocumentRoot(root, repo);
    const { fileStats, ...preview } = await previewRootDocument(docRoot, c.req.query('name') ?? '', { metaOnly: c.req.query('meta') === '1' });
    const title = extractDocumentMetadata(preview.kind, preview.name, preview.content ?? '').title;
    const authorship = await resolveWorkspaceArtifactAuthorship(root, preview.name, {
      repo,
      repoRoot: repo ? docRoot : undefined,
      content: preview.content,
      kind: preview.kind,
      currentFile: fileStats,
      signal: c.req.raw.signal,
    });
    const authorFields = {
      ...(authorship.author ? { author: authorship.author } : {}),
      ...(authorship.updatedBy ? { updatedBy: authorship.updatedBy } : {}),
    };
    if (repo) {
      return {
        ...preview,
        title,
        ...authorFields,
        editable: false,
        readOnlyReason: 'Repository files are read-only here — edit them in the repository.',
      };
    }
    return { ...preview, title, ...authorFields };
  }));
  const documentBodyLimit = bodyLimit({ maxSize: 2_000_000 });
  const draftsPath = '/api/workspace/:id/documents/drafts';
  const draftRoute = (action: (root: string, c: Context) => Promise<Response>): Handler => async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const id = z.string().min(1)
        .regex(/^[^\\:\x00-\x1f\x7f]+$/)
        .refine((value) => value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..'))
        .parse(c.req.param('id'));
      const root = await resolveWorkspace(id);
      if (!root) return c.json({ error: 'Workspace not found.' }, 404);
      return await action(root, c);
    } catch (error) {
      if (error instanceof StaleDocumentDraftError) {
        return c.json({ error: error.message, currentDraftRevision: error.currentDraftRevision, retired: error.retired }, 409);
      }
      if (error instanceof ArchivedWorkspaceError) return c.json({ error: error.message, code: error.code }, 409);
      if (error instanceof DraftPathError || error instanceof z.ZodError) return c.json({ error: error.message }, 400);
      if (error instanceof RangeError) return c.json({ error: error.message }, 413);
      return c.json({ error: 'Local document draft storage is unavailable.' }, 503);
    }
  };
  app.get(draftsPath, draftRoute(async (root, c) => c.json(await listDocumentDrafts(root))));
  app.put(draftsPath, bodyLimit({ maxSize: DOCUMENT_DRAFT_LIMIT }), draftRoute(async (root, c) => {
    const body = await c.req.json().catch(() => undefined);
    return c.json(await saveDocumentDraft(root, documentDraftInput.parse(body)));
  }));
  app.delete(draftsPath, draftRoute(async (root, c) => {
    const { name, expectedDraftRevision, ...ids } = documentDraftWriteIds.extend({
      name: z.string().min(1),
      expectedDraftRevision: z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).optional(),
    }).parse(c.req.query());
    const result = await deleteDocumentDraft(root, name, expectedDraftRevision, ids);
    return c.json(result, result.stale ? 409 : 200);
  }));
  app.put('/api/workspace/:id/documents', documentBodyLimit, handle(async (root, c) => {
    const input = z.object({
      name: z.string().min(1),
      content: z.string(),
      expectedRevision: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
      createOnly: z.boolean().optional(),
    }).parse(await c.req.json());
    const { repos } = await repositoryScope(root);
    const { created: _created, ...written } = await writeRootDocument(root, input.name, input.content, {
      expectedRevision: input.expectedRevision,
      createOnly: input.createOnly,
      authoring: { actor: 'user', repos },
    });
    return written;
  }));
  const uploadBodyLimit = bodyLimit({
    maxSize: 26 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Uploaded file exceeds the 25 MB upload limit.' }, 413),
  });
  app.post('/api/workspace/:id/documents/upload', uploadBodyLimit, handle(async (root, c) => {
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new Error('Expected multipart/form-data upload payload.');
    }
    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string' || typeof fileEntry.arrayBuffer !== 'function') {
      throw new Error('Select a file to upload.');
    }
    const folderRaw = formData.get('folder');
    const nameOverrideRaw = formData.get('name');
    const createOnlyRaw = formData.get('createOnly');
    const folder = typeof folderRaw === 'string' ? folderRaw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
    const nameOverride = typeof nameOverrideRaw === 'string' ? nameOverrideRaw.trim() : '';
    const uploadedName = nameOverride || path.posix.basename(((fileEntry as File).name ?? '').replace(/\\/g, '/'));
    if (!uploadedName) {
      throw new Error('Select a file with a valid filename.');
    }
    const targetName = folder ? `${folder}/${uploadedName}` : uploadedName;
    const createOnly = typeof createOnlyRaw === 'string' ? createOnlyRaw !== '0' && createOnlyRaw !== 'false' : true;
    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const { repos } = await repositoryScope(root);
    const { created: _created, ...uploaded } = await uploadRootDocument(root, targetName, bytes, {
      createOnly,
      authoring: { actor: 'user', repos },
    });
    return uploaded;
  }));
  app.post('/api/workspace/:id/documents/folders', bounded, handle(async (root, c) => {
    const input = z.object({
      folder: z.string().min(1),
    }).parse(await c.req.json());
    return createRootFolder(root, input.folder);
  }));
  app.post('/api/workspace/:id/documents/move', bounded, handle(async (root, c) => {
    const input = z.object({
      from: z.string().min(1),
      to: z.string().min(1),
    }).parse(await c.req.json());
    const { repos } = await repositoryScope(root);
    return moveRootDocument(root, input.from, input.to, { trackAuthor: true, repos });
  }));
  app.get('/api/workspace/:id/documents/file', async (c) => {
    let docHandle: fs.FileHandle | undefined;
    try {
      const root = await resolveWorkspace(c.req.param('id'));
      if (!root) return c.json({ error: 'Workspace not found.' }, 404);
      const download = c.req.query('download') === '1';
      const open = c.req.query('open') === '1';
      const doc = await openRootDocumentForStream(await resolveDocumentRoot(root, c.req.query('repo')), c.req.query('name') ?? '');
      docHandle = doc.handle;
      c.header('Content-Type', doc.mime);
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Cache-Control', 'no-store');
      c.header('Content-Length', String(doc.size));
      if (open) {
        // "Open in browser" renders the document as authored: scripts, remote stylesheets, webfonts
        // and images all work, which is the whole point, since the in-app preview deliberately
        // blocks all of them.
        //
        // The `sandbox` CSP directive without `allow-same-origin` is what keeps this safe. It puts
        // the document on an opaque origin, so it cannot read this app's cookies or localStorage,
        // and it inherits no privileges from being served here. Deliberately absent:
        // `allow-same-origin` (would undo the isolation) and `allow-popups-to-escape-sandbox` (a new
        // tab that is no longer constrained at all).
        //
        // Residual risk, stated plainly: an opaque origin can still *send* cross-origin requests, so
        // this document could issue a blind POST to the local API. CORS stops it reading any
        // response, and the local dashboard has no session to ride, but it is not a hard boundary
        // against a hostile document. Opening one is always an explicit user action on a file the
        // user chose.
        c.header('Content-Security-Policy', [
          'sandbox allow-scripts allow-popups allow-forms allow-modals',
          "default-src * data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
        ].join('; '));
      } else {
        // Default delivery stays locked down: never executes, never renders in the app origin.
        c.header('Content-Security-Policy', "sandbox; default-src 'none'");
      }
      const filename = doc.name.split('/').pop() ?? doc.name;
      // `download=1` always attaches, `open=1` always renders, and otherwise only non-HTML,
      // non-download kinds render in place.
      const inline = !download && (open || (doc.kind !== 'download' && doc.kind !== 'html'));
      c.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename).replace(/'/g, '%27')}`);
      if (doc.size === 0) {
        await docHandle.close().catch(() => {});
        return c.body(new Uint8Array(0));
      }
      const stream = createFileByteStream(doc.handle, 0, doc.size - 1, c.req.raw?.signal);
      return c.body(stream);
    } catch (error) {
      if (docHandle) {
        await docHandle.close().catch(() => {});
      }
      return c.json({ error: error instanceof Error ? error.message : 'Unable to open document.' }, 400);
    }
  });
  app.put('/api/workspace/:id/planning-notes', bounded, handle(async (root, c) => {
    const input = z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/), content: z.string().max(500_000) }).parse(await c.req.json());
    return { ...(await savePlanningNotes(root, input.revision, input.content)), ...(await refreshPlanningContext(root)) };
  }));
  app.get('/api/workspace/:id/work', handle(async (root) => {
    // Only to move an older lifecycle into the plan. The brief shows no branches, so it skips the fleet's git work.
    await loadWorkspaceLifecycle(root, { includeFleet: false });
    return getWorkContext(root);
  }));
  app.put('/api/workspace/:id/work', bounded, handle(async (root, c) => {
    await updateWorkGuidance(root, await c.req.json());
    return { ...(await getWorkContext(root)), ...(await refreshPlanningContext(root)) };
  }));
  app.post('/api/workspace/:id/work/documents', bounded, handle(async (root, c) => {
    const { revision, id, ...input } = await c.req.json<Record<string, unknown>>();
    let authorWarning: string | undefined;
    await addWorkDocument(root, z.number().int().nonnegative().parse(revision), input, {
      id: z.string().uuid().optional().parse(id),
      actor: 'user',
      onAuthorWarning: (warning) => { authorWarning = warning; },
    });
    return {
      ...(await getWorkContext(root)),
      ...(await refreshPlanningContext(root)),
      ...(authorWarning ? { authorWarning } : {}),
    };
  }));
  app.patch('/api/workspace/:id/work/documents/:documentId', bounded, handle(async (root, c) => {
    const { revision, ...input } = await c.req.json<Record<string, unknown>>();
    await updateWorkDocument(root, z.string().uuid().parse(c.req.param('documentId')), z.number().int().nonnegative().parse(revision), input);
    return { ...(await getWorkContext(root)), ...(await refreshPlanningContext(root)) };
  }));
  app.get('/api/workspace/:id/work/documents/:documentId', handle((root, c) => readWorkDocument(root, z.string().uuid().parse(c.req.param('documentId')))));
  app.put('/api/workspace/:id/lifecycle/plan', bounded, handle(async (root, c) => {
    const lifecycle = await updateLifecyclePlan(root, await c.req.json());
    return { lifecycle, ...(await refreshPlanningContext(root)) };
  }));
}
