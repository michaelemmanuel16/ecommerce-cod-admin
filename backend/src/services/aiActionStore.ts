import { AuditChannel } from '@prisma/client';
import prisma from '../utils/prisma';
import { AppError } from '../middleware/errorHandler';
import { redactSecrets } from './auditService';

/**
 * M12-T02: the two AiAction writes the tool registry needs. They live apart from aiActionService, which imports the registry.
 * Run both inside the caller's tenant context.
 */

export interface ProposalInput {
  tenantId: string;
  tool: string;
  input: unknown;
  preview: unknown;
  staleKey: unknown;
  proposerId: number;
  keyId: string | null;
  roleId: number | null;
  channel: AuditChannel;
}

/** F9: the most proposals one key may have waiting at once. */
export const MAX_OPEN_PROPOSALS = 50;

/** Proposals of this key (or of this agent user when the call has no key) that still wait. Run in the caller's tenant context. */
export const countOpenProposals = (keyId: string | null, proposerId: number): Promise<number> =>
  prisma.aiAction.count({ where: { status: 'proposed', ...(keyId ? { keyId } : { proposerId }) } });

/**
 * Save a proposal (status proposed). Input, preview and stale key are stored as plain JSON, through the same redaction the audit rows use (F4).
 * If redaction would change the input (a value that looks like a secret), the confirm would run something else than the agent asked for, so
 * the proposal is refused instead.
 */
export const createProposal = (p: ProposalInput) => {
  const input = redactSecrets(p.input);
  if (JSON.stringify(input) !== JSON.stringify(p.input)) {
    throw new AppError('A value in this change looks like a secret, so it cannot be saved for a confirm. Remove it and try again.', 400);
  }
  return prisma.aiAction.create({
    data: {
      tenantId: p.tenantId,
      tool: p.tool,
      input: input as never,
      preview: redactSecrets(p.preview) as never,
      staleKey: redactSecrets(p.staleKey) as never,
      proposerId: p.proposerId,
      keyId: p.keyId,
      roleId: p.roleId,
      channel: p.channel,
    },
    select: { id: true },
  });
};

/** True when the action exists in this tenant, is for this tool and has been confirmed (the only state a re-run may start from). */
export async function isConfirmedFor(actionId: string, tool: string): Promise<boolean> {
  return (await prisma.aiAction.count({ where: { id: actionId, tool, status: 'confirmed' } })) > 0;
}
