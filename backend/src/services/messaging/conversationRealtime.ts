import { MessageChannel } from '@prisma/client';
import prisma from '../../utils/prisma';
import logger from '../../utils/logger';
import { getSocketInstance } from '../../utils/socketInstance';
import { emitConversationUpdated } from '../../sockets';
import { conversationPhone, phoneForms } from '../../utils/phone';

/**
 * Tell the open screens that a conversation changed; they load it again through the API. Sent to owner, admin and
 * manager, and to the reps who may open it (same rule as `repConversationWhere`). A socket problem never fails the caller.
 */
export async function pushConversationUpdate(
  tenantId: string,
  ref: { conversationId?: number | null; phone?: string | null },
): Promise<void> {
  try {
    const io = getSocketInstance();
    if (!io || (!ref.conversationId && !ref.phone)) return;
    const phone = ref.phone ? conversationPhone(ref.phone) : '';
    const conversation = await prisma.conversation.findFirst({
      where: ref.conversationId
        ? { id: ref.conversationId, tenantId }
        : { tenantId, channel: MessageChannel.whatsapp, phone: { in: [phone, ...phoneForms(phone)] } },
      select: { id: true, assignedToId: true, customerId: true },
    });
    if (!conversation) return;
    const orders = conversation.customerId
      ? await prisma.order.findMany({
        where: { tenantId, customerId: conversation.customerId, deletedAt: null, customerRepId: { not: null } },
        select: { customerRepId: true },
      })
      : [];
    const ids = [conversation.assignedToId, ...orders.map((o) => o.customerRepId)].filter((v): v is number => v != null);
    const reps = ids.length
      ? await prisma.user.findMany({ where: { id: { in: ids }, tenantId, role: 'sales_rep', isActive: true }, select: { id: true } })
      : [];
    emitConversationUpdated(io, tenantId, reps.map((r) => r.id), conversation.id);
  } catch (error) {
    logger.warn('Conversation: realtime push failed', { conversationId: ref.conversationId, error: error instanceof Error ? error.message : String(error) });
  }
}
