import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as azure from './azure-devops.js';
import { AzureClient, azureUrls, mapList, mapDetail, azureClient, readAzureList, AZURE_DEVOPS_RESOURCE } from './azure-devops.js';
import { PullRequestViewError } from '../commits/pull-request-view.js';
import { parseRemoteUrl } from '../../utils/pr.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL('./__fixtures__/azure/' + name + '.json', import.meta.url), 'utf8'));
const remote = parseRemoteUrl('git@ssh.dev.azure.com:v3/org/project/repo')!;
const pr = fixture('pr');
const now = new Date('2026-12-21');
const fakeFetch = vi.fn<typeof fetch>();
const cwd = '/unused';

describe('Azure DevOps', () => {
  it('normalizes remote variants to the same API', () => {
    for (const url of ['https://dev.azure.com/org/project/_git/repo', 'https://org.visualstudio.com/project/_git/repo', 'git@ssh.dev.azure.com:v3/org/project/repo']) {
      expect(azureUrls(parseRemoteUrl(url)!).api).toBe('https://dev.azure.com/org/project/_apis/git/repositories/repo');
    }
  });
  it('prefers PAT, then cached az, then git credentials', async () => {
    const runner = vi.fn().mockResolvedValueOnce(JSON.stringify({ accessToken: 'azure-token', expires_on: Date.now()/1000 + 300 })).mockResolvedValueOnce(null).mockResolvedValueOnce('username=user\npassword=pw');
    const org = azureUrls(remote).organization;
    expect(await new AzureClient(fakeFetch, runner, { AZURE_DEVOPS_EXT_PAT: 'pat' }).authorization(org, cwd)).toBe('Basic OnBhdA==');
    expect(runner).not.toHaveBeenCalled();
    const cli = new AzureClient(fakeFetch, runner, {});
    expect(await cli.authorization(org, cwd)).toBe('Bearer azure-token');
    expect(await cli.authorization(org, cwd)).toBe('Bearer azure-token');
    expect(runner).toHaveBeenCalledTimes(1);
    expect(await new AzureClient(fakeFetch, runner, {}).authorization(org, cwd)).toBe('Basic dXNlcjpwdw==');
    expect(runner.mock.calls[2][1]).toEqual(['credential', 'fill']);
  });
  it('reports absent credentials and hides response secrets', async () => {
    await expect(new AzureClient(fakeFetch, vi.fn().mockRejectedValue(new Error('secret')), {}).authorization(azureUrls(remote).organization,cwd)).rejects.toThrow('Sign in to Azure DevOps');
    const client = new AzureClient(vi.fn().mockRejectedValue(new Error('secret')), vi.fn(), {AZURE_DEVOPS_EXT_PAT:'secret'});
    await expect(client.list(remote,'repo',cwd,'feature')).rejects.toThrow('Azure DevOps did not answer');
  });
  it.each([401, 403, 203, 302])('treats HTTP %s as refused sign-in without following redirects', async status => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('secret', { status }));
    const client = new AzureClient(request, vi.fn(), {AZURE_DEVOPS_EXT_PAT:'secret'});
    await expect(client.list(remote,'repo',cwd,'feature')).rejects.toThrow('Azure DevOps refused the sign-in');
    expect(request.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it('bounds the list and coalesces a pending request', async () => {
    let finish!: (items: ReturnType<typeof mapList>[]) => void;
    const spy = vi.spyOn(azureClient, 'list').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    try {
      const repo = { name: 'repo', path: '/mock/pending' };
      const pending = await readAzureList(repo, remote, 'feature', {waitMs: 0});
      expect(pending.pending).toBe(true);
      const item = mapList('repo', azureUrls(remote).web, pr);
      finish([item]);
      expect(await readAzureList(repo, remote, 'feature', {waitMs: 100})).toMatchObject({pending:false,items:[item]});
      expect(spy).toHaveBeenCalledOnce();
    } finally { spy.mockRestore(); }
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({value:Array.from({length:51},(_,index)=>({...pr,pullRequestId:index+1}))}));
    const items = await new AzureClient(request, vi.fn(), {AZURE_DEVOPS_EXT_PAT:'secret'}).list(remote,'repo',cwd,'feature');
    expect(items).toHaveLength(50);
    expect(new URL(String(request.mock.calls[0][0])).searchParams.get('searchCriteria.sourceRefName')).toBe('refs/heads/feature');
  });

  it('maps PR states, comments and policies', () => {
    expect(mapList('repo', azureUrls(remote).web, {...pr,status:'completed'}).state).toBe('MERGED');
    expect(mapList('repo', azureUrls(remote).web, {...pr,status:'abandoned'}).state).toBe('CLOSED');
    const detail = mapDetail('repo', remote, pr, fixture('threads').value, fixture('policies').value, fixture('statuses').value, [], now);
    expect(detail).toMatchObject({host:'azure', state:'OPEN', mergeState:'BLOCKED', mergeable:'CONFLICTING', reviewDecision:'CHANGES_REQUESTED'});
    expect(detail.threads.map(t => [t.line,t.side,t.resolution,t.comments.length])).toEqual([[1,'RIGHT',undefined,1],[1,'LEFT',"Won't fix",1],[null,'RIGHT',undefined,1],[null,'RIGHT',undefined,1]]);
    expect(detail.threads[3].path).toBe('');
    expect(detail.checks.map(c=>c.state)).toEqual(['failure','pending']);
    expect(new Set(detail.threads.flatMap(t=>t.comments).map(c=>c.url)).size).toBe(4);
  });
  it('marks the signed-in person’s own comments, asks who that is once, and does without when Azure does not say', async () => {
    const thread = { id: 1, status: 'active', comments: [
      { id: 1, author: { id: 'someone', displayName: 'Same Name' }, content: 'Check this' },
      { id: 2, author: { id: 'ME-1', displayName: 'Same Name' }, content: 'Done' },
    ] };
    const answers = (viewer: () => Response) => vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url).split('?')[0];
      if (path === 'https://dev.azure.com/org/_apis/connectionData') return viewer();
      if (path.endsWith('/threads')) return Response.json({ value: [thread] });
      const name = path.endsWith('/evaluations') ? 'policies' : path.endsWith('/statuses') ? 'statuses' : path.endsWith('/iterations') ? 'iterations' : path.endsWith('/changes') ? 'changes' : 'pr';
      return Response.json(fixture(name));
    });
    const mine = async (client: AzureClient) => (await client.detail(remote, 'repo', cwd, 42, now, 'origin')).threads[0].comments.map(c => c.mine);

    const known = answers(() => Response.json({ authenticatedUser: { id: 'me-1' } }));
    const client = new AzureClient(known, vi.fn().mockResolvedValue(null), { AZURE_DEVOPS_EXT_PAT: 'pat' });
    expect(await mine(client)).toEqual([undefined, true]);
    expect(await mine(client)).toEqual([undefined, true]);
    expect(known.mock.calls.filter(([url]) => String(url).includes('connectionData'))).toHaveLength(1);

    // Without an answer it is asked again, but only after a while; reads at the same moment ask once.
    let clock = 0;
    let signedIn = false;
    const later = answers(() => (signedIn ? Response.json({ authenticatedUser: { id: 'me-1' } }) : new Response('', { status: 401 })));
    const asked = () => later.mock.calls.filter(([url]) => String(url).includes('connectionData')).length;
    const silent = new AzureClient(later, vi.fn().mockResolvedValue(null), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { now: () => clock });
    expect(await Promise.all([mine(silent), mine(silent)])).toEqual([[undefined, undefined], [undefined, undefined]]);
    signedIn = true;
    expect(await mine(silent)).toEqual([undefined, undefined]);
    expect(asked()).toBe(1);
    clock = 11 * 60_000;
    expect(await mine(silent)).toEqual([undefined, true]);
    expect(asked()).toBe(2);
  });
  it('uses the exact local three-dot diff without fetching when commits exist', async () => {
    const runner = vi.fn().mockResolvedValueOnce('').mockResolvedValueOnce('')
      .mockResolvedValueOnce('diff --git a/service.ts b/service.ts\n--- a/service.ts\n+++ b/service.ts\n@@ -1 +1 @@\n-old\n+new\n')
      .mockResolvedValueOnce('1\t1\tservice.ts\0');
    const files = await new AzureClient(fakeFetch, runner, {}).localFiles(cwd, pr, 'origin');
    expect(files?.[0]).toMatchObject({path:'service.ts', additions:1, deletions:1, diff:{hunks:[{lines:[{kind:'-',old:1,text:'old'},{kind:'+',new:1,text:'new'}]}]}});
    expect(runner.mock.calls[2][1]).toContain('b'.repeat(40) + '...' + 'a'.repeat(40));
    expect(runner.mock.calls.filter(c=>c[1][0]==='fetch')).toHaveLength(0);
  });
  it('fetches missing commits once and falls back to iteration files', async () => {
    const runner = vi.fn().mockResolvedValue(null);
    const request = vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url).split('?')[0];
      const name = path.endsWith('/threads') ? 'threads' : path.endsWith('/evaluations') ? 'policies' : path.endsWith('/statuses') ? 'statuses' : path.endsWith('/iterations') ? 'iterations' : path.endsWith('/changes') ? 'changes' : 'pr';
      return Response.json(fixture(name));
    });
    const detail = await new AzureClient(request, runner, {AZURE_DEVOPS_EXT_PAT:'pat'}).detail(remote,'repo',cwd,42,now,'origin');
    expect(runner.mock.calls.filter(c=>c[1][0]==='fetch')).toHaveLength(1);
    expect(detail.files).toEqual([{path:'service.ts',change:'edit',additions:0,deletions:0}]);
  });
  it('tracks comment lines against the target branch and counts the commits locally', async () => {
    const runner = vi.fn<(c: string, a: string[]) => Promise<string | null>>().mockImplementation(async (_c, args) =>
      args[0] === 'diff' ? (args.includes('--numstat') ? '1\t1\tservice.ts\0' : 'diff --git a/service.ts b/service.ts\n--- a/service.ts\n+++ b/service.ts\n@@ -1 +1 @@\n-old\n+new\n')
        : args[0] === 'rev-list' ? '3\n' : '');
    const urls: string[] = [];
    const request = vi.fn<typeof fetch>().mockImplementation(async url => {
      urls.push(String(url));
      const path = String(url).split('?')[0];
      const name = path.endsWith('/threads') ? 'threads' : path.endsWith('/evaluations') ? 'policies' : path.endsWith('/statuses') ? 'statuses' : path.endsWith('/iterations') ? 'iterations' : path.endsWith('/changes') ? 'changes' : 'pr';
      return Response.json(fixture(name));
    });
    const detail = await new AzureClient(request, runner, {AZURE_DEVOPS_EXT_PAT:'pat'}).detail(remote,'repo',cwd,42,now,'origin');
    const threads = new URL(urls.find(u => u.split('?')[0].endsWith('/threads'))!);
    expect(threads.searchParams.get('$baseIteration')).toBe('0');
    expect(detail.commits).toBe(3);
  });
  it('asks az for Azure DevOps itself and git for the repository URL', async () => {
    expect(AZURE_DEVOPS_RESOURCE).toBe('499b84ac-1321-427f-aa17-267ca6975798');
    const runner = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('username=u\npassword=p');
    const urls = azureUrls(remote);
    await new AzureClient(fakeFetch, runner, {}).authorization(urls.organization, cwd, urls.web);
    expect(runner.mock.calls[0][1]).toEqual(expect.arrayContaining(['--resource', AZURE_DEVOPS_RESOURCE]));
    expect(runner.mock.calls[1][3]).toBe('url=' + urls.web + '\n\n');
  });
  it('reads diffs without colour, and never fetches into archived work', async () => {
    const runner = vi.fn().mockResolvedValue('');
    await new AzureClient(fakeFetch, runner, {}).localFiles(cwd, pr, 'origin');
    const diffs = runner.mock.calls.filter(c => c[1][0] === 'diff');
    for (const call of diffs) expect(call[1]).toContain('--no-color');
    // The patch names files with a/ and b/ whatever diff.noprefix says (numstat lists bare paths).
    expect(diffs.find(c => !c[1].includes('--numstat'))![1]).toEqual(expect.arrayContaining(['--src-prefix=a/', '--dst-prefix=b/']));
    const missing = vi.fn().mockResolvedValue(null);
    expect(await new AzureClient(fakeFetch, missing, {}).localFiles(cwd, pr, 'origin', async () => false)).toBeNull();
    expect(missing.mock.calls.filter(c => c[1][0] === 'fetch')).toHaveLength(0);
  });
  it('reads every page of the changed files when there is no local diff', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async url => {
      const u = new URL(String(url)); const path = u.pathname;
      if (path.endsWith('/changes')) return Response.json(u.searchParams.get('$skip') === '0'
        ? { changeEntries: [{ item: { path: '/a.ts' }, changeType: 'edit' }], nextSkip: 2000, nextTop: 2000 }
        : { changeEntries: [{ item: { path: '/b.ts' }, changeType: 'add' }] });
      const name = path.endsWith('/threads') ? 'threads' : path.endsWith('/evaluations') ? 'policies' : path.endsWith('/statuses') ? 'statuses' : path.endsWith('/iterations') ? 'iterations' : 'pr';
      return Response.json(fixture(name));
    });
    const detail = await new AzureClient(request, vi.fn().mockResolvedValue(null), {AZURE_DEVOPS_EXT_PAT:'pat'}).detail(remote,'repo',cwd,42,now,'origin');
    expect(detail.files.map(f => f.path)).toEqual(['a.ts', 'b.ts']);
  });
  it('places comment lines only from the iteration of the shown head', async () => {
    const request = (iterations: unknown) => vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url).split('?')[0];
      if (path.endsWith('/iterations')) return Response.json(iterations);
      const name = path.endsWith('/threads') ? 'threads' : path.endsWith('/evaluations') ? 'policies' : path.endsWith('/statuses') ? 'statuses' : path.endsWith('/changes') ? 'changes' : 'pr';
      return Response.json(fixture(name));
    });
    const runner = () => vi.fn().mockResolvedValue(null);
    const shown = await new AzureClient(request(fixture('iterations')), runner(), {AZURE_DEVOPS_EXT_PAT:'pat'}).detail(remote,'repo',cwd,42,now,'origin');
    expect(shown.threads.some(t => t.line !== null)).toBe(true);
    const other = await new AzureClient(request({ value: [{ id: 3, sourceRefCommit: { commitId: 'd'.repeat(40) } }] }), runner(), {AZURE_DEVOPS_EXT_PAT:'pat'}).detail(remote,'repo',cwd,42,now,'origin');
    expect(other.threads.every(t => t.line === null)).toBe(true);
  });
  it('counts an approval without required reviewers, and is ready only when Azure says the merge would succeed', () => {
    const base = (over: object) => mapDetail('repo', remote, { ...pr, ...over }, [], [], [], [], now);
    expect(base({ reviewers: [{ vote: 10, isRequired: false }] }).reviewDecision).toBe('APPROVED');
    expect(base({ reviewers: [{ vote: 10 }, { vote: 0, isRequired: true }] }).reviewDecision).toBe('REVIEW_REQUIRED');
    expect(base({ reviewers: [{ vote: 10 }, { vote: -10 }] }).reviewDecision).toBe('CHANGES_REQUESTED');
    expect(base({ mergeStatus: 'succeeded' }).mergeState).toBe('CLEAN');
    expect(base({ mergeStatus: 'queued' }).mergeState).toBe('UNKNOWN');
  });
  it('treats a server error, even an HTML page, as an outage and not a refused sign-in', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Service Unavailable</html>', { status: 503, headers: { 'content-type': 'text/html' } }));
    await expect(new AzureClient(request, vi.fn(), {AZURE_DEVOPS_EXT_PAT:'pat'}).list(remote,'repo',cwd,'feature')).rejects.toThrow('Azure DevOps did not answer');
  });
  it('stops showing the list read before when Azure refuses the sign-in', async () => {
    const repo = { name: 'repo', path: '/mock/refused' };
    const item = mapList('repo', azureUrls(remote).web, pr);
    const spy = vi.spyOn(azureClient, 'list').mockResolvedValueOnce([item])
      .mockRejectedValueOnce(new PullRequestViewError('Azure DevOps refused the sign-in. Sign in to Azure DevOps to see its pull requests: run az login, or set AZURE_DEVOPS_EXT_PAT.', 502))
      .mockResolvedValueOnce([item])
      .mockRejectedValueOnce(new PullRequestViewError('Azure DevOps did not answer for its pull requests.', 502));
    try {
      expect((await readAzureList(repo, remote, 'feature', { waitMs: 100 })).items).toHaveLength(1);
      const refused = await readAzureList(repo, remote, 'feature', { waitMs: 100, refresh: true });
      expect(refused.items).toHaveLength(0);
      expect(refused.note).toMatch(/refused the sign-in/);
      await readAzureList(repo, remote, 'feature', { waitMs: 100, refresh: true });
      // An outage keeps what was read.
      expect((await readAzureList(repo, remote, 'feature', { waitMs: 100, refresh: true })).items).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });

  it('keeps git from downloading objects on its own into a checkout that may not be fetched into', async () => {
    const runner = vi.fn().mockResolvedValue('');
    await new AzureClient(fakeFetch, runner, {}).localFiles(cwd, pr, 'origin', async () => false);
    expect(runner.mock.calls.length).toBeGreaterThan(0);
    for (const call of runner.mock.calls) expect(call[4]).toEqual({ GIT_NO_LAZY_FETCH: '1' });
    const own = vi.fn().mockResolvedValue('');
    await new AzureClient(fakeFetch, own, {}).localFiles(cwd, pr, 'origin', async () => true);
    for (const call of own.mock.calls.filter((c) => c[1][0] === 'diff')) expect(call[4]).toBeUndefined();
    // Asked after the commit probes, right before the diff reads: work archived during the probes is not written to.
    const order: string[] = [];
    const late = vi.fn().mockImplementation(async (_c: string, args: string[]) => { order.push(args[0]); return ''; });
    await new AzureClient(fakeFetch, late, {}).localFiles(cwd, pr, 'origin', async () => { order.push('ask'); return false; });
    expect(order.lastIndexOf('cat-file')).toBeLessThan(order.indexOf('ask'));
    expect(order.indexOf('ask')).toBeLessThan(order.indexOf('diff'));
  });

  it('says a server error during the merge is an outage, and still asks Azure afterwards', async () => {
    const shown = { hostRepo: 'org/project/repo', base: 'main', headSha: pr.lastMergeSourceCommit.commitId };
    const live = { ...pr, status: 'active', isDraft: false, sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main', mergeStatus: 'succeeded' };
    let gets = 0;
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') return new Response('<html>busy</html>', { status: 503, headers: { 'content-type': 'text/html' } });
      if (String(url).includes('/policy/configurations')) return Response.json({ value: [] });
      gets += 1;
      return Response.json(live);
    });
    const client = new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { sleep: async () => {}, pollTimeoutMs: 20 });
    // A 503 is not a refusal: the merge may still be running, so it is not called failed.
    await expect(client.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward')).rejects.toThrow(/has not confirmed the merge/);
    expect(gets).toBeGreaterThan(1);
  });

  describe('merge safety', () => {
    const shown = { hostRepo: 'org/project/repo', base: 'main', headSha: pr.lastMergeSourceCommit.commitId };
    const live = { ...pr, status: 'active', isDraft: false, sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main', mergeStatus: 'succeeded' };
    const rule = (settings: Record<string, unknown>) => ({ value: [{ isEnabled: true, type: { id: 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab' }, settings: { ...settings, scope: [{ refName: 'refs/heads/main', matchKind: 'exact' }] } }] });
    const azureWith = (opts: { configs?: unknown; configsStatus?: number; patch?: () => Response | Promise<Response>; after?: unknown }) => {
      const patches: unknown[] = [];
      let merged = false;
      const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        if (init?.method === 'PATCH') { patches.push(JSON.parse(String(init.body))); const r = opts.patch ? await opts.patch() : Response.json(live); merged = r.ok; return r; }
        if (String(url).includes('/policy/configurations')) return opts.configsStatus ? new Response('x', { status: opts.configsStatus }) : Response.json(opts.configs ?? { value: [] });
        return Response.json(patches.length ? (opts.after ?? (merged ? { ...live, status: 'completed' } : live)) : live);
      });
      return { request, patches };
    };

    it('stands for the exact Azure strategy the confirmation showed, rebase and rebaseMerge apart', async () => {
      const { request, patches } = azureWith({ configs: rule({ allowRebaseMerge: true }) });
      await expect(new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'rebase', 'rebase'))
        .rejects.toThrow(/merge rule changed/);
      expect(patches).toHaveLength(0);
    });
    it('does not call it this merge when Azure completed the PR another way', async () => {
      const { request } = azureWith({ patch: () => Response.json({ message: 'TF401181: already completing' }, { status: 409 }), after: { ...live, status: 'completed', completionOptions: { mergeStrategy: 'rebase' } } });
      await expect(new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { sleep: async () => {} }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward'))
        .rejects.toThrow(/merged on Azure DevOps by rebase, not by noFastForward/);
    });
    it('merges nothing for a confirmation that named no strategy', async () => {
      const { request, patches } = azureWith({});
      await expect(new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge'))
        .rejects.toThrow(/did not say how Azure DevOps would merge/);
      expect(patches).toHaveLength(0);
    });
    it('merges nothing when the merge rules could not be read, or allow no way to merge', async () => {
      const unread = azureWith({ configsStatus: 500 });
      await expect(new AzureClient(unread.request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward'))
        .rejects.toThrow(/did not give the repository’s merge rules/);
      expect(unread.patches).toHaveLength(0);
      const none = azureWith({ configs: { value: [...rule({ allowSquash: true }).value, ...rule({ allowRebase: true }).value] } });
      await expect(new AzureClient(none.request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward'))
        .rejects.toThrow(/allow no way to merge/);
      expect(none.patches).toHaveLength(0);
    });
    it('asks git for the repository’s credential when merging, as reading does', async () => {
      const { request } = azureWith({});
      const runner = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('username=u\npassword=p');
      await new AzureClient(request, runner, {}, { sleep: async () => {} }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward');
      expect(runner.mock.calls[1][3]).toBe('url=' + azureUrls(remote).web + '\n\n');
    });
    it('does not call a merge failed when Azure’s answer was lost, but does when Azure refused it', async () => {
      const lost = azureWith({ patch: () => { throw new TypeError('network'); }, after: live });
      await expect(new AzureClient(lost.request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { sleep: async () => {}, pollTimeoutMs: 20 }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward'))
        .rejects.toThrow(/has not confirmed the merge/);
      const refused = azureWith({ patch: () => Response.json({ message: 'TF401181: The pull request cannot be completed.' }, { status: 409 }), after: live });
      await expect(new AzureClient(refused.request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { sleep: async () => {}, pollTimeoutMs: 20 }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward'))
        .rejects.toThrow(/TF401181/);
    });
    it('keeps watching a refused merge while Azure still has the pull request queued', async () => {
      const refuse = () => Response.json({ message: 'TF401181: already completing' }, { status: 409 });
      const mergeWith = async (later: object | null) => {
        let clock = 0;
        let patched = false;
        let reads = 0;
        const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
          if (init?.method === 'PATCH') { patched = true; return refuse(); }
          if (String(url).includes('/policy/configurations')) return Response.json({ value: [] });
          if (!patched) return Response.json(live);
          reads += 1;
          if (reads > 1 && !later) return new Response('busy', { status: 503 });
          return Response.json(reads === 1 ? { ...live, mergeStatus: 'queued' } : later);
        });
        return new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { sleep: async (ms) => { clock += ms; }, now: () => clock, pollTimeoutMs: 3_000, pollDelayMs: 1_000 })
          .merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward');
      };
      await expect(mergeWith({ ...live, status: 'completed' })).resolves.toEqual({ merged: true });
      await expect(mergeWith({ ...live, mergeStatus: 'queued' })).rejects.toThrow(/TF401181.*may merge yet/);
      await expect(mergeWith(null)).rejects.toThrow(/TF401181.*may merge yet/);
      await expect(mergeWith(live)).rejects.toThrow(/TF401181: already completing$/);
    });
    it('starts no read after the promised wait, and keeps each read within it', async () => {
      let clock = 0;
      const { request } = azureWith({ after: { ...live, mergeStatus: 'queued' } });
      const client = new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { sleep: async (ms) => { clock += ms; }, now: () => clock, pollTimeoutMs: 3_000, pollDelayMs: 1_000 });
      await expect(client.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, 'merge', 'noFastForward')).rejects.toThrow(/not finished it yet/);
      // One read before the merge, then one each at 0, 1 and 2 s: none at or after 3 s.
      expect(request.mock.calls.filter(([url, init]) => !init?.method && !String(url).includes('configurations')).length).toBe(1 + 3);
    });
  });

  it('refuses a merge whose merge rule changed since the confirmation', async () => {
    const shown = { hostRepo: 'org/project/repo', base: 'main', headSha: pr.lastMergeSourceCommit.commitId };
    const live = { ...pr, status: 'active', isDraft: false, sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main' };
    const squashOnly = { value: [{ isEnabled: true, type: { id: 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab' }, settings: { allowSquash: true, allowNoFastForward: false, scope: [{ refName: 'refs/heads/main', matchKind: 'exact' }] } }] };
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') throw new Error('must not merge');
      return Response.json(String(url).includes('/policy/configurations') ? squashOnly : live);
    });
    const before = vi.fn(async () => {});
    await expect(new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' }).merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, before, 'merge', 'noFastForward'))
      .rejects.toThrow(/merge rule changed/);
    expect(before).not.toHaveBeenCalled();
  });

  describe('merge strategy choice', () => {
    const configs = fixture('policy-configurations').value;

    it('defaults to noFastForward when no enabled matching policy applies', () => {
      expect(azure.chooseAzureMergeStrategy([], 'repo-id', 'refs/heads/main')).toBe('noFastForward');
      expect(azure.chooseAzureMergeStrategy(configs, 'other-repo', 'refs/heads/main')).toBe('noFastForward');
      expect(azure.chooseAzureMergeStrategy(configs, 'repo-id', 'refs/heads/develop')).toBe('noFastForward');
      expect(azure.azureStrategyToMethod('noFastForward')).toBe('merge');
    });

    it('picks squash when a matching policy allows only squash, and maps to squash', () => {
      expect(azure.chooseAzureMergeStrategy(configs, 'repo-id', 'refs/heads/main')).toBe('squash');
      expect(azure.azureStrategyToMethod('squash')).toBe('squash');
    });

    it('picks rebaseMerge when a matching prefix policy allows only rebaseMerge, and maps to rebase', () => {
      expect(azure.chooseAzureMergeStrategy(configs, 'repo-id', 'refs/heads/release/2.0')).toBe('rebaseMerge');
      expect(azure.azureStrategyToMethod('rebaseMerge')).toBe('rebase');
      expect(azure.azureStrategyToMethod('rebase')).toBe('rebase');
    });

    it('prefers noFastForward, then squash, then rebase, then rebaseMerge across intersecting policies', () => {
      const policy = (settings: Record<string, unknown>) => ({
        isEnabled: true,
        type: { id: 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab' },
        settings: { ...settings, scope: [{ repositoryId: null, refName: 'refs/heads/main', matchKind: 'Exact' }] },
      });
      expect(azure.chooseAzureMergeStrategy([policy({ allowSquash: true, allowRebase: true })], 'repo-id', 'refs/heads/main')).toBe('squash');
      expect(azure.chooseAzureMergeStrategy([policy({ allowRebase: true, allowRebaseMerge: true })], 'repo-id', 'refs/heads/main')).toBe('rebase');
      expect(azure.chooseAzureMergeStrategy([
        policy({ allowNoFastForward: true, allowSquash: true }),
        policy({ allowSquash: true, allowRebase: true }),
      ], 'repo-id', 'refs/heads/main')).toBe('squash');
      expect(azure.chooseAzureMergeStrategy([policy({ useSquashMerge: true })], 'repo-id', 'refs/heads/main')).toBe('squash');
      expect(azure.chooseAzureMergeStrategy([policy({ useSquashMerge: false })], 'repo-id', 'refs/heads/main')).toBe('noFastForward');
      // Rules whose intersection allows nothing: none, not a guess.
      expect(azure.chooseAzureMergeStrategy([policy({ allowSquash: true }), policy({ allowRebase: true })], 'repo-id', 'refs/heads/main')).toBeNull();
    });

    it('reads policy configurations and editable flag in detail()', async () => {
      const runner = vi.fn().mockResolvedValue(null);
      const request = vi.fn<typeof fetch>().mockImplementation(async url => {
        const path = String(url).split('?')[0];
        const name = path.endsWith('/threads') ? 'threads' : path.endsWith('/evaluations') ? 'policies' : path.endsWith('/statuses') ? 'statuses' : path.endsWith('/iterations') ? 'iterations' : path.endsWith('/changes') ? 'changes' : path.endsWith('/configurations') ? 'policy-configurations' : 'pr';
        return Response.json(fixture(name));
      });
      const detail = await new AzureClient(request, runner, { AZURE_DEVOPS_EXT_PAT: 'pat' }).detail(remote, 'repo', cwd, 42, now, 'origin', async () => true, true);
      expect(detail.mergeMethod).toBe('squash');
      expect(detail.editable).toBe(true);
    });

    it('resolves repository defaultBranch lazily when a cross-repo DefaultBranch merge strategy policy applies', async () => {
      const defaultBranchPolicy = {
        value: [{
          id: 9,
          isEnabled: true,
          isBlocking: true,
          isDeleted: false,
          type: { id: 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab' },
          settings: {
            allowNoFastForward: false,
            allowSquash: true,
            allowRebase: false,
            allowRebaseMerge: false,
            scope: [{ repositoryId: null, refName: null, matchKind: 'DefaultBranch' }],
          },
        }],
      };
      const runner = vi.fn().mockResolvedValue(null);
      const headSha = 'a'.repeat(40);
      const activePrNoDefault = { ...pr, status: 'active', isDraft: false, mergeStatus: 'succeeded', sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main', lastMergeSourceCommit: { commitId: headSha } };
      let patchBody: Record<string, unknown> | null = null;
      let mergeGets = 0;
      const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const path = String(url).split('?')[0];
        if (init?.method === 'PATCH') {
          patchBody = JSON.parse(String(init.body));
          return Response.json({ ...fixture('pr-updated'), completionOptions: { mergeStrategy: 'squash' } });
        }
        if (path.endsWith('/configurations')) return Response.json(defaultBranchPolicy);
        if (path.endsWith('/_apis/git/repositories/repo')) return Response.json({ id: 'repo-id', defaultBranch: 'refs/heads/main' });
        if (path.endsWith('/threads')) return Response.json(fixture('threads'));
        if (path.endsWith('/evaluations')) return Response.json(fixture('policies'));
        if (path.endsWith('/statuses')) return Response.json(fixture('statuses'));
        if (path.endsWith('/iterations')) return Response.json(fixture('iterations'));
        if (path.endsWith('/changes')) return Response.json(fixture('changes'));
        if (path.endsWith('/connectionData')) return Response.json({});
        mergeGets++;
        return Response.json(mergeGets > 2 ? { ...fixture('pr-updated'), completionOptions: { mergeStrategy: 'squash' } } : activePrNoDefault);
      });
      const client = new AzureClient(request, runner, { AZURE_DEVOPS_EXT_PAT: 'pat' });
      const detail = await client.detail(remote, 'repo', cwd, 42, now, 'origin', async () => true, true);
      expect(detail.mergeMethod).toBe('squash');
      await client.merge(remote, cwd, 42, ['feature'], 'org/project/repo', { hostRepo: 'org/project/repo', base: 'main', headSha }, async () => {}, undefined, 'squash');
      expect(patchBody).toMatchObject({ completionOptions: { mergeStrategy: 'squash', deleteSourceBranch: false } });
    });
  });

  describe('merge before/after checks and PATCH execution', () => {
    const headSha = 'a'.repeat(40);
    const shown = { hostRepo: 'org/project/repo', base: 'main', headSha };
    const activePr = { ...pr, status: 'active', isDraft: false, mergeStatus: 'succeeded', sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main', lastMergeSourceCommit: { commitId: headSha } };
    const updatedPr = fixture('pr-updated');

    it('refuses completed, abandoned, draft, new head, retargeted, another branch, and another remote before merging', () => {
      expect(azure.azureMergeRefusal(42, ['feature'], 'org/project/repo', shown, activePr)).toBeNull();
      expect(azure.azureMergeRefusal(42, ['feature'], 'ORG/Project/REPO', shown, activePr)).toBeNull();
      expect(azure.azureMergeRefusal(42, ['feature'], 'org/project/repo', shown, { ...activePr, status: 'completed' })).toMatch(/already/i);
      expect(azure.azureMergeRefusal(42, ['feature'], 'org/project/repo', shown, { ...activePr, status: 'abandoned' })).toMatch(/already/i);
      expect(azure.azureMergeRefusal(42, ['feature'], 'org/project/repo', shown, { ...activePr, isDraft: true })).toMatch(/draft/i);
      expect(azure.azureMergeRefusal(42, ['feature'], 'org/project/repo', shown, { ...activePr, lastMergeSourceCommit: { commitId: 'c'.repeat(40) } })).toMatch(/new commits/i);
      expect(azure.azureMergeRefusal(42, ['feature'], 'org/project/repo', shown, { ...activePr, targetRefName: 'refs/heads/release' })).toMatch(/release.*not main/i);
      expect(azure.azureMergeRefusal(42, ['feature'], 'org/project/repo', shown, { ...activePr, sourceRefName: 'refs/heads/other' })).toMatch(/not a pull request of this work/i);
      expect(azure.azureMergeRefusal(42, ['next', 'feature'], 'org/project/repo', shown, activePr)).toBeNull();
      expect(azure.azureMergeRefusal(42, [], 'org/project/repo', shown, activePr)).toMatch(/not a pull request of this work/i);
      expect(azure.azureMergeRefusal(42, ['feature'], 'other/project/repo', shown, activePr)).toMatch(/remote is now other\/project\/repo/i);
    });

    it('sends the exact PATCH body with policy strategy, runs workspace recheck before PATCH, polls until completed, and forgets the cached list', async () => {
      let nowMs = 1_000;
      const order: string[] = [];
      let getCount = 0;
      const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const href = String(url);
        const method = init?.method ?? 'GET';
        order.push(`${method} ${new URL(href).pathname}`);
        if (method === 'PATCH') {
          expect(init?.redirect).toBe('manual');
          expect(JSON.parse(String(init?.body))).toEqual({
            status: 'completed',
            lastMergeSourceCommit: { commitId: headSha },
            completionOptions: { mergeStrategy: 'squash', deleteSourceBranch: false },
          });
          return Response.json({ ...activePr, mergeStatus: 'queued' });
        }
        if (href.includes('/_apis/policy/configurations')) {
          return Response.json(fixture('policy-configurations'));
        }
        getCount++;
        if (getCount === 1) return Response.json(activePr);
        if (getCount === 2) return Response.json({ ...activePr, mergeStatus: 'queued' });
        return Response.json({ ...updatedPr, completionOptions: { mergeStrategy: 'squash' } });
      });
      const listSpy = vi.spyOn(azureClient, 'list').mockResolvedValue([mapList('repo', azureUrls(remote).web, activePr)]);
      try {
        await readAzureList({ name: 'repo', path: '/mock/forget-me' }, remote, 'feature', { waitMs: 100 });
        expect(listSpy).toHaveBeenCalledTimes(1);
        const client = new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'secret-pat' }, { sleep: async (ms) => { nowMs += ms; }, now: () => nowMs });
        const result = await client.merge(remote, '/mock/forget-me', 42, ['feature'], 'org/project/repo', shown, async () => { order.push('recheck'); }, undefined, 'squash');
        expect(result).toEqual({ merged: true });
        expect(order.indexOf('recheck')).toBeGreaterThan(0);
        expect(order.indexOf('recheck')).toBeLessThan(order.findIndex(e => e.startsWith('PATCH ')));
        // Cached list was forgotten so the next read asks Azure again.
        await readAzureList({ name: 'repo', path: '/mock/forget-me' }, remote, 'feature', { waitMs: 100 });
        expect(listSpy).toHaveBeenCalledTimes(2);
      } finally { listSpy.mockRestore(); }
    });

    it('reports conflicts, rejectedByPolicy, failure, still-running timeout, and completed with another head or base', async () => {
      const runWithAfter = async (afterPr: object, maxPolls = 1) => {
        let nowMs = 0;
        let gets = 0;
        const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
          const href = String(url);
          if (init?.method === 'PATCH') return Response.json({ ...activePr, mergeStatus: 'queued' });
          if (href.includes('/_apis/policy/configurations')) return Response.json({ value: [] });
          gets++;
          return Response.json(gets === 1 ? activePr : afterPr);
        });
        const client = new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'secret-pat' }, {
          sleep: async (ms) => { nowMs += ms; },
          now: () => nowMs,
          pollTimeoutMs: maxPolls * 1000,
          pollDelayMs: 1000,
        });
        return client.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, undefined, 'noFastForward');
      };

      await expect(runWithAfter({ ...activePr, mergeStatus: 'conflicts' })).rejects.toThrow(/conflicts/i);
      await expect(runWithAfter({ ...activePr, mergeStatus: 'rejectedByPolicy' })).rejects.toThrow(/policy/i);
      await expect(runWithAfter({ ...activePr, mergeStatus: 'failure', mergeFailureMessage: 'Server error' })).rejects.toThrow(/Server error/i);
      await expect(runWithAfter({ ...activePr, mergeStatus: 'queued' }, 20)).rejects.toThrow('Azure DevOps took the merge of #42 but has not finished it yet. Look on Azure DevOps.');
      await expect(runWithAfter({ ...updatedPr, lastMergeSourceCommit: { commitId: 'd'.repeat(40) } })).rejects.toThrow(/newer commits.*Azure DevOps/i);
      await expect(runWithAfter({ ...updatedPr, targetRefName: 'refs/heads/release' })).rejects.toThrow(/merged into release, not main/i);
    });

    it('stops before PATCH when workspace recheck fails and never leaks the token in PATCH errors', async () => {
      const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const href = String(url);
        if (init?.method === 'PATCH') return Response.json({ message: 'TF401020: Policy check failed.' }, { status: 400 });
        if (href.includes('/_apis/policy/configurations')) return Response.json({ value: [] });
        return Response.json(activePr);
      });
      const client = new AzureClient(request, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'super-secret-pat' });
      await expect(client.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => { throw new Error('This work is archived'); }, undefined, 'noFastForward'))
        .rejects.toThrow('This work is archived');
      expect(request.mock.calls.filter(c => c[1]?.method === 'PATCH')).toHaveLength(0);

      let errMessage = '';
      try {
        await client.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, undefined, 'noFastForward');
      } catch (e) { errMessage = e instanceof Error ? e.message : String(e); }
      expect(errMessage).toContain('TF401020: Policy check failed.');
      expect(errMessage).not.toContain('super-secret-pat');

      // Raw PAT or git password echoed by a server/proxy in PATCH 400 message must never leak.
      const leakyRequest = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const href = String(url);
        if (init?.method === 'PATCH') return Response.json({ message: 'Bad credential super-secret-pat rejected' }, { status: 400 });
        if (href.includes('/_apis/policy/configurations')) return Response.json({ value: [] });
        return Response.json(activePr);
      });
      const leakyClient = new AzureClient(leakyRequest, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'super-secret-pat' });
      let leakyMsg = '';
      try {
        await leakyClient.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, undefined, 'noFastForward');
      } catch (e) { leakyMsg = e instanceof Error ? e.message : String(e); }
      expect(leakyMsg).toBe('Azure DevOps did not merge it.');
      expect(leakyMsg).not.toContain('super-secret-pat');

      // PATCH auth refusal (401/403/203/302) is treated as refused sign-in without leaking token.
      for (const status of [401, 403, 203, 302]) {
        const authRequest = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
          const href = String(url);
          if (init?.method === 'PATCH') return new Response('super-secret-pat', { status });
          if (href.includes('/_apis/policy/configurations')) return Response.json({ value: [] });
          return Response.json(activePr);
        });
        const authClient = new AzureClient(authRequest, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'super-secret-pat' });
        await expect(authClient.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, undefined, 'noFastForward'))
          .rejects.toThrow('Azure DevOps refused the sign-in');
      }

      // If PATCH times out after reaching Azure and the follow-up GET shows completed with the shown head, report merged.
      let gets = 0;
      const timedOutRequest = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const href = String(url);
        if (init?.method === 'PATCH') throw new Error('network timeout');
        if (href.includes('/_apis/policy/configurations')) return Response.json({ value: [] });
        gets++;
        return Response.json(gets === 1 ? activePr : updatedPr);
      });
      const timedOutClient = new AzureClient(timedOutRequest, vi.fn(), { AZURE_DEVOPS_EXT_PAT: 'pat' });
      await expect(timedOutClient.merge(remote, cwd, 42, ['feature'], 'org/project/repo', shown, async () => {}, undefined, 'noFastForward')).resolves.toEqual({ merged: true });
    });
  });
});
