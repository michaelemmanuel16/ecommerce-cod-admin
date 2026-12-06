/**
 * POST /api/public/contact: the landing-page contact form. Sends one email (mocked here), writes nothing to the database.
 */
import { describe, it, expect, beforeEach } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';

const mockSend = jest.fn();
jest.mock('../../services/messaging/providers/emailProvider', () => ({
  ...jest.requireActual('../../services/messaging/providers/emailProvider'),
  emailProvider: { send: (...args: unknown[]) => mockSend(...args) },
}));

jest.setTimeout(60_000);

const body = (over: Record<string, unknown> = {}) => ({
  name: 'Ama Mensah',
  email: 'ama@example.com',
  store: 'Ama Shop',
  topic: 'Enterprise plan',
  message: 'Hello <b>team</b>',
  ...over,
});
const post = (b: object) => request(app).post('/api/public/contact').send(b);

beforeEach(() => {
  mockSend.mockReset();
  mockSend.mockResolvedValue({ accepted: true });
});

describe('POST /api/public/contact', () => {
  it('sends the email with the right to, replyTo and subject and answers 200', async () => {
    const res = await post(body());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(mockSend).toHaveBeenCalledTimes(1);
    const input = mockSend.mock.calls[0][0] as any;
    expect(input.to).toBe('support@codadminpro.com');
    expect(input.replyTo).toBe('ama@example.com');
    expect(input.subject).toBe('Contact: Enterprise plan - Ama Mensah');
    expect(input.body).toContain('Hello &lt;b&gt;team&lt;/b&gt;');
    expect(input.body).not.toContain('<b>team</b>');
    expect(input.text).toContain('Hello <b>team</b>');
    expect(input.senderName).toBe('CodAdmin');
  });

  it('rejects a bad email with 400', async () => {
    const res = await post(body({ email: 'not-an-email' }));
    expect(res.status).toBe(400);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('rejects a topic that is not in the list with 400', async () => {
    const res = await post(body({ topic: 'Free money' }));
    expect(res.status).toBe(400);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('answers 200 to a honeypot body and sends nothing', async () => {
    const res = await post(body({ website: 'http://spam.example' }));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('answers 502 when the send fails', async () => {
    mockSend.mockResolvedValue({ accepted: false, error: 'boom' });
    const res = await post(body());
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ message: 'Could not send' });
  });

  it('strips CR and LF from the subject', async () => {
    const res = await post(body({ name: 'Ama\r\nBcc: evil@example.com' }));
    expect(res.status).toBe(200);
    const subject = (mockSend.mock.calls[0][0] as any).subject as string;
    expect(subject).not.toMatch(/[\r\n]/);
  });
});
