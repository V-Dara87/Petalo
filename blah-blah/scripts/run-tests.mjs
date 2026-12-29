#!/usr/bin/env node
/**
 * Run every test file in the repository.
 *
 * The old npm test script listed files by hand, so new tests were silently not
 * run (motion-tween, reference, scriptConsoleFocus, scriptErrorInfo and any
 * future file). This runner discovers them instead:
 *
 *   tests/**\/*.test.mjs
 *   src/**\/*.test.js
 *   packages/**\/tests/*.test.mjs
 *
 * Each file is spawned in its own Node process, exactly as the old explicit
 * list did, and the exit status is non-zero when any file fails.
 */
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'target', '.git']);

function collect(dir, testFile) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      found.push(...collect(path.join(dir, entry.name), testFile));
    } else if (entry.isFile() && testFile(entry.name)) {
      found.push(path.join(dir, entry.name));
    }
  }
  return found;
}

const files = [
  ...collect(path.join(root, 'tests'), (name) => name.endsWith('.test.mjs')),
  ...collect(path.join(root, 'src'), (name) => name.endsWith('.test.js')),
  ...collect(path.join(root, 'packages'), (name) => name.endsWith('.test.mjs')),
].sort();

if (files.length === 0) {
  console.error('No test files were found.');
  process.exit(1);
}

// A few at a time; each file's output is printed in one piece when it is done.
const PARALLEL = Math.max(1, Math.min(4, availableParallelism() - 1));

function runFile(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { cwd: root });
    const output = [];
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => output.push(chunk));
    child.on('error', (err) => resolve({ reason: err.message, output }));
    child.on('close', (code, signal) => resolve({ reason: code === 0 ? null : `exit ${code ?? signal}`, output }));
  });
}

const failures = [];
const queue = [...files];
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  while (queue.length > 0) {
    const file = queue.shift();
    const relative = path.relative(root, file);
    const { reason, output } = await runFile(file);
    process.stdout.write(`\n▶ ${relative}\n${Buffer.concat(output).toString('utf8')}`);
    if (reason) {
      failures.push({ relative, reason });
      console.error(`✖ ${relative} failed (${reason})`);
    }
  }
}));

console.log('');
if (failures.length > 0) {
  console.error(`✖ ${failures.length} of ${files.length} test files failed:`);
  for (const failure of failures) console.error(`  - ${failure.relative} (${failure.reason})`);
  process.exit(1);
}
console.log(`✔ ${files.length} test files passed.`);
