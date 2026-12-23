import { execa } from 'execa';
import type { ParsedRemote } from '../../utils/pr.js';
import { parseUnifiedDiff, plainCommentBody, PullRequestViewError, type PullRequestListItem, type PullRequestView, type CheckState, type PullRequestFile } from '../pull-request-shape.js';

const signIn = 'Sign in to Azure DevOps to see its pull requests: run az login, or set AZURE_DEVOPS_EXT_PAT.';
const refused = 'Azure DevOps refused the sign-in. ' + signIn;
const timeout = 30_000;
/** Azure DevOps' own resource id, for a token from `az login`. */
export const AZURE_DEVOPS_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';

type Runner = (command: string, args: string[], cwd: string, input?: string) => Promise<string | null>;
const run: Runner = async (command, args, cwd, input) => {
  try {
    // On Windows `az` is a .cmd script, which needs a shell; the arguments are fixed words, never the person's input.
    const result = await execa(command, args, { cwd, input, timeout, reject: false, shell: process.platform === 'win32' && command === 'az', env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' } });
    return result.exitCode === 0 ? result.stdout : null;
  } catch { return null; }
};

export function azureUrls(remote: ParsedRemote) {
  const segments = [remote.owner, remote.project, remote.repo];
  if (remote.kind !== 'azure' || segments.some(s => !s || s === '.' || s === '..' || /[\/\\]/.test(s))) throw new PullRequestViewError('Unsupported Azure DevOps remote.');
  const [org, project, repo] = segments.map(s => encodeURIComponent(s!));
  const organization = 'https://dev.azure.com/' + org;
  const root = organization + '/' + project;
  return { organization, root, api: root + '/_apis/git/repositories/' + repo, web: root + '/_git/' + repo };
}

interface AzurePr {
  pullRequestId: number; title: string; status: string; isDraft?: boolean;
  sourceRefName: string; targetRefName: string; mergeStatus?: string; closedDate?: string;
  lastMergeSourceCommit?: { commitId: string }; lastMergeTargetCommit?: { commitId: string };
  repository: { project: { id: string } };
  reviewers?: { vote: number; isRequired?: boolean }[];
}
interface AzureComment { id: number; author?: { displayName?: string }; content?: string; publishedDate?: string; commentType?: string; isDeleted?: boolean }
interface AzureThread {
  id: number; status: string; isDeleted?: boolean; comments: AzureComment[];
  properties?: { CodeReviewThreadType?: unknown };
  threadContext?: { filePath: string; rightFileStart?: { line: number }; leftFileStart?: { line: number } };
  pullRequestThreadContext?: { trackingCriteria?: { origRightFileStart?: unknown; origLeftFileStart?: unknown } };
}
interface Policy { status: string; configuration: { isBlocking?: boolean; type?: { displayName?: string } }; _links?: { web?: { href: string } } }
interface Status { state: string; context?: { genre?: string; name?: string }; targetUrl?: string }
interface Change { item: { path: string }; changeType: string }
const branchName = (ref: string) => ref.replace(/^refs\/heads\//, '');
const basic = (user: string, password: string) => 'Basic ' + Buffer.from(user + ':' + password).toString('base64');

export class AzureClient {
  private token?: { header: string; until: number };
  constructor(private readonly request: typeof fetch = fetch, private readonly runner: Runner = run, private readonly env = process.env) {}

  async authorization(organization: string, cwd: string, repositoryUrl = organization): Promise<string> {
    if (this.env.AZURE_DEVOPS_EXT_PAT) return basic('', this.env.AZURE_DEVOPS_EXT_PAT);
    if (this.token && this.token.until > Date.now()) return this.token.header;
    try {
      const response = await this.runner('az', ['account', 'get-access-token', '--resource', AZURE_DEVOPS_RESOURCE, '-o', 'json'], cwd);
      if (response) {
        const { accessToken, expiresOn, expires_on } = JSON.parse(response);
        if (typeof accessToken === 'string' && accessToken) {
          const header = 'Bearer ' + accessToken;
          this.token = { header, until: (expires_on ? Number(expires_on) * 1000 : Date.parse(expiresOn)) - 60_000 };
          return header;
        }
      }
    } catch { /* Try the credential helper. */ }
    try {
      const credential = await this.runner('git', ['credential', 'fill'], cwd, 'url=' + repositoryUrl + '\n\n');
      const password = credential?.match(/^password=(.+)$/m)?.[1];
      if (password) return basic(credential?.match(/^username=(.*)$/m)?.[1] ?? '', password);
    } catch { /* No credential available. */ }
    throw new PullRequestViewError(signIn, 502);
  }

  private async get<T>(url: string, header: string, version = '7.1'): Promise<T> {
    try {
      const target = new URL(url);
      target.searchParams.set('api-version', version);
      const response = await this.request(target, { headers: { Accept: 'application/json', Authorization: header }, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
      if (response.status >= 500) throw new PullRequestViewError('Azure DevOps did not answer for its pull requests.', 502);
      if ([401, 403, 203].includes(response.status) || response.headers.get('content-type')?.includes('text/html') || response.status >= 300 && response.status < 400) throw new PullRequestViewError(refused, 502);
      if (response.status === 404) throw new PullRequestViewError('Azure DevOps could not find this pull request or repository.', 404);
      if (!response.ok) throw new PullRequestViewError('Azure DevOps did not answer for its pull requests.', 502);
      const body = await response.text();
      if (/^\s*</.test(body)) throw new PullRequestViewError(refused, 502);
      return JSON.parse(body) as T;
    } catch (error) {
      if (error instanceof PullRequestViewError) throw error;
      throw new PullRequestViewError('Azure DevOps did not answer for its pull requests.', 502);
    }
  }

  async list(remote: ParsedRemote, repo: string, cwd: string, branch: string) {
    const urls = azureUrls(remote);
    const header = await this.authorization(urls.organization, cwd, urls.web);
    const query = new URLSearchParams({ 'searchCriteria.sourceRefName': 'refs/heads/' + branch, 'searchCriteria.status': 'all', '$top': '50' });
    const data = await this.get<{ value: AzurePr[] }>(urls.api + '/pullrequests?' + query, header);
    return data.value.filter(pr => pr.sourceRefName === 'refs/heads/' + branch).slice(0, 50).map(pr => mapList(repo, urls.web, pr)).sort((a,b) => Number(b.state === 'OPEN') - Number(a.state === 'OPEN') || b.number - a.number);
  }

  async detail(remote: ParsedRemote, repo: string, cwd: string, number: number, at: Date, remoteName: string, mayFetch: () => Promise<boolean> = async () => true) {
    const urls = azureUrls(remote);
    const header = await this.authorization(urls.organization, cwd, urls.web);
    const endpoint = urls.api + '/pullrequests/' + number;
    const pr = await this.get<AzurePr>(endpoint, header);
    const iterations = await this.get<{ value: { id: number; sourceRefCommit?: { commitId: string } }[] }>(endpoint + '/iterations', header);
    const matching = iterations.value.filter(i => i.sourceRefCommit?.commitId === pr.lastMergeSourceCommit?.commitId);
    const last = Math.max(...(matching.length ? matching : iterations.value).map(i => i.id));
    // Comment lines are placed only when Azure tracked them for the very commit the diff is of.
    const placed = matching.length > 0;
    const threadQuery = Number.isFinite(last) ? '?' + new URLSearchParams({ '$iteration': String(last), '$baseIteration': '0' }) : '';
    const [threads, policies, statuses] = await Promise.all([
      this.get<{ value: AzureThread[] }>(endpoint + '/threads' + threadQuery, header),
      this.get<{ value: Policy[] }>(urls.root + '/_apis/policy/evaluations?' + new URLSearchParams({ artifactId: 'vstfs:///CodeReview/CodeReviewId/' + pr.repository.project.id + '/' + number }), header, '7.1-preview.1'),
      this.get<{ value: Status[] }>(endpoint + '/statuses', header),
    ]);
    const files = await this.localFiles(cwd, pr, remoteName, mayFetch);
    let fallback: Change[] = [];
    if (files === null) {
      // Every page of the last iteration's changes (Azure says where the next starts), at most 20 pages.
      for (let skip = 0, page = 0; Number.isFinite(last) && skip !== undefined && page < 20; page++) {
        const answer = await this.get<{ changeEntries: Change[]; nextSkip?: number }>(endpoint + '/iterations/' + last + '/changes?$top=2000&$skip=' + skip, header);
        fallback.push(...answer.changeEntries);
        if (!answer.nextSkip) break;
        skip = answer.nextSkip;
      }
    }
    // The commits the pull request adds, counted locally when both ends are here (0 when not known).
    const base = pr.lastMergeTargetCommit?.commitId;
    const head = pr.lastMergeSourceCommit?.commitId;
    const counted = files !== null && base && head ? await this.runner('git', ['rev-list', '--count', base + '..' + head], cwd) : null;
    const commits = Number(counted?.trim()) || 0;
    return mapDetail(repo, remote, pr, threads.value, policies.value, statuses.value, files ?? fallback.map(c => ({ path: c.item.path.replace(/^\//, ''), change: c.changeType, additions: 0, deletions: 0 })), at, commits, placed);
  }

  async localFiles(cwd: string, pr: AzurePr, remoteName: string, mayFetch: () => Promise<boolean> = async () => true): Promise<PullRequestFile[] | null> {
    const base = pr.lastMergeTargetCommit?.commitId;
    const head = pr.lastMergeSourceCommit?.commitId;
    if (!base || !head || ![base, head].every(sha => /^[a-f0-9]{40}$/i.test(sha))) return null;
    const missing: string[] = [];
    for (const sha of [base, head]) if (await this.runner('git', ['cat-file', '-e', sha + '^{commit}'], cwd) === null) missing.push(sha);
    // Archived work and read-only references stay as they are: nothing is fetched into them. Asked now, just before.
    if (missing.length && !(await mayFetch().catch(() => false))) return null;
    if (missing.length) await this.runner('git', ['fetch', '--no-tags', '--refmap=', '--', remoteName, ...new Set(missing)], cwd);
    const diff = await this.runner('git', ['diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--no-ext-diff', '--no-textconv', '--no-renames', base + '...' + head, '--'], cwd);
    if (diff === null) return null;
    const stats = await this.runner('git', ['diff', '--no-color', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-renames', base + '...' + head, '--'], cwd);
    const counts = new Map((stats ?? '').split('\0').filter(Boolean).map(row => {
      const [added, deleted, ...path] = row.split('\t');
      return [path.join('\t'), { additions: Number(added) || 0, deletions: Number(deleted) || 0 }] as const;
    }));
    return parseUnifiedDiff(diff).map(file => ({ path: file.path, ...counts.get(file.path) ?? { additions: 0, deletions: 0 }, change: file.from ? 'renamed' : 'modified', diff: file }));
  }
}

export function mapList(repo: string, web: string, pr: AzurePr): PullRequestListItem {
  return { host: 'azure', repo, number: pr.pullRequestId, title: pr.title, state: pr.status === 'completed' ? 'MERGED' : pr.status === 'abandoned' ? 'CLOSED' : 'OPEN', url: web + '/pullrequest/' + pr.pullRequestId };
}

export function checkState(state: string): CheckState {
  switch (state) {
    case 'approved': case 'succeeded': return 'success';
    case 'rejected': case 'failed': case 'error': return 'failure';
    case 'notApplicable': return 'skipped';
    default: return 'pending';
  }
}

export function mapDetail(repo: string, remote: ParsedRemote, pr: AzurePr, rawThreads: AzureThread[], policies: Policy[], statuses: Status[], files: PullRequestFile[], at: Date, commits = 0, placed = true): PullRequestView {
  const list = mapList(repo, azureUrls(remote).web, pr);
  const threads: PullRequestView['threads'] = [];
  const resolutions: Record<string, string> = { fixed: 'Fixed', wontFix: "Won't fix", closed: 'Closed', byDesign: 'By design' };
  for (const thread of rawThreads) {
    if (thread.isDeleted || thread.properties?.CodeReviewThreadType) continue;
    const comments = thread.comments.filter(c => !c.isDeleted && c.commentType !== 'system').map(c => ({
      author: c.author?.displayName ?? 'Unknown', body: plainCommentBody(c.content ?? ''), at: c.publishedDate ?? '',
      url: list.url + '?discussionId=' + thread.id + '#comment-' + c.id,
    }));
    if (!comments.length) continue;
    const context = thread.threadContext;
    const candidate = context?.rightFileStart?.line ?? context?.leftFileStart?.line;
    const line = placed && candidate && candidate > 0 ? candidate : null;
    threads.push({ path: context?.filePath.replace(/^\//, '') ?? '', line, side: context?.leftFileStart && !context.rightFileStart ? 'LEFT' : 'RIGHT', outdated: Boolean(context && line === null), resolved: Boolean(resolutions[thread.status]), resolution: resolutions[thread.status], comments });
  }
  const checks = [
    ...policies.map(p => ({ group: 'Policies', name: p.configuration.type?.displayName ?? 'Policy', state: checkState(p.status), url: p._links?.web?.href })),
    ...statuses.map(s => ({ group: s.context?.genre ?? 'Other', name: s.context?.name ?? 'Status', state: checkState(s.state), url: s.targetUrl })),
  ];
  const reviewers = pr.reviewers ?? [];
  const required = reviewers.filter(r => r.isRequired);
  return { ...list, hostRepo: [remote.owner, remote.project, remote.repo].join('/'), editable: false,
    draft: pr.isDraft === true, head: branchName(pr.sourceRefName), base: branchName(pr.targetRefName), headSha: pr.lastMergeSourceCommit?.commitId ?? '',
    commits, additions: files.reduce((n,f) => n + f.additions, 0), deletions: files.reduce((n,f) => n + f.deletions, 0),
    mergedAt: list.state === 'MERGED' ? pr.closedDate ?? null : null,
    mergeable: pr.mergeStatus === 'succeeded' ? 'MERGEABLE' : pr.mergeStatus === 'conflicts' ? 'CONFLICTING' : 'UNKNOWN',
    // Ready (CLEAN) only when Azure itself says the merge would succeed and no blocking policy holds it.
    mergeState: policies.some(p => p.configuration.isBlocking && ['failure','pending'].includes(checkState(p.status))) ? 'BLOCKED'
      : pr.mergeStatus === 'succeeded' ? 'CLEAN' : 'UNKNOWN',
    // A rejection decides; else every required reviewer approved, or (none required) someone approved.
    reviewDecision: reviewers.some(r => r.vote === -10) ? 'CHANGES_REQUESTED'
      : (required.length > 0 ? required.every(r => r.vote >= 5) : reviewers.some(r => r.vote >= 5)) ? 'APPROVED' : 'REVIEW_REQUIRED',
    mergeMethod: 'merge', files, filesMore: 0, threads, threadsMore: 0, reviews: [], checks, checksMore: 0, at: at.toISOString(),
  };
}

export const azureClient = new AzureClient();

interface AzureListEntry {
  items: PullRequestListItem[];
  at?: number;
  note?: string;
  pending: boolean;
  task?: Promise<void>;
  finished?: number;
}
const azureLists = new Map<string, AzureListEntry>();

export async function readAzureList(repo: { name: string; path: string }, remote: ParsedRemote, branch: string, options: { refresh?: boolean; waitMs?: number }) {
  const key = JSON.stringify([repo.path, remote, branch]);
  let entry = azureLists.get(key);
  if (!entry || (!entry.task && (options.refresh || Date.now() - (entry.finished ?? 0) > 5 * 60_000))) {
    const next: AzureListEntry = { items: entry?.items ?? [], at: entry?.at, pending: true };
    const asked = Date.now();
    next.task = azureClient.list(remote, repo.name, repo.path, branch).then(items => {
      next.items = items;
      next.at = asked;
    }, error => {
      next.note = error instanceof PullRequestViewError ? error.message : 'Azure DevOps did not answer for its pull requests.';
      // Signed out or refused: what was read with the old sign-in is not shown any more. An outage keeps it.
      if (error instanceof PullRequestViewError && (error.message === signIn || error.message === refused)) {
        next.items = [];
        next.at = undefined;
      }
    }).finally(() => { next.pending = false; next.task = undefined; next.finished = Date.now(); });
    azureLists.set(key, next);
    entry = next;
  }
  if (entry.task) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([entry.task, new Promise<void>(resolve => { timer = setTimeout(resolve, options.waitMs ?? 4000); })]);
    clearTimeout(timer);
  }
  return entry;
}

