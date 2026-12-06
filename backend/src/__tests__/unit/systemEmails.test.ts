import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { prismaMock } from '../mocks/prisma.mock';
import '../mocks/logger.mock';

const mockSend = jest.fn<(...a: any[]) => Promise<any>>();
jest.mock('../../services/messaging/providers/emailProvider', () => ({
  emailProvider: { send: (...a: any[]) => mockSend(...a) },
  getDbEmailConfig: jest.fn(),
  clearEmailConfigCache: jest.fn(),
}));
jest.mock('../../utils/tenantContext', () => ({ getTenantId: () => 't1' }));

import { sendPasswordResetEmail, sendInviteEmail, sendEmailChangedNotice, sendTestEmail } from '../../services/emailService';

const sent = () => mockSend.mock.calls[0][0] as any;

describe('CodAdmin system emails', () => {
  beforeEach(() => {
    mockSend.mockReset().mockResolvedValue({ accepted: true });
    (prismaMock.tenant.findUnique as any).mockResolvedValue({ name: "Kofi's Store" });
  });

  it('password reset: clear subject, no old suffix, From name CodAdmin, html and text', async () => {
    await sendPasswordResetEmail('a@b.com', 'Ama', 'https://app.codadminpro.com/reset-password?token=abc');
    expect(sent().subject).toBe('Reset your CodAdmin password');
    expect(sent().subject).not.toContain('COD Admin');
    expect(sent().senderName).toBe('CodAdmin');
    expect(sent().body).toContain('alt="CodAdmin"');
    expect(sent().text).toContain('https://app.codadminpro.com/reset-password?token=abc');
  });

  it('invite: "<Inviter> invited you to <Store> on CodAdmin"', async () => {
    await sendInviteEmail('a@b.com', 'Ama', 'Kofi Mensah', 'https://app.codadminpro.com/accept-invite?token=x');
    expect(sent().subject).toBe("Kofi Mensah invited you to Kofi's Store on CodAdmin");
    expect(sent().body).toContain('Accept the invite');
    expect(sent().text).toContain('Accept the invite: https://app.codadminpro.com/accept-invite?token=x');
  });

  it('invite: still sends when the store name cannot be read', async () => {
    (prismaMock.tenant.findUnique as any).mockRejectedValue(new Error('db down'));
    await sendInviteEmail('a@b.com', 'Ama', 'Kofi Mensah', 'https://x.test');
    expect(sent().subject).toBe('Kofi Mensah invited you to their team on CodAdmin');
  });

  it('email changed: "Action needed:" subject and red tag', async () => {
    await sendEmailChangedNotice('old@b.com', 'Ama', 'new@b.com');
    expect(sent().subject).toBe('Action needed: Your CodAdmin sign-in email was changed');
    expect(sent().body).toContain('Action needed</td>');
  });

  it('test email: From name CodAdmin and a text part', async () => {
    await sendTestEmail('a@b.com');
    expect(sent().subject).toBe('Test email from CodAdmin');
    expect(sent().senderName).toBe('CodAdmin');
    expect(sent().text).toContain('Your email setup works');
  });
});
