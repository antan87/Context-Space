import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const entry = resolve(dist, 'index.js');
const bundledModules = new Set([
  'commands/explain-cli.js',
  'commands/note-cli.js',
  'commands/plan-cli.js',
  'utils/brand-config.js',
  'utils/constants.js',
  'core/knowledge/knowledge-limits.js',
  'utils/ai-tool.js',
  'utils/cli-options.js',
  'utils/debug.js',
  'utils/interactive-tty.js',
  'utils/lazy.js',
  'utils/version.js',
].map((file) => resolve(dist, file)));

// Keep shared modules in the tsc output tree for MCP, desktop and workers.
// Plugins also share the same Commander instance as the CLI.
await build({
  input: entry,
  platform: 'node',
  plugins: [{
    name: 'cli-entry-boundary',
    resolveId(source, importer) {
      if (!importer) return;
      if (!source.startsWith('.')) {
        if (!isAbsolute(source)) return { id: source, external: true };
        return;
      }

      const file = resolve(dirname(importer), source);
      if (file.startsWith(dist) && !bundledModules.has(file)) {
        return { id: file, external: 'relative' };
      }
    },
  }],
  output: { file: entry, format: 'esm', sourcemap: true },
});
