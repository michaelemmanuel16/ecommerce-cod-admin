import { expect } from '@jest/globals';

/**
 * M12-T15 (B1): what a store owner reads on the card must be plain. Every M12 write tool test runs its proposal preview through this
 * check: the summary and the before and after hold no snake_case or camelCase word, no id label, no empty "-" value; money has the
 * currency sign (the test tenant pays in GHS, so "GH₵").
 */
const CAMEL = /\b[a-z]+[A-Z][A-Za-z]*\b/;
const SNAKE = /\b[a-z]+_[a-z_]+\b/;
const ID_LABEL = /\b(id|ids)\s*:/i;
const EMPTY = /(^|[:,]\s*)-\s*($|,)/;

/** Every "label: value" line and every text of a before or after side, as the card prints them. */
export function cardTexts(preview: { summary: string; before?: unknown; after?: unknown }): string[] {
  const out: string[] = [preview.summary];
  const walk = (v: unknown, label?: string) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) { v.forEach((x) => walk(x, label)); return; }
    if (typeof v === 'object') { Object.entries(v).forEach(([k, x]) => walk(x, k)); return; }
    out.push(label ? `${label}: ${String(v)}` : String(v));
  };
  walk(preview.before);
  walk(preview.after);
  return out;
}

/** The write tools whose summary always names an amount. */
const MONEY_TOOLS = ['expense_add', 'shipment_create', 'shipment_receive', 'collection_verify', 'deposit_create', 'partner_payout_record', 'partner_payout_line_link'];

export function expectPlainPreview(tool: string, preview: { summary: string; before?: unknown; after?: unknown }, opts: { money?: boolean } = {}): void {
  const texts = cardTexts(preview);
  for (const t of texts) {
    expect({ tool, text: t, camel: CAMEL.test(t) }).toMatchObject({ camel: false });
    expect({ tool, text: t, snake: SNAKE.test(t) }).toMatchObject({ snake: false });
    expect({ tool, text: t, idLabel: ID_LABEL.test(t) }).toMatchObject({ idLabel: false });
    expect({ tool, text: t, empty: EMPTY.test(t) }).toMatchObject({ empty: false });
  }
  // a summary that says nothing changes names no amount
  const nothing = /already|Nothing will change|No change|recorded before|changes nothing/i.test(preview.summary);
  if (opts.money ?? (MONEY_TOOLS.includes(tool) && !nothing)) expect({ tool, summary: preview.summary }).toEqual({ tool, summary: expect.stringContaining('GH₵') });
  // a hidden field name never shows as a label
  expect(JSON.stringify([preview.before, preview.after])).not.toMatch(/"(source|subjectType|subjectId|[a-zA-Z]+Id)":/);
}
