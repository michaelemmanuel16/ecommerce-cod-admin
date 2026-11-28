import { describe, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';

/**
 * M8b-T06 (COD-201) guard. Order.status has one writer: `transitionOrder` in orderStateMachine.ts. The Meta CAPI
 * OrderConfirmed / OrderDelivered rows are written there, so any other code that sets an order's status would
 * move an order to confirmed or delivered with no event row.
 *
 * Static scan of backend/src (tests excluded) for calls on `<x>.order`:
 *  - update / updateMany / upsert whose data sets `status` (filters in `where` are fine);
 *  - create / createMany whose data sets `status`: only the entries in CREATE_ALLOWED may;
 *  - update data that is not an object literal, or spreads another object: only the entries in DYNAMIC_DATA_ALLOWED may
 *    (a spread hides the keys, so the keys are checked by reading the code and listed here with the reason);
 *  - raw SQL `UPDATE orders SET ... status = ...`.
 */

const SRC = path.resolve(__dirname, '../..');
const STATE_MACHINE = 'services/orderStateMachine.ts';

/** Create paths that may set `status`. A path that creates an order already confirmed also writes the OrderConfirmed row. */
export const CREATE_ALLOWED: Record<string, string> = {
  'services/paymentSettlementService.ts': 'prepaid order created confirmed; writes the OrderConfirmed row (COD-201)',
  'services/publicOrderService.ts': 'checkout COD order created at pending_confirmation',
  'services/orderService.ts': 'bulk import creates at pending_confirmation, then moves it through transitionOrder',
  'scripts/seed.ts': 'dev seed script, not a runtime path (seed orders have no attributionQuality, so they never send)',
};

/** Update calls whose data the scan cannot read key by key. */
export const DYNAMIC_DATA_ALLOWED: Record<string, string> = {
  'services/orderSideEffects.ts': 'GL link update spreads a conditional { revenueRecognized: true }, no status',
  'services/orderService.ts': 'editOrder spreads plan.orderData, built from a fixed key list that has no status (planEdit)',
};

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : walk(p);
    return p.endsWith('.ts') && !p.endsWith('.d.ts') ? [p] : [];
  });

const keyName = (p: ts.ObjectLiteralElementLike): string | undefined =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;

const prop = (obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined => {
  const found = obj.properties.find((p) => keyName(p) === name);
  if (!found) return undefined;
  if (ts.isPropertyAssignment(found)) return found.initializer;
  return found.name as unknown as ts.Expression; // shorthand
};

type Finding = { file: string; kind: 'status-update' | 'status-create' | 'dynamic-data' | 'raw-sql'; line: number };

/** Does this data object set `status`? Looks one level into `update: {}` / `create: {}` (upsert, nested writes). */
function setsStatus(data: ts.Expression | undefined): { status: boolean; dynamic: boolean } {
  if (!data) return { status: false, dynamic: false };
  if (!ts.isObjectLiteralExpression(data)) return { status: false, dynamic: true };
  let status = false;
  let dynamic = false;
  for (const p of data.properties) {
    if (ts.isSpreadAssignment(p)) { dynamic = true; continue; }
    if (keyName(p) === 'status') status = true;
  }
  return { status, dynamic };
}

export function scan(file: string, source: string): Finding[] {
  const rel = path.relative(SRC, file);
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out: Finding[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isPropertyAccessExpression(node.expression.expression) && node.expression.expression.name.text === 'order'
    ) {
      const method = node.expression.name.text;
      const arg = node.arguments[0];
      const args = arg && ts.isObjectLiteralExpression(arg) ? arg : undefined;
      if (method === 'update' || method === 'updateMany') {
        const { status, dynamic } = setsStatus(args && prop(args, 'data'));
        if (status) out.push({ file: rel, kind: 'status-update', line: lineOf(node) });
        else if (dynamic || !args) out.push({ file: rel, kind: 'dynamic-data', line: lineOf(node) });
      } else if (method === 'upsert' && args) {
        for (const branch of ['update', 'create']) {
          const { status, dynamic } = setsStatus(prop(args, branch));
          if (status) out.push({ file: rel, kind: branch === 'create' ? 'status-create' : 'status-update', line: lineOf(node) });
          else if (dynamic) out.push({ file: rel, kind: 'dynamic-data', line: lineOf(node) });
        }
      } else if ((method === 'create' || method === 'createMany') && args) {
        const data = prop(args, 'data');
        const items = data && ts.isArrayLiteralExpression(data) ? data.elements : data ? [data] : [];
        if (items.some((d) => setsStatus(d).status)) out.push({ file: rel, kind: 'status-create', line: lineOf(node) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  const raw = /update\s+"?orders"?\b[^;`]*?\bset\b([^;`]*)/gi;
  for (let m = raw.exec(source); m; m = raw.exec(source)) {
    const set = m[1].split(/\bwhere\b/i)[0];
    if (/(^|[\s,])status\s*=/i.test(set)) out.push({ file: rel, kind: 'raw-sql', line: source.slice(0, m.index).split('\n').length });
  }
  return out;
}

describe('only transitionOrder writes Order.status (M8b guard)', () => {
  const findings = walk(SRC)
    .filter((f) => path.relative(SRC, f) !== STATE_MACHINE)
    .flatMap((f) => scan(f, fs.readFileSync(f, 'utf8')));

  it('no file other than orderStateMachine.ts sets status in an order update, updateMany, upsert or raw UPDATE', () => {
    const bad = findings.filter((f) => f.kind === 'status-update' || f.kind === 'raw-sql');
    expect(bad).toEqual([]);
  });

  it('only the listed create paths set status on an order create', () => {
    const bad = findings.filter((f) => f.kind === 'status-create' && !(f.file in CREATE_ALLOWED));
    expect(bad).toEqual([]);
  });

  it('only the listed update calls hide their data keys behind a spread or a variable', () => {
    const bad = findings.filter((f) => f.kind === 'dynamic-data' && !(f.file in DYNAMIC_DATA_ALLOWED));
    expect(bad).toEqual([]);
  });

  it('every allow-list entry is still needed (a stale entry is deleted)', () => {
    for (const file of Object.keys(CREATE_ALLOWED)) expect(findings.some((f) => f.file === file && f.kind === 'status-create')).toBe(true);
    for (const file of Object.keys(DYNAMIC_DATA_ALLOWED)) expect(findings.some((f) => f.file === file && f.kind === 'dynamic-data')).toBe(true);
  });

  it('the scan sees a status write (catches a planted one)', () => {
    const f = path.join(SRC, 'services/planted.ts');
    const hit = scan(f, "await tx.order.update({ where: { id }, data: { status: 'delivered' } });\nawait tx.order.updateMany({ where: {}, data: { status } });")
      .concat(scan(f, "await prisma.order.upsert({ where: {}, create: {}, update: { status: 'confirmed' } });"))
      .concat(scan(f, 'await tx.$executeRaw`UPDATE orders SET status = \'confirmed\' WHERE id = 1`;'));
    expect(hit.map((h) => h.kind)).toEqual(['status-update', 'status-update', 'status-update', 'raw-sql']);
  });

  it('a status in a where filter is not a write', () => {
    expect(scan(path.join(SRC, 'services/x.ts'), "await tx.order.updateMany({ where: { status: 'pending_confirmation' }, data: { updatedAt: new Date() } });")).toEqual([]);
  });
});
