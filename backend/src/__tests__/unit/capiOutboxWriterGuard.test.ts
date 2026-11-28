import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';

/**
 * M8b-T15 (COD-230) guard, like the T06 status guard. Rows of `meta_capi_events` are written in one place:
 * `writeCapiEventRows` in services/metaCapiEventRows.ts. It skips orders from before M8b, sets one event id per
 * order and event, and ignores a repeat. Any other `<x>.metaCapiEvent.create / createMany / upsert` call would
 * bypass those rules. Static scan of backend/src (tests excluded).
 */

const SRC = path.resolve(__dirname, '../..');
const ALLOWED = new Set(['services/metaCapiEventRows.ts']);
const WRITES = new Set(['create', 'createMany', 'createManyAndReturn', 'upsert']);

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : walk(p);
    return p.endsWith('.ts') && !p.endsWith('.d.ts') ? [p] : [];
  });

/** `file:line` of every `<x>.metaCapiEvent.<write>(...)` call outside the allowed file. */
function findWrites(file: string, text: string): string[] {
  const out: string[] = [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression;
      const target = method.expression;
      if (WRITES.has(method.name.text) && ts.isPropertyAccessExpression(target) && target.name.text === 'metaCapiEvent') {
        out.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe('meta_capi_events writer guard (COD-230)', () => {
  it('only writeCapiEventRows creates outbox rows', () => {
    const found = walk(SRC).flatMap((f) => {
      const rel = path.relative(SRC, f).split(path.sep).join('/');
      return ALLOWED.has(rel) ? [] : findWrites(rel, fs.readFileSync(f, 'utf8'));
    });
    expect(found).toEqual([]);
  });

  it('the scan sees a direct write (so the guard cannot pass by finding nothing)', () => {
    expect(findWrites('x.ts', 'await tx.metaCapiEvent.createMany({ data: [] });')).toEqual(['x.ts:1']);
    expect(findWrites('x.ts', 'await prisma.metaCapiEvent.create({ data });')).toEqual(['x.ts:1']);
    expect(findWrites('x.ts', 'await prisma.metaCapiEvent.findMany({});')).toEqual([]);
  });

  it('the allowed file still holds the one write', () => {
    const text = fs.readFileSync(path.join(SRC, 'services/metaCapiEventRows.ts'), 'utf8');
    expect(findWrites('services/metaCapiEventRows.ts', text)).toHaveLength(1);
  });
});
