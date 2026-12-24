import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Runs `work` and returns the Git commands this process started meanwhile, such as `ls-files`. Git writes the list
 * itself, so it also has the commands started deep inside the code under test. Commands Git starts on its own are left out.
 *
 * Starting a process is most of the cost of a small Git command, above all on Windows, so a test can hold the number.
 */
export async function gitCallsDuring(work: () => Promise<unknown>): Promise<string[]> {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-git-calls-'));
  const log = path.join(folder, 'trace.json');
  const before = process.env.GIT_TRACE2_EVENT;
  process.env.GIT_TRACE2_EVENT = log;
  try {
    await work();
  } finally {
    if (before === undefined) delete process.env.GIT_TRACE2_EVENT;
    else process.env.GIT_TRACE2_EVENT = before;
  }
  const events = (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string; sid: string; name?: string });
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
  return events.filter(({ event, sid }) => event === 'cmd_name' && !sid.includes('/')).map(({ name }) => name!);
}
