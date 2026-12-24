import { expect, it } from 'vitest';
import { reposToAdd } from './reposToAdd.js';

it('offers the repositories the workspace does not have, neither as itself nor as a copy', () => {
  const known = [
    { name: 'app', path: '/dev/app' },
    { name: 'api', path: '/dev/api' },
    { name: 'renamed', path: '/dev/original' },
    { name: 'docs', path: '/dev/docs' },
  ];
  const workspace = { repos: ['/work/one/app', '/work/one/copy'], originalRepos: ['/dev/app', '/dev/original'] };
  expect(reposToAdd(known, workspace).map(({ name }) => name)).toEqual(['api', 'docs']);
  expect(reposToAdd(known, { repos: [] })).toEqual(known);
});
