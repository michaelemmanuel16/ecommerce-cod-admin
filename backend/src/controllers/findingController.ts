import { Response } from 'express';
import { AuthRequest } from '../types';
import { AppError } from '../middleware/errorHandler';
import { acceptPayoutFindings, listFindingItems, listFindings, updateFinding } from '../services/findingService';
import { getLedgerGapDetail } from '../services/ledgerGapDetailService';
import { acceptPayoutSchema, findingListQuerySchema, findingPatchSchema } from '../validators/findingSchema';
import { formatIssues } from '../tools/shared';

const idOf = (value: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new AppError('Finding ID must be a positive whole number', 400);
  return n;
};

/** GET /api/findings?type&status&assigneeId&page&limit: the Findings list (F-909). assigneeId=none lists the unassigned. */
export const list = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = findingListQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.json(await listFindings(parsed.data));
};

/** GET /api/findings/items: the same filters, with the Findings of one payout as one item. */
export const items = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = findingListQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.json(await listFindingItems(parsed.data));
};

/** POST /api/findings/payouts/:id/accept { findingIds, explanation }: explain every open Finding of a payout at once. Never a write-off. */
export const acceptPayout = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = acceptPayoutSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.json(await acceptPayoutFindings(req.user!, idOf(req.params.id), parsed.data));
};

/** PATCH /api/findings/:id { assigneeId?, status?, explanation? }: assign, explain or write off. */
export const update = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = findingPatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.json({ finding: await updateFinding(req.user!, idOf(req.params.id), parsed.data) });
};

/** GET /api/findings/:id/detail: the orders behind a ledger_gap Finding (read only). Other types give 400. */
export const detail = async (req: AuthRequest, res: Response): Promise<void> => {
  res.json(await getLedgerGapDetail(idOf(req.params.id)));
};
