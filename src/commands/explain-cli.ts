/**
 * @module commands/explain-cli
 * The words and options of `ctxspace explain`. The CLI loads this on every start; `explain.ts` is loaded when it runs.
 */

import type { Command } from 'commander';
import type { ExplainOptions } from './explain.js';
import { lazy } from '../utils/lazy.js';

const explainCommand = lazy(() => import('./explain.js'), 'explainCommand');

export function registerExplainCommand(program: Command): void {
  program
    .command('explain')
    .description('List the answers in explain/ and the copied code that no longer matches (read only); --areas lists the Area ids an answer can use')
    .option('--areas', 'List the Area ids and titles an answer can name in `area:`')
    .option('-w, --workspace <name>', 'Workspace name, id, or path')
    .option('--json', 'Output JSON')
    .action(async (options: ExplainOptions) => { await explainCommand(options); });
}
