import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CampaignsCard } from '../../pages/marketing/CampaignsCard';
import type { AdRow, AdsetRow, UnattributedRow } from '../../services/marketing.service';
import { useConfigStore } from '../../stores/configStore';
import { campaignRow, mv, totals } from '../fixtures/marketing';

const figures = { spend: mv(60000), impressions: 500, linkClicks: 50, purchases: 10, cpa: mv(6000), projectedDelivered: 3.1, maxCpa: null, orders: 12, delivered: 5, costPerDelivered: mv(12000), lowData: false };
const ad = (name: string, over: Partial<AdRow> = {}): AdRow => ({ adId: `ad-${name}`, adName: name, adStatus: 'ACTIVE', status: 'Winning', ...figures, ...over });
const adset = (name: string, ads: AdRow[], over: Partial<AdsetRow> = {}): AdsetRow => {
  const { adId: _a, adName: _n, adStatus: _s, ...rest } = ad('x');
  return { ...rest, adsetId: `as-${name}`, adsetName: name, ads, ...over };
};
const unat: UnattributedRow = { spend: mv(5000), orders: 59, delivered: 12, costPerDelivered: mv(9000), lowData: false };

const camp = () => campaignRow('MG_win', 'Winning', {
  orders: 20, delivered: 8, costPerDelivered: mv(11000),
  adsets: [adset('Retarget_7d', [ad('Checklist_Carousel')], { status: 'On track' }), adset('Cold_Broad', [], { status: null, lowData: true })],
});

const renderCard = (props: Partial<Parameters<typeof CampaignsCard>[0]> = {}) => render(
  <CampaignsCard rows={[camp()]} totals={{ ...totals(), orders: 80, delivered: 20, costPerDelivered: mv(10000) }} rangeText="1 to 28 Nov" unattributed={unat} statusSource="orders" {...props} />,
);

useConfigStore.setState({ currency: 'GHS', loaded: true });

describe('CampaignsCard drill-down', () => {
  it('opens and closes ad sets and ads by click', async () => {
    renderCard();
    expect(screen.queryByText('Retarget_7d')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Ad sets in MG_win' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Retarget_7d')).toBeInTheDocument();
    expect(screen.queryByText('Checklist_Carousel')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ads in Retarget_7d' }));
    expect(screen.getByText('Checklist_Carousel')).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(screen.queryByText('Retarget_7d')).not.toBeInTheDocument();
    expect(screen.queryByText('Checklist_Carousel')).not.toBeInTheDocument();
  });

  it('opens and closes with Enter and Space', async () => {
    renderCard();
    const toggle = screen.getByRole('button', { name: 'Ad sets in MG_win' });
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Retarget_7d')).toBeInTheDocument();
    await userEvent.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Retarget_7d')).not.toBeInTheDocument();
  });

  it('gives a button only to a row that has children', async () => {
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: 'Ad sets in MG_win' }));
    expect(screen.getByRole('button', { name: 'Ads in Retarget_7d' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ads in Cold_Broad' })).not.toBeInTheDocument();
  });

  it('shows Orders, Delivered and Cost per delivered after Meta purchases', () => {
    renderCard();
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    const i = heads.indexOf('Meta purchases');
    expect(heads.slice(i + 1, i + 4)).toEqual(['Orders', 'Delivered', 'Cost per delivered']);
    const row = screen.getByText('MG_win').closest('tr') as HTMLElement;
    const cells = within(row).getAllByRole('cell').map((c) => c.textContent);
    expect(cells.slice(i, i + 4)).toEqual(['20', '20', '8', '₦11,000']); // Meta purchases, Orders, Delivered, Cost per delivered
  });

  it('shows the Unattributed row above the Total row, with its own figures', () => {
    renderCard();
    const row = screen.getByText('Unattributed').closest('tr') as HTMLElement;
    expect(within(row).getByText('59')).toBeInTheDocument();
    expect(within(row).getByText('12')).toBeInTheDocument();
    expect(within(row).getByText('₦9,000')).toBeInTheDocument();
    const total = screen.getByText('Total').closest('tr') as HTMLElement;
    expect(row.parentElement?.tagName).toBe('TBODY');
    expect(row.compareDocumentPosition(total) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the Meta CPA note only when statusSource is meta', () => {
    const note = 'Status uses Meta CPA. No order in this range carries an ad ID yet.';
    const { unmount } = renderCard({ statusSource: 'orders' });
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    unmount();
    const second = renderCard({ statusSource: undefined });
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    second.unmount();
    renderCard({ statusSource: 'meta' });
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it('shows a dash for a null status and the Low data marker', async () => {
    renderCard();
    await userEvent.click(screen.getByRole('button', { name: 'Ad sets in MG_win' }));
    const row = screen.getByText('Cold_Broad').closest('tr') as HTMLElement;
    const status = within(row).getAllByRole('cell')[2];
    expect(status).toHaveTextContent('-');
    expect(within(row).getByText('Low data')).toBeInTheDocument();
    expect(within(screen.getByText('Retarget_7d').closest('tr') as HTMLElement).getByText('On track')).toBeInTheDocument();
  });
});
