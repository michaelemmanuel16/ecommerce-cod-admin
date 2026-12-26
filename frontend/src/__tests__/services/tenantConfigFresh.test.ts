import { describe, it, expect, beforeEach } from 'vitest';
import apiClient from '../../services/api';
import { adminService } from '../../services/admin.service';

/** The wizard saves the country and reads the config straight after: the 5 second request cache must not answer with the old "$". */
describe('adminService.getTenantConfig', () => {
  let currency = 'USD';
  beforeEach(() => {
    apiClient.defaults.adapter = async (config) => ({ data: { currency }, status: 200, statusText: 'OK', headers: {}, config });
  });

  it('reads the store currency again right after it changed', async () => {
    expect((await adminService.getTenantConfig()).currency).toBe('USD');
    currency = 'NGN';
    expect((await adminService.getTenantConfig()).currency).toBe('NGN');
  });
});
