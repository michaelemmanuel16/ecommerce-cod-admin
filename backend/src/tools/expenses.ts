import { z } from 'zod';
import { defineTool, registerToolDef } from './registry';
import { AppError } from '../middleware/errorHandler';
import { EXPENSE_CATEGORIES, EXPENSE_PAID_FROM } from '../config/expenseCategories';
import financialService, { CLOSED_MONTH_NOTICE, closedBefore } from '../services/financialService';
import * as Money from '../utils/money';
import { actorOfCtx, withCurrency, ymdField } from './shared';

/**
 * M12-T04: `expense_add` records an expense through the service the app route uses: one expense row and one
 * ledger entry in one transaction, with source `ai`. Money, so it always waits for a confirm.
 */

/** The day as a date at 00:00 UTC, like the app (`new Date('YYYY-MM-DD')`); a day that rolls over (2026-02-30) is refused. */
function dayOf(ymd: string): Date {
  const day = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== ymd) throw new AppError(`expenseDate "${ymd}" is not a valid calendar date`, 400);
  return day;
}

const amountField = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const m = Money.tryParse(typeof v === 'string' ? v.trim() : v);
  if (!m || m.lte(0)) {
    ctx.addIssue({ code: 'custom', message: 'amount must be a number above 0' });
    return z.NEVER;
  }
  return m;
});

registerToolDef(defineTool({
  name: 'expense_add',
  description:
    'Record a business expense and post it to the ledger (cash credited, expense debited), marked as recorded by AI. Input: category ' +
    `(${EXPENSE_CATEGORIES.join(', ')}), amount (above 0, a number or decimal string), description, expenseDate (YYYY-MM-DD), optional paidFrom (${EXPENSE_PAID_FROM.join(', ')}). ` +
    'A date in a closed month is saved and the answer carries a notice.',
  input: z.object({
    category: z.enum(EXPENSE_CATEGORIES),
    amount: amountField,
    description: z.string().trim().min(1).max(500),
    expenseDate: ymdField,
    paidFrom: z.enum(EXPENSE_PAID_FROM).optional(),
  }),
  kind: 'write',
  money: true,
  preview: async (input) => {
    dayOf(input.expenseDate);
    const amount = Money.toApi(input.amount);
    return withCurrency({
      summary: `Record an expense of ${amount}: ${input.category}, "${input.description}", dated ${input.expenseDate}${input.paidFrom ? `, paid from ${input.paidFrom}` : ''}. It posts to the ledger once.${input.expenseDate < closedBefore() ? ` ${CLOSED_MONTH_NOTICE}.` : ''}`,
      after: { category: input.category, amount, description: input.description, expenseDate: input.expenseDate, paidFrom: input.paidFrom ?? null, source: 'ai' },
    });
  },
  // A create-type tool: the targets are the values it will post, and whether the date falls in a closed month (the P&L then changes).
  staleKey: (input) => ({
    category: input.category, amount: Money.toApi(input.amount), expenseDate: input.expenseDate, paidFrom: input.paidFrom ?? null,
    closedMonth: input.expenseDate < closedBefore(),
  }),
  handler: async (input, ctx, trace) => {
    const actor = actorOfCtx(ctx);
    const { notice, ...expense } = await financialService.recordExpense({
      category: input.category,
      amount: input.amount,
      description: input.description,
      expenseDate: dayOf(input.expenseDate),
      recordedBy: String(actor.id),
      paidFrom: input.paidFrom,
      source: 'ai',
    }, actor);
    trace.resourceId = String(expense.id);
    trace.after = { expenseId: expense.id, category: expense.category, amount: Money.toApi(expense.amount), journalEntryId: expense.journalEntryId, source: 'ai' };
    return withCurrency({ expenseId: expense.id, amount: Money.toApi(expense.amount), journalEntryId: expense.journalEntryId, notice });
  },
}));
