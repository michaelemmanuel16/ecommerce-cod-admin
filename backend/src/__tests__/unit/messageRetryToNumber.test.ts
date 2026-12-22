import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { prismaMock } from '../mocks/prisma.mock';
import '../mocks/logger.mock';

const sendMock = jest.fn<(...a: any[]) => Promise<any>>();
jest.mock('../../services/messaging/messageSender', () => ({ messageSender: { send: (...a: any[]) => sendMock(...a) } }));
const optedOutMock = jest.fn<(...a: any[]) => Promise<boolean>>();
jest.mock('../../services/messaging/optOutService', () => ({ isOptedOut: (...a: any[]) => optedOutMock(...a) }));

import { resendAsSms, retryMessage } from '../../services/messaging/messageActions';
import { retry } from '../../controllers/messageActionsController';
import { knownNumbersOf } from '../../services/messaging/messageLogQuery';

const actor = { id: 1, role: 'admin' as const };
const failed = (over: Record<string, unknown> = {}) => ({
  id: 7, tenantId: 't1', direction: 'outbound', channel: 'whatsapp', status: 'failed', errorMessage: 'not on whatsapp',
  messageBody: 'Your order is out', templateName: null, orderId: 5, customerId: 9, conversationId: 3, inReplyToId: null,
  retryOfId: null, fallbackOfId: null, metadata: { to: '233241110000' },
  customer: { phoneNumber: '+233241110000', smsOptOut: false, whatsappOptOut: false, emailOptOut: false },
  ...over,
});

describe('retryMessage to a different number', () => {
  beforeEach(() => {
    sendMock.mockReset().mockResolvedValue({ messageLogId: 8, status: 'sent', sent: true, skipped: false });
    optedOutMock.mockReset().mockResolvedValue(false);
    (prismaMock.messageLog.findFirst as any).mockReset().mockResolvedValue(failed());
  });

  it('sends to the new number, formatted, with the same body and links', async () => {
    await retryMessage(7, actor, { to: '+233 24 555 0182'.replace(/\s/g, ''), canEditCustomer: true });
    const input = sendMock.mock.calls[0][0];
    expect(input).toMatchObject({
      channel: 'whatsapp', to: '233245550182', body: 'Your order is out', orderId: 5, customerId: 9, conversationId: 3, retryOfId: 7,
    });
    expect(optedOutMock).toHaveBeenCalledWith('t1', 'whatsapp', '233245550182', 9);
  });

  it('refuses when the new number opted out, and sends nothing', async () => {
    optedOutMock.mockResolvedValue(true);
    await expect(retryMessage(7, actor, { to: '233245550182', canEditCustomer: true })).rejects.toMatchObject({ statusCode: 409 });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('refuses an email with a number: 400', async () => {
    (prismaMock.messageLog.findFirst as any).mockResolvedValue(failed({ channel: 'email' }));
    await expect(retryMessage(7, actor, { to: '233245550182', canEditCustomer: true })).rejects.toMatchObject({ statusCode: 400 });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('refuses a new number without the right to edit customers: 403, nothing sent', async () => {
    await expect(retryMessage(7, actor, { to: '233245550182', saveAsAlternate: true })).rejects.toMatchObject({ statusCode: 403 });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('sends to a number already on the customer without that right', async () => {
    const row = failed();
    (prismaMock.messageLog.findFirst as any).mockResolvedValue({ ...row, customer: { ...row.customer, alternatePhone: '0245550182' } });
    await retryMessage(7, actor, { to: '233245550182' });
    expect(sendMock.mock.calls[0][0]).toMatchObject({ to: '233245550182' });
  });

  it('without a number it sends to the number on the failed row, as before', async () => {
    await retryMessage(7, actor);
    expect(sendMock.mock.calls[0][0]).toMatchObject({ to: '233241110000', retryOfId: 7 });
    expect(optedOutMock).toHaveBeenCalledWith('t1', 'whatsapp', '233241110000', 9);
  });
});

describe('saving the new number as the alternative phone', () => {
  const fakeTx = () => ({
    $executeRaw: jest.fn<(...a: any[]) => Promise<any>>().mockResolvedValue(1),
    messageLog: { findFirst: jest.fn<(...a: any[]) => Promise<any>>().mockResolvedValue(null), findMany: jest.fn<(...a: any[]) => Promise<any>>().mockResolvedValue([]) },
    customer: { updateMany: jest.fn<(...a: any[]) => Promise<any>>().mockResolvedValue({ count: 1 }) },
  });
  const runGate = async (opts: { to?: string; saveAsAlternate?: boolean }, tx = fakeTx()) => {
    sendMock.mockReset().mockResolvedValue({ messageLogId: 8, status: 'sent', sent: true, skipped: false });
    optedOutMock.mockReset().mockResolvedValue(false);
    (prismaMock.messageLog.findFirst as any).mockReset().mockResolvedValue(failed());
    await retryMessage(7, actor, { canEditCustomer: true, ...opts });
    await sendMock.mock.calls[0][1](tx);
    return tx;
  };

  it('fills only an empty alternative phone (the update is filtered on alternatePhone null), tenant scoped', async () => {
    const tx = await runGate({ to: '0245550182', saveAsAlternate: true });
    expect(tx.customer.updateMany).toHaveBeenCalledTimes(1);
    const arg = tx.customer.updateMany.mock.calls[0][0];
    expect(arg.where).toMatchObject({ id: 9, tenantId: 't1', alternatePhone: null });
    expect(arg.data.alternatePhone).toMatch(/^\+\d+$/);
  });

  it('does not save when the box is off', async () => {
    const tx = await runGate({ to: '233245550182', saveAsAlternate: false });
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
  });

  it('does not save when no number is given', async () => {
    const tx = await runGate({ saveAsAlternate: true });
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
  });

  it('does not save when a gate refuses (already retried)', async () => {
    const tx = fakeTx();
    tx.messageLog.findFirst.mockResolvedValue({ id: 99 });
    await expect(runGate({ to: '233245550182', saveAsAlternate: true }, tx)).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
  });

  it('does not save the main phone as the alternative', async () => {
    const tx = await runGate({ to: '233241110000', saveAsAlternate: true });
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
  });
});

describe('knownNumbersOf', () => {
  it('lists the alternative then the main phone, never the number that failed', () => {
    expect(knownNumbersOf({ phoneNumber: '+233241110000', alternatePhone: '0244000111' }, '233241110000')).toEqual([
      { label: 'Alternative phone', phone: '0244000111' },
    ]);
  });
  it('removes duplicates after formatting', () => {
    const r = knownNumbersOf({ phoneNumber: '+233245550182', alternatePhone: '0245550182' }, '233249999999');
    expect(r).toHaveLength(1);
    expect(r[0].label).toBe('Alternative phone');
  });
  it('is empty with no customer or when both numbers are the failed one', () => {
    expect(knownNumbersOf(undefined, '233241110000')).toEqual([]);
    expect(knownNumbersOf({ phoneNumber: '233241110000', alternatePhone: '+233241110000' }, '233241110000')).toEqual([]);
  });
});

describe('POST /api/messages/:id/retry body', () => {
  const run = async (body: unknown) => {
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    await retry({ params: { id: '7' }, body, user: { id: 1, role: 'admin' } } as any, res, next as any);
    return { res, next };
  };
  beforeEach(() => {
    sendMock.mockReset().mockResolvedValue({ messageLogId: 8, status: 'sent', sent: true, skipped: false });
    optedOutMock.mockReset().mockResolvedValue(false);
    (prismaMock.messageLog.findFirst as any).mockReset().mockResolvedValue(failed());
  });

  it.each(['abc', '12345', '+1234567890123456', '', 5])('a bad number (%p) is 400 and nothing is sent', async (to) => {
    const { next, res } = await run({ to });
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 400 });
    expect(res.json).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('saveAsAlternate must be true or false', async () => {
    const { next } = await run({ to: '233245550182', saveAsAlternate: 'yes' });
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 400 });
  });

  it('a good number is passed to the service', async () => {
    const { res } = await run({ to: ' +233245550182 ' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendMock.mock.calls[0][0]).toMatchObject({ to: '233245550182' });
  });

  it('no body keeps today\'s behaviour', async () => {
    const { res } = await run(undefined);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendMock.mock.calls[0][0]).toMatchObject({ to: '233241110000' });
  });
});

describe('a photo row is never sent again', () => {
  beforeEach(() => {
    sendMock.mockReset();
    (prismaMock.messageLog.findFirst as any).mockReset()
      .mockResolvedValue(failed({ messageBody: '[image]', metadata: { to: '233241110000', media: { kind: 'image', mimeType: 'image/jpeg' } } }));
  });

  it('refuses retry and resend as SMS with 409', async () => {
    const refused = { statusCode: 409, errorCode: 'MESSAGE_HAS_MEDIA' };
    await expect(retryMessage(7, actor)).rejects.toMatchObject(refused);
    await expect(resendAsSms(7, actor)).rejects.toMatchObject(refused);
    expect(sendMock).not.toHaveBeenCalled();
  });
});
