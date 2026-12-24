import { createHash } from 'node:crypto';
import { execa } from 'execa';
import type { ParsedRemote } from '../../utils/pr.js';
import {
  parseUnifiedDiff,
  plainCommentBody,
  PullRequestViewError,
  type CheckState,
  type MergeMethod,
  type MergeTarget,
  type PullRequestFile,
  type PullRequestListItem,
  type PullRequestView,
} from '../commits/pull-request-shape.js';

const signIn = 'Sign in to Azure DevOps to see its pull requests: run az login, or set AZURE_DEVOPS_EXT_PAT.';
const refused = 'Azure DevOps refused the sign-in. ' + signIn;
const timeout = 30_000;
/** Azure DevOps' own resource id, for a token from `az login`. */
export const AZURE_DEVOPS_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';
const MERGE_POLL_TIMEOUT_MS = 20_000;
const MERGE_POLL_DELAY_MS = 1_000;

export const MERGE_STRATEGY_POLICY_TYPE = 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab';
export type AzureMergeStrategy = 'noFastForward' | 'squash' | 'rebase' | 'rebaseMerge';

export interface AzurePolicyScope {
  repositoryId?: string | null;
  refName?: string | null;
  matchKind?: string | null;
}

export interface AzurePolicyConfiguration {
  isEnabled?: boolean;
  isDeleted?: boolean;
  isBlocking?: boolean;
  type?: { id?: string };
  settings?: {
    allowNoFastForward?: boolean;
    allowSquash?: boolean;
    allowRebase?: boolean;
    allowRebaseMerge?: boolean;
    useSquashMerge?: boolean;
    scope?: AzurePolicyScope[];
  };
}

interface PollOptions {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollDelayMs?: number;
  pollTimeoutMs?: number;
}

/** Errors of a merge that Azure answered with a refusal: it did not merge. Any other failure may have merged. */
const confirmedRefusals = new WeakSet<object>();
const confirmed = <E extends object>(error: E): E => { confirmedRefusals.add(error); return error; };
type Runner = (command: string, args: string[], cwd: string, input?: string, env?: Record<string, string>) => Promise<string | null>;
const run: Runner = async (command, args, cwd, input, extraEnv) => {
  try {
    // On Windows `az` is a .cmd script, which needs a shell; the arguments are fixed words, never the person's input.
    const result = await execa(command, args, { cwd, input, timeout, reject: false, shell: process.platform === 'win32' && command === 'az', env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '', ...extraEnv } });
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
  sourceRefName: string; targetRefName: string; mergeStatus?: string; mergeFailureMessage?: string; closedDate?: string;
  forkSource?: unknown;
  lastMergeSourceCommit?: { commitId: string }; lastMergeTargetCommit?: { commitId: string };
  completionOptions?: { mergeStrategy?: string };
  repository: { id?: string; defaultBranch?: string; project: { id: string } };
  reviewers?: { vote: number; isRequired?: boolean }[];
}
interface AzureComment { id: number; author?: { id?: string; displayName?: string }; content?: string; publishedDate?: string; commentType?: string; isDeleted?: boolean }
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

function headerSecrets(header: string): string[] {
  const token = header.split(' ')[1];
  if (!token) return [];
  const secrets = [token];
  if (header.startsWith('Basic ')) {
    const decoded = Buffer.from(token, 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    const password = colon >= 0 ? decoded.slice(colon + 1) : decoded;
    if (password) secrets.push(password);
    if (decoded && decoded !== password) secrets.push(decoded);
  }
  return secrets;
}

function containsSecret(text: string, header: string): boolean {
  return headerSecrets(header).some((secret) => secret.length > 0 && text.includes(secret));
}

function needsDefaultBranch(configs: readonly AzurePolicyConfiguration[], repositoryId: string | undefined): boolean {
  return configs.some((config) => {
    if (config.isEnabled !== true || config.isDeleted === true) return false;
    if (config.type?.id?.toLowerCase() !== MERGE_STRATEGY_POLICY_TYPE) return false;
    return (config.settings?.scope ?? []).some((s) => {
      if ((s.matchKind ?? '').toLowerCase() !== 'defaultbranch') return false;
      return !s.repositoryId || (Boolean(repositoryId) && s.repositoryId.toLowerCase() === repositoryId!.toLowerCase());
    });
  });
}

/** Knowing whose comments are whose is an extra: the pull request does not wait long for it. */
const VIEWER_TIMEOUT_MS = 5000;
const VIEWER_RETRY_MS = 10 * 60_000;

export class AzureClient {
  private token?: { header: string; until: number };
  /** Who is signed in, per organization and sign-in (a hash: the sign-in itself is not kept). Reads at once share one answer. */
  private readonly viewers = new Map<string, { signIn: string; until: number; id: Promise<string | undefined> }>();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly pollDelayMs: number;
  private readonly pollTimeoutMs: number;

  constructor(
    private readonly request: typeof fetch = fetch,
    private readonly runner: Runner = run,
    private readonly env = process.env,
    poll: PollOptions = {},
  ) {
    this.sleep = poll.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = poll.now ?? Date.now;
    this.pollDelayMs = poll.pollDelayMs ?? MERGE_POLL_DELAY_MS;
    this.pollTimeoutMs = poll.pollTimeoutMs ?? MERGE_POLL_TIMEOUT_MS;
  }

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

  private async get<T>(url: string, header: string, version = '7.1', timeoutMs = timeout): Promise<T> {
    try {
      const target = new URL(url);
      target.searchParams.set('api-version', version);
      const response = await this.request(target, { headers: { Accept: 'application/json', Authorization: header }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      if (response.status >= 500) throw new PullRequestViewError('Azure DevOps did not answer for its pull requests.', 502);
      if ([401, 403, 203].includes(response.status) || response.headers.get('content-type')?.toLowerCase().includes('text/html') || response.status >= 300 && response.status < 400) throw new PullRequestViewError(refused, 502);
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

  private async patch<T>(url: string, header: string, payload: unknown, version = '7.1'): Promise<T> {
    try {
      const target = new URL(url);
      target.searchParams.set('api-version', version);
      const response = await this.request(target, {
        method: 'PATCH',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: header },
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
      });
      // A server error is an outage, not a refused sign-in; whether it merged anyway is asked afterwards.
      if (response.status >= 500) throw new PullRequestViewError('Azure DevOps did not merge it: it did not answer.', 502);
      if ([401, 403, 203].includes(response.status) || response.headers.get('content-type')?.toLowerCase().includes('text/html') || response.status >= 300 && response.status < 400) throw confirmed(new PullRequestViewError(refused, 502));
      if (response.status === 404) throw confirmed(new PullRequestViewError('Azure DevOps could not find this pull request or repository.', 404));
      const body = await response.text();
      if (/^\s*</.test(body)) throw confirmed(new PullRequestViewError(refused, 502));
      if (!response.ok) {
        let detail = '';
        try {
          const parsed = JSON.parse(body) as { message?: unknown };
          if (typeof parsed.message === 'string') {
            const firstLine = parsed.message.split('\n').find((l) => l.trim())?.trim() ?? '';
            if (firstLine && !containsSecret(firstLine, header)) detail = firstLine.slice(0, 300);
          }
        } catch { /* Non-JSON error body. */ }
        throw confirmed(new PullRequestViewError(detail ? `Azure DevOps did not merge it: ${detail}` : 'Azure DevOps did not merge it.', 502));
      }
      return JSON.parse(body) as T;
    } catch (error) {
      if (error instanceof PullRequestViewError) throw error;
      throw new PullRequestViewError('Azure DevOps did not merge it.', 502);
    }
  }

  /** The repository's merge-strategy policies; null when Azure did not give them (not the same as none). */
  private async mergeStrategyConfigs(root: string, header: string): Promise<AzurePolicyConfiguration[] | null> {
    const query = new URLSearchParams({ policyType: MERGE_STRATEGY_POLICY_TYPE });
    return this.get<{ value?: AzurePolicyConfiguration[] }>(root + '/_apis/policy/configurations?' + query, header)
      .then((data) => (Array.isArray(data?.value) ? data.value : null), () => null);
  }

  /**
   * How Azure will merge into the pull request's target, and whether that was established: `verified` is false when
   * the rules or the default branch they name could not be read. `strategy` is null when the rules allow none.
   */
  private async mergeRule(urls: ReturnType<typeof azureUrls>, header: string, pr: AzurePr): Promise<{ strategy: AzureMergeStrategy | null; verified: boolean }> {
    const configs = await this.mergeStrategyConfigs(urls.root, header);
    if (!configs) return { strategy: 'noFastForward', verified: false };
    const defaultBranch = await this.resolveDefaultBranch(urls.api, header, configs, pr.repository);
    if (defaultBranch === null) return { strategy: 'noFastForward', verified: false };
    return { strategy: chooseAzureMergeStrategy(configs, pr.repository.id, pr.targetRefName, defaultBranch), verified: true };
  }

  private async resolveDefaultBranch(
    repoApiUrl: string,
    header: string,
    configs: readonly AzurePolicyConfiguration[],
    repository: AzurePr['repository'],
  ): Promise<string | undefined | null> {
    if (repository.defaultBranch) return repository.defaultBranch;
    if (!needsDefaultBranch(configs, repository.id)) return undefined;
    // Needed but not given: null, so a policy for the default branch is not silently left out.
    return this.get<{ defaultBranch?: string }>(repoApiUrl, header).then((r) => r.defaultBranch ?? null, () => null);
  }

  /** The signed-in person's id, to know their own comments; undefined when Azure does not say (never an error). */
  private viewer(organization: string, header: string): Promise<string | undefined> {
    const signIn = createHash('sha256').update(header).digest('hex');
    const known = this.viewers.get(organization);
    if (known?.signIn === signIn && known.until > this.now()) return known.id;
    const id = this.get<{ authenticatedUser?: { id?: unknown } }>(organization + '/_apis/connectionData', header, '7.1-preview.1', VIEWER_TIMEOUT_MS)
      .then((answer) => (typeof answer?.authenticatedUser?.id === 'string' && answer.authenticatedUser.id) || undefined, () => undefined);
    const asked = { signIn, until: Infinity, id };
    this.viewers.set(organization, asked);
    // No answer is asked for again, but not at every read.
    void id.then((found) => { if (!found) asked.until = this.now() + VIEWER_RETRY_MS; });
    return id;
  }

  async list(remote: ParsedRemote, repo: string, cwd: string, branch: string) {
    const urls = azureUrls(remote);
    const header = await this.authorization(urls.organization, cwd, urls.web);
    const query = new URLSearchParams({ 'searchCriteria.sourceRefName': 'refs/heads/' + branch, 'searchCriteria.status': 'all', '$top': '50' });
    const data = await this.get<{ value: AzurePr[] }>(urls.api + '/pullrequests?' + query, header);
    return data.value.filter(pr => pr.sourceRefName === 'refs/heads/' + branch).slice(0, 50).map(pr => mapList(repo, urls.web, pr)).sort((a,b) => Number(b.state === 'OPEN') - Number(a.state === 'OPEN') || b.number - a.number);
  }

  async detail(remote: ParsedRemote, repo: string, cwd: string, number: number, at: Date, remoteName: string, mayFetch: () => Promise<boolean> = async () => true, editable = false) {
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
    const [threads, policies, statuses, rule, viewer] = await Promise.all([
      this.get<{ value: AzureThread[] }>(endpoint + '/threads' + threadQuery, header),
      this.get<{ value: Policy[] }>(urls.root + '/_apis/policy/evaluations?' + new URLSearchParams({ artifactId: 'vstfs:///CodeReview/CodeReviewId/' + pr.repository.project.id + '/' + number }), header, '7.1-preview.1'),
      this.get<{ value: Status[] }>(endpoint + '/statuses', header),
      this.mergeRule(urls, header, pr),
      this.viewer(urls.organization, header),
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
    const view = mapDetail(repo, remote, pr, threads.value, policies.value, statuses.value, files ?? fallback.map(c => ({ path: c.item.path.replace(/^\//, ''), change: c.changeType, additions: 0, deletions: 0 })), at, commits, azureStrategyToMethod(rule.strategy ?? 'noFastForward'), editable, placed, viewer);
    // The exact way Azure will merge, carried to the confirmation so a change between rebase kinds is seen too.
    return rule.verified && rule.strategy ? { ...view, azureStrategy: rule.strategy } : view;
  }

  async merge(
    remote: ParsedRemote,
    cwd: string,
    number: number,
    branches: readonly string[],
    hostRepo: string,
    shown: MergeTarget,
    beforeMerge: () => Promise<void>,
    method?: MergeMethod,
    shownStrategy?: AzureMergeStrategy,
  ): Promise<{ merged: true }> {
    if (hostRepo.toLowerCase() !== shown.hostRepo.toLowerCase()) {
      throw new PullRequestViewError(`This repository’s remote is now ${hostRepo}, not ${shown.hostRepo}. Read it again before merging.`);
    }
    const urls = azureUrls(remote);
    const header = await this.authorization(urls.organization, cwd, urls.web);
    const endpoint = urls.api + '/pullrequests/' + number;
    const before = await this.get<AzurePr>(endpoint, header);
    const refusal = azureMergeRefusal(number, branches, hostRepo, shown, before);
    if (refusal) {
      if (before.status !== 'active') forgetAzureList(cwd);
      throw new PullRequestViewError(refusal);
    }
    // The confirmation must have named a strategy read from Azure's rules; without one it stood for no verified way to merge.
    if (!shownStrategy) throw new PullRequestViewError('This confirmation did not say how Azure DevOps would merge. Read it again before merging.');
    const rule = await this.mergeRule(urls, header, before);
    if (!rule.verified) throw new PullRequestViewError('Azure DevOps did not give the repository’s merge rules just now, so nothing was merged. Try again.', 502);
    if (!rule.strategy) throw new PullRequestViewError(`The repository’s merge rules allow no way to merge into ${shown.base}, so nothing was merged. Look on Azure DevOps.`);
    const mergeStrategy = rule.strategy;
    // The confirmation named how it merges: a merge rule changed since then is not followed silently.
    if (shownStrategy !== mergeStrategy || (method && azureStrategyToMethod(mergeStrategy) !== method)) {
      throw new PullRequestViewError(`The repository’s merge rule changed since you looked: it now merges by ${mergeStrategy}. Read it again before merging.`);
    }
    await beforeMerge();

    let mergeError: unknown = null;
    // True when Azure answered the merge with a refusal; false when its answer was lost (the merge may still be running).
    let refusedForSure = false;
    try {
      await this.patch<AzurePr>(endpoint, header, {
        status: 'completed',
        lastMergeSourceCommit: { commitId: shown.headSha },
        completionOptions: { mergeStrategy, deleteSourceBranch: false },
      });
    } catch (error) {
      mergeError = error;
      refusedForSure = confirmedRefusals.has(error as object);
    }
    const unconfirmed = () => new PullRequestViewError(`Azure DevOps has not confirmed the merge of #${number}; it may still be completing it. Look on Azure DevOps.`, 502);

    // Refused, yet Azure is still working on the pull request (someone else's completion, say): both are said.
    const refusedButRunning = () => new PullRequestViewError(`${(mergeError as Error).message} Azure DevOps is still working on #${number}, so it may merge yet. Look on Azure DevOps.`, 502);

    // Whether the last read still had the merge queued.
    let queued = false;

    try {
      const deadline = this.now() + this.pollTimeoutMs;
      while (true) {
        // No read starts after the promised wait, and each read stays within it.
        const left = deadline - this.now();
        if (left <= 0) {
          if (mergeError && refusedForSure) throw refusedButRunning();
          if (mergeError) throw unconfirmed();
          throw new PullRequestViewError(`Azure DevOps took the merge of #${number} but has not finished it yet. Look on Azure DevOps.`, 502);
        }
        const after = await this.get<AzurePr>(endpoint, header, '7.1', Math.min(timeout, left)).catch(() => null);
        if (!after) {
          if (mergeError && refusedForSure) throw queued ? refusedButRunning() : mergeError;
          if (mergeError) throw unconfirmed();
          throw new PullRequestViewError(`Azure DevOps took the merge of #${number}, but did not answer whether it is merged. Look on Azure DevOps.`, 502);
        }
        const outcome = azureMergeOutcome(number, shown, after, mergeStrategy);
        if (after.status === 'completed') {
          if (outcome.kind === 'merged') return { merged: true };
          if (outcome.kind === 'failed') throw new PullRequestViewError(outcome.reason, 502);
        }
        queued = after.mergeStatus === 'queued';
        if (mergeError && refusedForSure && !queued) throw mergeError;
        if (outcome.kind === 'failed') {
          const reason = containsSecret(outcome.reason, header)
            ? `Azure DevOps did not merge #${number}: the merge failed.`
            : outcome.reason;
          throw new PullRequestViewError(reason, 502);
        }
        const remaining = deadline - this.now();
        if (remaining <= 0) {
          if (mergeError && refusedForSure) throw refusedButRunning();
          if (mergeError) throw unconfirmed();
          throw new PullRequestViewError(`Azure DevOps took the merge of #${number} but has not finished it yet. Look on Azure DevOps.`, 502);
        }
        await this.sleep(Math.min(this.pollDelayMs, remaining));
      }
    } finally {
      forgetAzureList(cwd);
    }
  }

  async localFiles(cwd: string, pr: AzurePr, remoteName: string, mayFetch: () => Promise<boolean> = async () => true): Promise<PullRequestFile[] | null> {
    const base = pr.lastMergeTargetCommit?.commitId;
    const head = pr.lastMergeSourceCommit?.commitId;
    if (!base || !head || ![base, head].every(sha => /^[a-f0-9]{40}$/i.test(sha))) return null;
    // A checkout that may not be fetched into must not be written by git's own on-demand downloads either (a partial
    // clone downloads missing objects while reading a diff): those reads run with lazy fetching off.
    const noLazy = { GIT_NO_LAZY_FETCH: '1' };
    const missing: string[] = [];
    for (const sha of [base, head]) if (await this.runner('git', ['cat-file', '-e', sha + '^{commit}'], cwd, undefined, noLazy) === null) missing.push(sha);
    // Archived work and read-only references stay as they are: nothing is fetched into them. Asked now, just before the
    // fetch and the diff reads, so work archived meanwhile is not written to by either.
    const allowed = await mayFetch().catch(() => false);
    if (missing.length && !allowed) return null;
    const readOnly = allowed ? undefined : noLazy;
    if (missing.length) await this.runner('git', ['fetch', '--no-tags', '--refmap=', '--', remoteName, ...new Set(missing)], cwd);
    const diff = await this.runner('git', ['diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--no-ext-diff', '--no-textconv', '--no-renames', base + '...' + head, '--'], cwd, undefined, readOnly);
    if (diff === null) return null;
    const stats = await this.runner('git', ['diff', '--no-color', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-renames', base + '...' + head, '--'], cwd, undefined, readOnly);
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

function scopeMatches(scope: AzurePolicyScope, repositoryId: string | undefined, targetRefName: string, defaultBranch?: string): boolean {
  if (scope.repositoryId) {
    if (!repositoryId || scope.repositoryId.toLowerCase() !== repositoryId.toLowerCase()) return false;
  }
  const kind = (scope.matchKind ?? 'exact').toLowerCase();
  if (kind === 'defaultbranch') return Boolean(defaultBranch && targetRefName === defaultBranch);
  if (!scope.refName) return true;
  if (kind === 'prefix') {
    const prefix = scope.refName.endsWith('/') ? scope.refName : scope.refName + '/';
    return targetRefName === scope.refName || targetRefName.startsWith(prefix);
  }
  return targetRefName === scope.refName;
}

export function chooseAzureMergeStrategy(
  configs: readonly AzurePolicyConfiguration[],
  repositoryId: string | undefined,
  targetRefName: string,
  defaultBranch?: string,
): AzureMergeStrategy | null {
  const allowed: Record<AzureMergeStrategy, boolean> = {
    noFastForward: true,
    squash: true,
    rebase: true,
    rebaseMerge: true,
  };
  for (const config of configs) {
    if (config.isEnabled !== true || config.isDeleted === true) continue;
    if (config.type?.id?.toLowerCase() !== MERGE_STRATEGY_POLICY_TYPE) continue;
    const settings = config.settings;
    const scopes = settings?.scope ?? [];
    if (!scopes.some((s) => scopeMatches(s, repositoryId, targetRefName, defaultBranch))) continue;
    const hasExplicit = [settings?.allowNoFastForward, settings?.allowSquash, settings?.allowRebase, settings?.allowRebaseMerge]
      .some((v) => typeof v === 'boolean');
    if (hasExplicit) {
      allowed.noFastForward &&= settings?.allowNoFastForward === true;
      allowed.squash &&= settings?.allowSquash === true;
      allowed.rebase &&= settings?.allowRebase === true;
      allowed.rebaseMerge &&= settings?.allowRebaseMerge === true;
    } else if (settings?.useSquashMerge === true) {
      allowed.noFastForward = false;
      allowed.rebase = false;
      allowed.rebaseMerge = false;
    } else if (settings?.useSquashMerge === false) {
      allowed.squash = false;
      allowed.rebase = false;
      allowed.rebaseMerge = false;
    }
  }
  // None allowed: null, so Merge now refuses instead of guessing.
  return (['noFastForward', 'squash', 'rebase', 'rebaseMerge'] as const).find((s) => allowed[s]) ?? null;
}

export function azureStrategyToMethod(strategy: AzureMergeStrategy): MergeMethod {
  return strategy === 'squash' ? 'squash' : strategy === 'rebase' || strategy === 'rebaseMerge' ? 'rebase' : 'merge';
}

export function azureMergeRefusal(
  number: number,
  branches: readonly string[],
  hostRepo: string,
  shown: MergeTarget,
  pr: AzurePr | null,
): string | null {
  if (hostRepo.toLowerCase() !== shown.hostRepo.toLowerCase()) {
    return `This repository’s remote is now ${hostRepo}, not ${shown.hostRepo}. Read it again before merging.`;
  }
  if (!pr) return `${hostRepo} has no pull request #${number}.`;
  if (pr.status !== 'active') {
    const state = pr.status === 'completed' ? 'merged' : pr.status;
    return `#${number} is ${state} already.`;
  }
  if (pr.isDraft === true) return `#${number} is a draft, so it cannot be merged yet.`;
  if (pr.forkSource || !branches.some((branch) => pr.sourceRefName === `refs/heads/${branch}`)) {
    return `#${number} is not a pull request of this work’s branch, so it is not merged from here.`;
  }
  if (pr.targetRefName !== `refs/heads/${shown.base}`) {
    return `#${number} now goes into ${branchName(pr.targetRefName)}, not ${shown.base}. Read it again before merging.`;
  }
  if (pr.lastMergeSourceCommit?.commitId?.toLowerCase() !== shown.headSha.toLowerCase()) {
    return `#${number} has new commits since you looked. Read it again before merging.`;
  }
  return null;
}

export type AzureMergeOutcome =
  | { kind: 'merged' }
  | { kind: 'pending' }
  | { kind: 'failed'; reason: string };

export function azureMergeOutcome(number: number, shown: MergeTarget, pr: AzurePr, strategy?: AzureMergeStrategy): AzureMergeOutcome {
  if (pr.status === 'completed') {
    if (pr.lastMergeSourceCommit?.commitId?.toLowerCase() !== shown.headSha.toLowerCase()) {
      return { kind: 'failed', reason: `#${number} was merged on Azure DevOps with newer commits than the ones you saw, not from here. Look on Azure DevOps.` };
    }
    if (pr.targetRefName !== `refs/heads/${shown.base}`) {
      return { kind: 'failed', reason: `#${number} was merged into ${branchName(pr.targetRefName)}, not ${shown.base}: its target changed just before. Look on Azure DevOps.` };
    }
    // Merged, but not the way that was confirmed (someone else completed it): said so, not reported as this merge.
    const used = pr.completionOptions?.mergeStrategy;
    if (strategy && used && used !== strategy) {
      return { kind: 'failed', reason: `#${number} was merged on Azure DevOps by ${used}, not by ${strategy} as you confirmed: not from here. Look on Azure DevOps.` };
    }
    return { kind: 'merged' };
  }
  if (pr.status === 'abandoned') {
    return { kind: 'failed', reason: `#${number} was abandoned on Azure DevOps instead of merging. Look on Azure DevOps.` };
  }
  if (pr.mergeStatus === 'conflicts') {
    return { kind: 'failed', reason: `Azure DevOps did not merge #${number}: it has merge conflicts with ${shown.base}.` };
  }
  if (pr.mergeStatus === 'rejectedByPolicy') {
    return { kind: 'failed', reason: `Azure DevOps did not merge #${number}: a branch policy rejected it.` };
  }
  if (pr.mergeStatus === 'failure') {
    const why = pr.mergeFailureMessage?.split('\n').find((l) => l.trim())?.trim();
    return { kind: 'failed', reason: why ? `Azure DevOps did not merge #${number}: ${why}` : `Azure DevOps did not merge #${number}: the merge failed.` };
  }
  return { kind: 'pending' };
}

export function mapDetail(repo: string, remote: ParsedRemote, pr: AzurePr, rawThreads: AzureThread[], policies: Policy[], statuses: Status[], files: PullRequestFile[], at: Date, commits = 0, mergeMethod: MergeMethod = 'merge', editable = false, placed = true, viewer?: string): PullRequestView {
  const list = mapList(repo, azureUrls(remote).web, pr);
  const threads: PullRequestView['threads'] = [];
  const resolutions: Record<string, string> = { fixed: 'Fixed', wontFix: "Won't fix", closed: 'Closed', byDesign: 'By design' };
  for (const thread of rawThreads) {
    if (thread.isDeleted || thread.properties?.CodeReviewThreadType) continue;
    const comments = thread.comments.filter(c => !c.isDeleted && c.commentType !== 'system').map(c => ({
      author: c.author?.displayName ?? 'Unknown', body: plainCommentBody(c.content ?? ''), at: c.publishedDate ?? '',
      url: list.url + '?discussionId=' + thread.id + '#comment-' + c.id,
      ...(viewer && c.author?.id?.toLowerCase() === viewer.toLowerCase() ? { mine: true } : {}),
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
  return { ...list, hostRepo: [remote.owner, remote.project, remote.repo].join('/'), editable,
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
    mergeMethod, files, filesMore: 0, threads, threadsMore: 0, reviews: [], checks, checksMore: 0, at: at.toISOString(),
  };
}

export const azureClient = new AzureClient();

interface AzureListEntry {
  repoPath: string;
  items: PullRequestListItem[];
  at?: number;
  note?: string;
  pending: boolean;
  task?: Promise<void>;
  finished?: number;
}
const azureLists = new Map<string, AzureListEntry>();

export function forgetAzureList(repoPath: string): void {
  for (const [key, entry] of azureLists) {
    if (entry.repoPath === repoPath) azureLists.delete(key);
  }
}

export async function readAzureList(repo: { name: string; path: string }, remote: ParsedRemote, branch: string, options: { refresh?: boolean; waitMs?: number }) {
  const key = JSON.stringify([repo.path, remote, branch]);
  let entry = azureLists.get(key);
  if (!entry || (!entry.task && (options.refresh || Date.now() - (entry.finished ?? 0) > 5 * 60_000))) {
    const next: AzureListEntry = { repoPath: repo.path, items: entry?.items ?? [], at: entry?.at, pending: true };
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

