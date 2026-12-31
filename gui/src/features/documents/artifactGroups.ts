import { artifactTitle, isAiArtifact, isSkillCopy } from './artifactFiles.js';
import { artifactActorName } from './artifactAuthor.js';
import { searchCatalog, type DocumentCatalog, type DocumentCatalogItem } from './documentsCatalog.js';
import { documentRowKey, type DocumentRow, type RepositoryDocumentRow } from './repositoryDocuments.js';

export const WRITTEN_ARTIFACTS = 'Written for this work';
export const REPO_ARTIFACTS = 'Docs in the repos';
export const AI_ARTIFACTS = 'For the AI';
export const REPO_ARTIFACTS_HINT = 'changed lately';

export type ArtifactRow = DocumentRow & { repoPath?: string; claudePath?: string };

const timestamp = (item: DocumentCatalogItem) => Date.parse(item.modifiedAt) || 0;
const newestFirst = (left: ArtifactRow, right: ArtifactRow) =>
  timestamp(right) - timestamp(left) || left.path.localeCompare(right.path) || (left.repo ?? '').localeCompare(right.repo ?? '');

function unique<T extends DocumentRow>(items: readonly T[]): T[] {
  return [...new Map(items.map(item => [documentRowKey(item), item])).values()];
}

/** Assistant copies with the same path inside their skills folder represent one search result per origin. */
export function dedupeSkillResults<T extends ArtifactRow>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter(item => {
    if (!isSkillCopy(item.path)) return true;
    const relative = item.path.replace(/\\/g, '/').replace(/^\.\//, '').split('/').slice(2).join('/');
    const key = documentRowKey({ repo: item.repo, path: relative });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Shared merge rule for `AGENTS.md` + `CLAUDE.md` across Artifacts cards, Jump to, and Reader:
 * only show a merged author when both files establish the same author, and take `modifiedAt`
 * and `updatedBy` from the newer revision so editor and timestamp always match.
 */
export function mergeAiInstructionsAuthorship(
  agents: { author?: string; updatedBy?: string; modifiedAt?: string },
  claude: { author?: string; updatedBy?: string; modifiedAt?: string },
): { author?: string; updatedBy?: string; modifiedAt?: string } {
  const agentsTs = agents.modifiedAt ? (Date.parse(agents.modifiedAt) || 0) : 0;
  const claudeTs = claude.modifiedAt ? (Date.parse(claude.modifiedAt) || 0) : 0;
  const newer = claudeTs > agentsTs ? claude : agents;
  const agentsAuthor = artifactActorName(agents.author)?.toLowerCase();
  const claudeAuthor = artifactActorName(claude.author)?.toLowerCase();
  if (!agentsAuthor || agentsAuthor !== claudeAuthor) {
    return { modifiedAt: newer.modifiedAt };
  }
  return {
    author: agents.author,
    updatedBy: newer.updatedBy,
    modifiedAt: newer.modifiedAt,
  };
}

export function workspaceArtifactRows(items: readonly DocumentCatalogItem[], names: readonly (string | undefined)[]): ArtifactRow[] {
  const available = unique(items).filter(item => !isSkillCopy(item.path));
  const agents = available.find(item => item.path.toLowerCase() === 'agents.md');
  const claude = available.find(item => item.path.toLowerCase() === 'claude.md');
  return available.flatMap(item => {
    if (item === claude && agents) return [];
    const row: ArtifactRow = { ...item, title: artifactTitle(item.path, item.title, names) };
    if (item === agents && claude) {
      row.claudePath = claude.path;
      const merged = mergeAiInstructionsAuthorship(item, claude);
      if (merged.modifiedAt) row.modifiedAt = merged.modifiedAt;
      if (merged.author) row.author = merged.author;
      else delete row.author;
      if (merged.updatedBy) row.updatedBy = merged.updatedBy;
      else delete row.updatedBy;
    }
    return [row];
  });
}

export function groupArtifacts(
  catalog: Pick<DocumentCatalog, 'items' | 'folders'> | undefined,
  repository: readonly RepositoryDocumentRow[],
  names: readonly (string | undefined)[],
  options: { workspaceMatches?: ReadonlySet<string>; includeEvidence?: boolean; includeParts?: boolean; searching?: boolean } = {},
) {
  const all = workspaceArtifactRows(catalog?.items ?? [], names).filter(item =>
    (options.includeEvidence || !item.evidence)
    && (!options.workspaceMatches || options.workspaceMatches.has(item.path)
      || (item.claudePath && options.workspaceMatches.has(item.claudePath))),
  );
  // A search finds the parts of a page or an app too, and a folder's count has them: nothing is out of reach.
  const files = options.includeParts || options.searching ? all : all.filter(item => !item.partOf);
  const repos = unique(repository).filter(item => !isSkillCopy(item.path)).map(item => ({
    ...item, title: artifactTitle(item.path, item.title, names, true),
  }));
  const written = files.filter(item => !isAiArtifact(item.path)).sort(newestFirst);
  const recent = repos.filter(item => !isAiArtifact(item.path, true)).sort(newestFirst);
  const ai = [...files.filter(item => isAiArtifact(item.path)), ...repos.filter(item => isAiArtifact(item.path, true))]
    .sort((a, b) => aiOrder(a.title) - aiOrder(b.title) || newestFirst(a, b));
  const skillResults = options.searching ? dedupeSkillResults([
    ...(catalog?.items ?? []).filter(item =>
      isSkillCopy(item.path) && options.workspaceMatches?.has(item.path) && (options.includeEvidence || !item.evidence),
    ),
    ...repository.filter(item => isSkillCopy(item.path)),
  ].map(item => ({ ...item, title: artifactTitle(item.path, item.title, names, Boolean('repo' in item && item.repo)) }))) : [];
  const folderCounts = new Map<string, number>();
  for (const item of all) {
    if (isAiArtifact(item.path)) continue;
    for (let folder = item.folder; folder; folder = folder.split('/').slice(0, -1).join('/')) {
      folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1);
    }
  }
  const repoCounts = new Map<string, number>();
  for (const { repo } of recent) repoCounts.set(repo, (repoCounts.get(repo) ?? 0) + 1);
  return { written, recent, ai, skillResults, total: written.length + recent.length, folderCounts, repoCounts };
}

export function searchArtifactGroups(
  catalog: DocumentCatalog | undefined,
  repository: readonly RepositoryDocumentRow[],
  names: readonly (string | undefined)[],
  term: string,
  includeEvidence = false,
) {
  const workspaceMatches = catalog && new Set(searchCatalog({
    ...catalog,
    items: catalog.items.map(item => {
      const label = artifactTitle(item.path, item.title, names);
      // Generated headings can contain words from the work that are absent from the short display label.
      const title = isAiArtifact(item.path) ? `${label}\n${item.title}` : label;
      return { ...item, title };
    }),
  }, term, { includeEvidence }).map(item => item.path));
  return groupArtifacts(catalog, repository, names, { workspaceMatches, includeEvidence, searching: true });
}

function aiOrder(title: string) {
  return title === 'Plan' ? 0 : title === 'Knowledge' ? 1 : title === 'AI instructions' ? 2 : 3;
}

/** How many pictures and files are only a part of each document, by its path. */
export function partCounts(items: readonly DocumentCatalogItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { partOf, evidence } of items) if (partOf && !evidence) counts.set(partOf, (counts.get(partOf) ?? 0) + 1);
  return counts;
}

export function artifactDescription(item: ArtifactRow): string {
  if (isAiArtifact(item.path, Boolean(item.repo))) {
    switch (item.title) {
      case 'Plan': return 'The checkpoints and steps of this work. You also see it on the Board.';
      case 'Knowledge': return 'Decisions and pitfalls the AI recorded, so the next session does not repeat them.';
      case 'AI instructions': return item.claudePath
        ? 'Two files: what every AI is told when it starts here, plus extra lines for Claude Code.'
        : 'What every AI is told when it starts here.';
    }
  }
  return (item.firstLine ?? item.excerpt ?? '').split(/\r?\n/, 1)[0] ?? '';
}

/** A card description split into text and inline code. A backtick left without its pair (a cut-off line) is dropped. */
export function descriptionParts(description: string): { text: string; code: boolean }[] {
  return description.split(/`([^`]+)`/).map((text, index) => (
    index % 2 ? { text, code: true } : { text: text.replace(/`/g, ''), code: false }
  )).filter(part => part.text);
}

export function withClaudeInstructions(agents: string, claude: string): string {
  // Drops whole lines only: the generated one-line marker and the AGENTS.md import. Every other line, comments included, stays.
  const generated = /^\s*<!--.*(?:auto-generated from AGENTS\.md|generated by ContextSpace).*-->\s*$/i;
  const extra = claude.split(/\r?\n/).filter(line => !generated.test(line) && !/^\s*@(?:\.\/)?AGENTS\.md\s*$/i.test(line))
    .join('\n').trim().replace(/^## Claude Code\s*\n/i, '').trim();
  return `${agents.trimEnd()}\n\n## Also for Claude Code${extra ? `\n\n${extra}` : ''}\n`;
}
