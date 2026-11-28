import { describe, it, expect } from '@jest/globals';
import { Prisma } from '@prisma/client';
import { TENANT_SCOPED_MODELS } from '../../utils/prismaExtensions';

const M8B_TENANT_MODELS = ['MetaCapiEvent', 'MetaAdSpendDay'];

describe('M8b models and the tenant scoped list', () => {
  const models = Prisma.dmmf.datamodel.models;

  it.each(M8B_TENANT_MODELS)('%s has a required tenantId and is in the scoped list', (name) => {
    const model = models.find((m) => m.name === name);
    expect(model).toBeDefined();
    const field = model!.fields.find((f) => f.name === 'tenantId');
    expect(field?.isRequired).toBe(true);
    expect(TENANT_SCOPED_MODELS.has(name)).toBe(true);
  });
});
