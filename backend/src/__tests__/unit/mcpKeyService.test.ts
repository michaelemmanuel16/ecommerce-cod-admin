import { describe, it, expect, jest } from '@jest/globals';
import '../mocks/prisma.mock';

jest.mock('../../services/permissionService', () => ({ getTenantMatrix: async () => ({}) }));
jest.mock('../../config/roleToolRules', () => ({ registryToolsOfRole: () => ['a', 'b'] }));
jest.mock('../../services/systemUserService', () => ({ createAiAgentUser: async () => ({ id: 50, firstName: 'Claude' }) }));

import { createKeyIn } from '../../services/mcpKeyService';

const role = { id: 3, name: 'Call rep', tools: null, isSystem: false, permissions: {}, presetRole: null };
const makeTx = (held: unknown = null) => ({
  role: { findFirst: jest.fn(async () => role) },
  user: { findFirst: jest.fn(async () => ({ id: 60, firstName: 'Reused' })) },
  mcpApiKey: { count: jest.fn(async () => 0), create: jest.fn(async ({ data }: any) => ({ id: 'k1', keyPrefix: data.keyPrefix, label: data.label })) },
  roleAssignment: {
    findFirst: jest.fn(async () => held),
    create: jest.fn(async ({ data }: any) => ({ id: 9, ...data, toDate: null })),
  },
}) as any;

describe('createKeyIn role assignment', () => {
  it('gives the new agent an active role_assignments row for the key role, in the same transaction client', async () => {
    const tx = makeTx();
    const res = await createKeyIn(tx, { tenantId: 't1', label: 'Claude', roleId: 3 });
    expect(tx.roleAssignment.create).toHaveBeenCalledTimes(1);
    expect(tx.roleAssignment.create.mock.calls[0][0].data).toMatchObject({ tenantId: 't1', roleId: 3, holderId: 50 });
    expect(res.assignment).toMatchObject({ roleId: 3, holderId: 50 });
  });

  it('writes no second row when the agent already holds the role', async () => {
    const held = { id: 4, roleId: 3, holderId: 60, fromDate: new Date(), toDate: null };
    const tx = makeTx(held);
    const res = await createKeyIn(tx, { tenantId: 't1', label: 'Claude', roleId: 3, userId: 60 });
    expect(tx.roleAssignment.create).not.toHaveBeenCalled();
    expect(res.assignment).toBe(held);
  });
});
