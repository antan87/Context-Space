import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { AzureClient, azureUrls, mapList, mapDetail, azureClient, readAzureList, AZURE_DEVOPS_RESOURCE } from './azure-devops.js';
import { PullRequestViewError } from '../pull-request-view.js';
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
});
