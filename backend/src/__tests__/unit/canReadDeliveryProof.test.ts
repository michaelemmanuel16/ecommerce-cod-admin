import { describe, it, expect } from '@jest/globals';
import { canReadDeliveryProof } from '../../services/deliveryProofService';

// Security gate: only these roles, or the order's own delivery agent, may see a delivery proof.
// A new role must be added here on purpose, so this test lists every UserRole.
describe('canReadDeliveryProof', () => {
  const order = { deliveryAgentId: 7 };

  it.each(['super_admin', 'admin', 'manager', 'accountant'])('lets %s read the proof', (role) => {
    expect(canReadDeliveryProof({ id: 1, role }, order)).toBe(true);
  });

  it.each(['sales_rep', 'inventory_manager'])('blocks %s', (role) => {
    expect(canReadDeliveryProof({ id: 7, role }, order)).toBe(false);
  });

  it('lets the order\'s own delivery agent read the proof', () => {
    expect(canReadDeliveryProof({ id: 7, role: 'delivery_agent' }, order)).toBe(true);
  });

  it('blocks a different delivery agent', () => {
    expect(canReadDeliveryProof({ id: 8, role: 'delivery_agent' }, order)).toBe(false);
  });

  it('blocks a delivery agent when the order has no agent', () => {
    expect(canReadDeliveryProof({ id: 7, role: 'delivery_agent' }, { deliveryAgentId: null })).toBe(false);
  });

  it('blocks an unknown role', () => {
    expect(canReadDeliveryProof({ id: 1, role: 'guest' }, order)).toBe(false);
  });
});
