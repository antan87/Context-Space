#!/usr/bin/env node
/**
 * Keeps new tangles out: a part of the app may use only the parts that docs/parts.md lists for it, and no new file may join
 * an import loop. An agent's id ("claude", "codex") may be written only where that agent's own facts live; other code asks the
 * registry or the catalogue. What was wrong when the check was added is in scripts/boundaries-known.json, a list that may only shrink.
 *
 *   npm run check:boundaries                checks
 *   npm run check:boundaries -- --update    takes what is gone off the list
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = 'docs/parts.md';
const KNOWN = 'scripts/boundaries-known.json';
const SOURCES = ['src', 'gui/src'];
const AGENT_IDS = 'src/shared/harness-ids.ts';
/** Where each agent has its own entry or file. docs/adding-a-harness.md describes them. */
const AGENT_HOMES = [AGENT_IDS, 'src/harnesses', 'src/agent/acp/harnesses', 'src/agent/acp/catalogue.ts', 'src/agent/antigravity-mcp.ts',
  'src/core/sessions/readers', 'src/core/app/agent-mcp.ts', 'src/generators', 'gui/src/harnesses'];
/** Tests may use anything. */
const isTest = (file) => /\.test\.tsx?$|^src\/test-setup\.ts$|^src\/test-support\//.test(file);

/** The table in docs/parts.md: every part with its folders and files, and the parts it may use. */
export function readParts(markdown) {
  const parts = new Map();
  for (const line of markdown.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    const where = [...(cells[2] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    if (cells.length !== 6 || !where.length) continue;
    if (parts.has(cells[1])) throw new Error(`${PAGE} lists the part "${cells[1]}" twice.`);
    parts.set(cells[1], { where, mayUse: cells[4] === 'nothing' ? [] : cells[4].split(/\s+/) });
  }
  if (!parts.size) throw new Error(`${PAGE} has no table of parts.`);
  const above = new Set(parts.keys());
  for (const [name, { mayUse }] of parts) {
    // Every part uses only parts listed before it, so the table cannot allow two parts to use each other.
    above.delete(name);
    for (const used of mayUse) {
      if (!parts.has(used)) throw new Error(`${PAGE}: "${name}" may use "${used}", which is not a part.`);
      if (used === name || above.has(used)) throw new Error(`${PAGE}: "${name}" may use "${used}", which must come before it in the table.`);
    }
  }
  return parts;
}

/** The part a file belongs to: the longest folder or file name that matches. */
export function partOf(file, parts) {
  let found = null; let length = 0;
  for (const [name, { where }] of parts) {
    for (const place of where) {
      if ((file === place || file.startsWith(`${place}/`)) && place.length > length) { found = name; length = place.length; }
    }
  }
  return found;
}

/** What a file imports from this repository. `runs` is false for a type, and for an `import()` inside a function. */
export function importsOf(file, text) {
  const found = [];
  const add = (name, runs) => { if (name?.startsWith('.')) found.push({ name, runs }); };
  const onlyTypes = (clause) => Boolean(clause && (clause.isTypeOnly
    || (!clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)
      && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((item) => item.isTypeOnly))));
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier.text, !onlyTypes(node.importClause));
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier) add(node.moduleSpecifier.text, !node.isTypeOnly);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) add(node.arguments[0].text, false);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal.text, false);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

/** The agents' ids, read from the file that lists them. */
export function readAgentIds(text) {
  const list = /HARNESS_IDS = \[([^\]]*)\]/.exec(text)?.[1] ?? '';
  const ids = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  if (!ids.length) throw new Error(`${AGENT_IDS} lists no agents.`);
  return ids;
}

/** How often a file writes an agent's id as a text or a type. Comments, imports and property names do not count. */
export function agentNamesIn(file, text, ids) {
  let count = 0;
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) && ids.includes(node.text)) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return count;
}

/** Every file outside the agents' own places that writes an agent's id, with how often. */
export function findAgentNames(files, ids) {
  const found = {};
  for (const [file, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (AGENT_HOMES.some((home) => file === home || file.startsWith(`${home}/`))) continue;
    const count = agentNamesIn(file, text, ids);
    if (count) found[file] = count;
  }
  return found;
}

/** Files that write an agent's id more often than the list allows, and files that need less than it allows. */
export function compareNames(found, known) {
  return {
    moreNames: Object.keys(found).filter((file) => found[file] > (known[file] ?? 0)),
    fewerNames: Object.keys(known).filter((file) => (found[file] ?? 0) < known[file]),
  };
}

/** Groups of files that import each other in a loop, each sorted by name. */
export function findLoops(graph) {
  const index = new Map(); const low = new Map(); const stack = []; const open = new Set(); const loops = [];
  const visit = (file) => {
    index.set(file, index.size); low.set(file, index.get(file)); stack.push(file); open.add(file);
    for (const next of graph.get(file) ?? []) {
      if (!index.has(next)) { visit(next); low.set(file, Math.min(low.get(file), low.get(next))); }
      else if (open.has(next)) low.set(file, Math.min(low.get(file), index.get(next)));
    }
    if (low.get(file) !== index.get(file)) return;
    const group = [];
    let last;
    do { last = stack.pop(); open.delete(last); group.push(last); } while (last !== file);
    if (group.length > 1) loops.push(group.sort());
  };
  for (const file of graph.keys()) if (!index.has(file)) visit(file);
  return loops.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

/** Reads the source and answers which imports break the table, which files form loops, and which files have no part. */
export function inspect(files, parts) {
  const exists = new Set(files.keys());
  const resolve = (from, name) => {
    const plain = path.posix.join(path.posix.dirname(from), name);
    const base = plain.replace(/\.jsx?$/, '');
    return [plain, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((candidate) => exists.has(candidate));
  };
  const uses = new Set(); const graph = new Map(); const homeless = [];
  for (const [file, text] of files) {
    const part = partOf(file, parts);
    if (!part) homeless.push(file);
    const next = new Set();
    for (const { name, runs } of importsOf(file, text)) {
      const target = resolve(file, name);
      if (!target || target === file) continue;
      if (runs) next.add(target);
      const used = partOf(target, parts);
      if (part && used && used !== part && !parts.get(part).mayUse.includes(used)) uses.add(`${file} -> ${target}`);
    }
    graph.set(file, next);
  }
  return { uses: [...uses].sort(), loops: findLoops(graph), homeless };
}

/** What is new since the list was made, and what is gone from it. */
export function compare(found, known) {
  const loopOf = new Map(known.loops.flatMap((loop, index) => loop.map((file) => [file, index])));
  const inLoop = new Set(found.loops.flat());
  return {
    newUses: found.uses.filter((use) => !known.uses.includes(use)),
    goneUses: known.uses.filter((use) => !found.uses.includes(use)),
    // A loop may keep or lose files. It may not gain one, and two loops may not become one.
    newLoops: found.loops.filter((loop) => new Set(loop.map((file) => loopOf.get(file) ?? file)).size > 1),
    goneFromLoops: known.loops.flat().filter((file) => !inLoop.has(file)),
  };
}

function readSources() {
  const files = new Map();
  for (const folder of SOURCES) {
    for (const entry of fs.readdirSync(path.join(ROOT, folder), { recursive: true, withFileTypes: true })) {
      const file = path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
      if (entry.isFile() && /\.tsx?$/.test(file) && !file.endsWith('.d.ts') && !isTest(file)) files.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8'));
    }
  }
  return files;
}

function main() {
  const parts = readParts(fs.readFileSync(path.join(ROOT, PAGE), 'utf8'));
  const sources = readSources();
  const found = inspect(sources, parts);
  const names = findAgentNames(sources, readAgentIds(sources.get(AGENT_IDS) ?? ''));
  const knownFile = path.join(ROOT, KNOWN);
  const known = JSON.parse(fs.readFileSync(knownFile, 'utf8'));
  const { newUses, goneUses, newLoops, goneFromLoops } = compare(found, known);
  const { moreNames, fewerNames } = compareNames(names, known.agentNames);
  const say = (title, lines) => { if (lines.length) console.error(`${title}\n${lines.map((line) => `  ${line}`).join('\n')}\n`); };
  say(`These files belong to no part. Add their folder to ${PAGE}:`, found.homeless);
  say(`These imports are not allowed. ${PAGE} says which part may use which:`, newUses.map((use) => {
    const [from, to] = use.split(' -> ');
    return `${use}   (${partOf(from, parts)} may not use ${partOf(to, parts)})`;
  }));
  const loopOf = new Set(known.loops.flat());
  say('These files now import each other in a loop:', newLoops.map((loop) => {
    const joined = loop.filter((file) => !loopOf.has(file));
    return joined.length && joined.length < loop.length ? `${joined.join(', ')} joined a loop of ${loop.length} files` : loop.join(', ');
  }));
  say('These files name an agent in shared code. Give the agent a field in src/harnesses/registry.ts (or gui/src/harnesses/catalogue.ts) and ask for that:',
    moreNames.map((file) => `${file}   (${names[file]} times, ${known.agentNames[file] ?? 0} allowed)`));
  if (found.homeless.length || newUses.length || newLoops.length || moreNames.length) { process.exitCode = 1; return; }
  if (goneUses.length || goneFromLoops.length || fewerNames.length) {
    if (!process.argv.includes('--update')) {
      say(`Good news: these are gone. Take them off the list with "npm run check:boundaries -- --update":`, [...goneUses, ...goneFromLoops.map((file) => `${file} (no longer in a loop)`), ...fewerNames.map((file) => `${file} (names agents less often)`)]);
      process.exitCode = 1;
      return;
    }
    fs.writeFileSync(knownFile, `${JSON.stringify({ about: known.about, uses: found.uses, loops: found.loops, agentNames: names }, null, 2)}\n`);
  }
  console.log(`PASS  No new tangles. Still to untangle: ${found.uses.length} imports, and ${found.loops.flat().length} files in ${found.loops.length} loops, and agent names in ${Object.keys(names).length} shared files.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
