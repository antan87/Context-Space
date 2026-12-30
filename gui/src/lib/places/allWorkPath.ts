import { matchPath } from 'react-router-dom';

export const ALL_WORK_PATH = '/all-work';

/** The router matches All work with any letter case and a trailing slash, so every check uses the same rule. */
export function isAllWorkPath(pathname: string): boolean {
  return matchPath({ path: ALL_WORK_PATH, caseSensitive: false, end: true }, pathname) !== null;
}
