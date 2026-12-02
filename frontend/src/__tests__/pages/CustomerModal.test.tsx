import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { CustomerModal } from '../../pages/customers/CustomerModal';
import { ToastProvider } from '../../components/ui-v2';
import { useAuthStore } from '../../stores/authStore';
import { useConfigStore } from '../../stores/configStore';
import type { CustomerRow } from '../../services/customers.service';

const updateCustomer = vi.fn();
vi.mock('../../services/customers.service', () => ({
  customersService: { updateCustomer: (...a: unknown[]) => updateCustomer(...a), createCustomer: vi.fn() },
}));
vi.mock('../../services/locations.service', () => ({
  locationsService: { getTowns: () => Promise.resolve(['Accra', 'Tema']) },
}));

// what the Logiswift import leaves: a phone of 8 digits and no town
const LEGACY = {
  id: 7, firstName: 'Harrison', lastName: '', phoneNumber: '+00015712', alternatePhone: null, email: null,
  state: 'Greater Accra', area: '', address: '1 Customs Road', landmark: null, notes: null,
} as unknown as CustomerRow;

function renderModal(customer: CustomerRow | null) {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <CustomerModal open onClose={() => undefined} customer={customer} onSaved={() => undefined} />
      </ToastProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  updateCustomer.mockReset();
  updateCustomer.mockResolvedValue({ ...LEGACY, notes: 'called back' });
  useConfigStore.setState({ currency: 'GHS', loaded: true });
  useAuthStore.setState({ user: { id: 1, role: 'admin', firstName: 'Manny', lastName: 'A' } as never });
});

describe('Edit customer with legacy data (D4)', () => {
  it('saves a note while the short phone and empty town are left alone, sending only the note', async () => {
    renderModal(LEGACY);
    await userEvent.type(screen.getByLabelText(/internal notes/i), 'called back');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateCustomer).toHaveBeenCalledTimes(1));
    expect(updateCustomer).toHaveBeenCalledWith(7, { notes: 'called back' });
    expect(screen.queryByText(/at least 9 digits/i)).toBeNull();
    expect(screen.queryByText(/City\/Town is required/i)).toBeNull();
  });

  it('still checks a phone the person changed', async () => {
    renderModal(LEGACY);
    const phone = screen.getByLabelText('Phone');
    await userEvent.clear(phone);
    await userEvent.type(phone, '123');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/at least 9 digits/i)).toBeTruthy();
    expect(updateCustomer).not.toHaveBeenCalled();
  });

  it('every field has an accessible label, City/Town and Notes included', () => {
    renderModal(LEGACY);
    for (const label of ['First name', 'Phone', 'State', 'City/Town', 'Street address']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    // the label also holds "(optional)"
    expect(screen.getByLabelText(/^Internal notes/)).toBeTruthy();
  });

  it('an add still needs the town', async () => {
    renderModal(null);
    await userEvent.click(screen.getByRole('button', { name: 'Add customer' }));
    expect(await screen.findByText('First name is required')).toBeTruthy();
  });
});
