#!/usr/bin/env node
/**
 * Says whether a pull request gets its answer in time and whether `main` stays green, from GitHub's own run history.
 *
 *   npm run check:ci-health            the last 20 commits of each
 *   npm run check:ci-health -- --runs 40
 *
 * Exits with 1 when a target is missed. Needs the GitHub command line tool (`gh`), signed in.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const TARGET_MINUTES = 15;
export const TARGET_FAILING = 0.05;
/** The checks a commit gets. `ci.yml` runs for every one; the others run for some pull requests or only on `main`. */
const WORKFLOWS = ['ci.yml', 'desktop.yml', 'browser-windows.yml', 'mac.yml'];
const run = promisify(execFile);

/** GitHub never found a machine for this job: it ended without a single step, which says nothing about the code. */
const neverStarted = (job) => job.conclusion === 'cancelled' && !job.steps?.length;

/**
 * What one try of a run says about the code: `passed`, `failed`, `no-machine` when only jobs without a machine are missing,
 * or `interrupted` when a newer push or a person stopped it before anything failed.
 */
export function verdictOf(conclusion, jobs) {
  const missing = jobs.filter((job) => !['success', 'skipped', 'neutral'].includes(job.conclusion));
  const named = (verdict, list) => ({ verdict, jobs: list.map((job) => job.name) });
  // One failed job makes GitHub stop the jobs beside it; only the failed one is the reason.
  const failed = missing.filter((job) => job.conclusion !== 'cancelled');
  if (failed.length) return named('failed', failed);
  if (conclusion === 'cancelled') return named('interrupted', []);
  // A job that was stopped while the run went on took longer than it may.
  const stopped = missing.filter((job) => !neverStarted(job));
  if (stopped.length) return named('failed', stopped);
  return missing.length ? named('no-machine', missing) : named('passed', []);
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const minutesOf = (item) => (Date.parse(item.updated_at) - Date.parse(item.run_started_at)) / 60_000;

/** Puts the runs of one commit together, newest commit first. */
export function byCommit(runs) {
  const commits = Map.groupBy(runs, (item) => item.head_sha);
  const startOf = (list) => Math.max(...list.map((item) => Date.parse(item.run_started_at)));
  return [...commits.values()].sort((a, b) => startOf(b) - startOf(a));
}

/** The two answers, and whether each is within its target. Each commit is the list of its runs. */
export function healthOf(mainCommits, pullRequestCommits) {
  const failing = mainCommits.filter((runs) => runs.some((item) => item.verdict === 'failed')).length;
  // The runs of a commit start together, so its answer is there when the longest one ends.
  const minutes = pullRequestCommits.map((runs) => Math.max(...runs.map(minutesOf)));
  const typical = minutes.length ? median(minutes) : null;
  return {
    main: { commits: mainCommits.length, failing, ok: mainCommits.length > 0 && failing / mainCommits.length < TARGET_FAILING },
    pullRequests: { commits: minutes.length, typical, slowest: minutes.length ? Math.max(...minutes) : null, ok: typical !== null && typical <= TARGET_MINUTES },
  };
}

async function api(path) {
  const { stdout } = await run('gh', ['api', path], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

/** The newest finished runs. One that a newer push or a person cancelled gave no answer, so it does not count. */
async function finishedRuns(workflow, query, count) {
  const found = [];
  for (let page = 1; found.length < count && page <= 5; page++) {
    const { workflow_runs: runs } = await api(`repos/{owner}/{repo}/actions/workflows/${workflow}/runs?status=completed&per_page=100&page=${page}&${query}`);
    found.push(...runs.filter((item) => ['success', 'failure', 'timed_out'].includes(item.conclusion)));
    if (runs.length < 100) break;
  }
  return found.slice(0, count);
}

/** A run that was started again counts as its first full try: passing the second time means a test is not dependable. */
async function judge(item) {
  if (item.conclusion === 'success' && item.run_attempt === 1) return { ...item, verdict: 'passed', jobs: [] };
  let answer = { verdict: 'interrupted', jobs: [] };
  for (let attempt = 1; attempt <= item.run_attempt && answer.verdict === 'interrupted'; attempt++) {
    const path = `repos/{owner}/{repo}/actions/runs/${item.id}/attempts/${attempt}`;
    const [{ conclusion }, { jobs }] = await Promise.all([api(path), api(`${path}/jobs?per_page=100`)]);
    answer = { ...verdictOf(conclusion, jobs), attempt };
  }
  return { ...item, ...answer };
}

async function main() {
  const at = process.argv.indexOf('--runs');
  const count = at > 0 ? Number(process.argv[at + 1]) : 20;
  if (!Number.isInteger(count) || count < 1) throw new Error('--runs needs a number.');
  const commitsOf = async (query) => {
    const perWorkflow = await Promise.all(WORKFLOWS.map((workflow) => finishedRuns(workflow, query, count)));
    return byCommit(perWorkflow.flatMap((runs, at) => runs.map((item) => ({ ...item, workflow: WORKFLOWS[at] })))).slice(0, count);
  };
  const [mainCommits, pullRequestCommits] = await Promise.all([
    commitsOf('branch=main&event=push').then((commits) => Promise.all(commits.map((runs) => Promise.all(runs.map(judge))))),
    // Without `ci.yml` the answer is not complete: a newer push stopped it.
    commitsOf('event=pull_request').then((commits) => commits.filter((runs) => runs.some((item) => item.workflow === 'ci.yml'))),
  ]);
  const health = healthOf(mainCommits, pullRequestCommits);
  for (const item of mainCommits.flat().filter((entry) => entry.verdict !== 'passed')) {
    const again = item.run_attempt > item.attempt && item.conclusion === 'success' ? ', passed when started again' : '';
    console.log(`${item.verdict === 'failed' ? 'FAILED    ' : 'no machine'} ${item.run_started_at.slice(0, 10)} ${item.head_sha.slice(0, 8)} ${item.jobs.join(', ')}${again}`);
  }
  const word = (ok) => (ok ? 'PASS' : 'FAIL');
  console.log(`${word(health.main.ok)}  main: ${health.main.failing} of the last ${health.main.commits} commits failed (target: under ${TARGET_FAILING * 100}%)`);
  console.log(`${word(health.pullRequests.ok)}  pull requests: ${health.pullRequests.typical?.toFixed(0) ?? '-'} minutes typical, ${health.pullRequests.slowest?.toFixed(0) ?? '-'} at most, last ${health.pullRequests.commits} commits (target: ${TARGET_MINUTES} minutes)`);
  if (!health.main.ok || !health.pullRequests.ok) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(`The run history could not be read: ${String(error.stderr || error.message).trim().split('\n')[0]}`);
    process.exitCode = 2;
  });
}
