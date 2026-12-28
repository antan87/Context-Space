/**
 * Preload (`node --import`) that counts the modules a process loads, leaving out Node's own, and writes the count to
 * the file named by CS_MODULE_COUNT_FILE when the process ends.
 */
import { writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const byOwner = {};
let total = 0;

/** The npm package a module belongs to, or `ContextSpace` for our own files. */
function ownerOf(url) {
  const inPackage = url.split('/node_modules/').at(-1);
  if (inPackage === url) return 'ContextSpace';
  return inPackage.split('/').slice(0, inPackage.startsWith('@') ? 2 : 1).join('/');
}

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('node:') && url !== import.meta.url) {
      total += 1;
      const owner = ownerOf(url);
      byOwner[owner] = (byOwner[owner] ?? 0) + 1;
    }
    return nextLoad(url, context);
  },
});

process.on('exit', () => writeFileSync(process.env.CS_MODULE_COUNT_FILE, JSON.stringify({ total, byOwner })));

if (typeof process.send === 'function') {
  process.on('message', (message) => {
    if (message === 'flush-and-exit') process.exit(0);
  });
}
