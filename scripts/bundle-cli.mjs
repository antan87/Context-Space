import { writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const entry = resolve(dist, 'index.js');
const desktopEntry = resolve(dist, 'desktop-server.js');
const desktopBundle = resolve(dist, 'desktop-server.bundle.js');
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

// Bundle the desktop backend's internal modules into one file so launch avoids
// resolving ~300 local ESM files, and turn on Node's compile cache BEFORE
// importing the bundle so both the bundle and external packages are cached.
await build({
  input: desktopEntry,
  platform: 'node',
  plugins: [{
    name: 'desktop-external-packages',
    resolveId(source, importer) {
      if (!importer) return;
      if (!source.startsWith('.') && !isAbsolute(source)) {
        return { id: source, external: true };
      }
    },
  }],
  output: {
    file: desktopBundle,
    format: 'esm',
    sourcemap: true,
    codeSplitting: false,
  },
});

await writeFile(
  desktopEntry,
  `import { enableCompileCache } from 'node:module';\n\nenableCompileCache();\nawait import('./desktop-server.bundle.js');\n`,
  'utf8',
);
