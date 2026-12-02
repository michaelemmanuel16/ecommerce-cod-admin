/**
 * Owner rule (pre-launch QA, 1 Dec 2026): no exclamation marks in UI text. A line scan of frontend/src for a "!" that ends a word
 * and sits before a quote, a tag or the next word ("Welcome back, Ada!", "Oops! Something"). A TypeScript non-null "!" is
 * followed by "." "(" "[" or an operator, so it does not match.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const SRC = path.resolve(__dirname, '..');
const BANG = /[A-Za-z]{2,}!(?![=.[(])(?=\s*(['"`<]|[A-Za-z]))/;

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__tests__' || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) files(full, out);
    else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(full);
  }
  return out;
}

describe('no exclamation marks in UI text', () => {
  it('finds none in frontend/src', () => {
    const hits: string[] = [];
    for (const f of files(SRC)) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        if (BANG.test(line)) hits.push(`${path.relative(SRC, f)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
