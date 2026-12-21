import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { AzureClient, azureUrls, mapList, mapDetail, azureClient, readAzureList } from './azure-devops.js';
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
});
