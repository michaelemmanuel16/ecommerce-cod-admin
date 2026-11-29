import { AuditChannel } from '@prisma/client';
import prisma from '../utils/prisma';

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

/** Save a proposal (status proposed). Input, preview and stale key are stored as plain JSON. */
export const createProposal = (p: ProposalInput) =>
  prisma.aiAction.create({
    data: {
      tenantId: p.tenantId,
      tool: p.tool,
      input: p.input as never,
      preview: p.preview as never,
      staleKey: p.staleKey as never,
      proposerId: p.proposerId,
      keyId: p.keyId,
      roleId: p.roleId,
      channel: p.channel,
    },
    select: { id: true },
  });

/** True when the action exists in this tenant, is for this tool and has been confirmed (the only state a re-run may start from). */
export async function isConfirmedFor(actionId: string, tool: string): Promise<boolean> {
  return (await prisma.aiAction.count({ where: { id: actionId, tool, status: 'confirmed' } })) > 0;
}
