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
const unat: UnattributedRow = { spend: mv(0), orders: 59, delivered: 12, costPerDelivered: null, lowData: false };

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
    // Spend and Cost per delivered show a dash: the row holds orders only
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    const cells = within(row).getAllByRole('cell').map((c) => c.textContent);
    expect(cells[heads.indexOf('Spend')]).toBe('-');
    expect(cells[heads.indexOf('Cost per delivered')]).toBe('-');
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

  it('shows the No ad-level data line on expand when unattributedSpend is above zero, after the ad sets', async () => {
    const c = campaignRow('MG_win', 'Winning', { adsets: [adset('Retarget_7d', [ad('Checklist_Carousel')])], unattributedSpend: mv(2440) });
    renderCard({ rows: [c] });
    expect(screen.queryByText('No ad-level data')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ad sets in MG_win' }));
    const line = screen.getByText('No ad-level data').closest('tr') as HTMLElement;
    expect(within(line).getByText('Spend Meta reports for this campaign that no ad row holds')).toBeInTheDocument();
    expect(within(line).getByText('₦2,440')).toBeInTheDocument();
    expect(within(line).queryByText('Winning')).not.toBeInTheDocument();
    expect(screen.getByText('Retarget_7d').closest('tr')!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('gives a campaign with no ad sets but unattributed spend a chevron; no line when it is zero', async () => {
    const { unmount } = renderCard({ rows: [campaignRow('MG_win', 'Winning', { adsets: [], unattributedSpend: mv(900) })] });
    await userEvent.click(screen.getByRole('button', { name: 'Ad sets in MG_win' }));
    expect(screen.getByText('No ad-level data')).toBeInTheDocument();
    unmount();
    renderCard({ rows: [campaignRow('MG_win', 'Winning', { adsets: [], unattributedSpend: mv(0) })] });
    expect(screen.queryByRole('button', { name: 'Ad sets in MG_win' })).not.toBeInTheDocument();
  });

  it('marks a campaign whose Status is the Meta CPA, and only that one', () => {
    renderCard({ rows: [campaignRow('MG_meta', 'Winning', { statusSource: 'meta' }), campaignRow('MG_ord', 'On track', { statusSource: 'orders' })] });
    const meta = screen.getByText('MG_meta').closest('tr') as HTMLElement;
    expect(within(meta).getByText('Meta CPA')).toBeInTheDocument();
    expect(within(screen.getByText('MG_ord').closest('tr') as HTMLElement).queryByText('Meta CPA')).not.toBeInTheDocument();
  });

  it('explains No ad-level data and the per-campaign Meta CPA rule in the note', () => {
    renderCard();
    expect(screen.getByText(/Orders from Meta with no ad ID show in the Unattributed row\. Spend Meta reports for a campaign that no ad row holds shows as No ad-level data under that campaign\./)).toBeInTheDocument();
    expect(screen.getByText(/A campaign with no order carrying one of its ad IDs keeps the Meta CPA status\./)).toBeInTheDocument();
  });
});
