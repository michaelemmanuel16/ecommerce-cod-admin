import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Card, Table, Tag, type Column, type TagTone } from '../../components/ui-v2';
import type { AdRow, AdsetRow, CampaignRow, CampaignStatus, CampaignTotals, MaxCpa, MoneyView, UnattributedRow } from '../../services/marketing.service';
import { count } from '../reports/format';
import { money } from './format';

const TONE: Record<CampaignStatus, TagTone> = {
  Winning: 'ok', 'On track': 'n', 'Over max CPA': 'bad', 'Not mapped': 'warn', Paused: 'n',
};

interface Props {
  rows: CampaignRow[];
  totals: CampaignTotals;
  rangeText: string;
  /** From T10: orders with no ad ID and the spend no ad row holds. */
  unattributed?: UnattributedRow;
  /** 'meta' when no order in the range carries an ad ID, so Status uses the Meta CPA. */
  statusSource?: 'orders' | 'meta';
  /** Set for a user with marketing:update: opens the mapping dialog for a campaign. */
  onMap?: (row: CampaignRow) => void;
}

/** One table line at any level. The three levels share the figure fields; `unat` is the Unattributed row. */
type Line =
  | { kind: 'campaign'; key: string; row: CampaignRow }
  | { kind: 'adset'; key: string; row: AdsetRow }
  | { kind: 'ad'; key: string; row: AdRow }
  | { kind: 'unat'; key: string; row: UnattributedRow }
  /** The spend a campaign holds that no ad row holds. */
  | { kind: 'nodata'; key: string; row: { spend: MoneyView } };

interface Figures {
  spend: MoneyView;
  impressions: number;
  linkClicks: number;
  purchases?: number;
  cpa?: MoneyView | null;
  maxCpa?: MaxCpa | null;
  projectedDelivered?: number | null;
  orders?: number;
  delivered?: number;
  costPerDelivered?: MoneyView | null;
}

const hasUnheld = (c: CampaignRow) => c.unattributedSpend !== undefined && Number(c.unattributedSpend.store) > 0;

/** Campaign table from GET /campaigns/performance, with the totals row. A campaign opens to its ad sets, an ad set to its ads. */
export function CampaignsCard({ rows, totals, rangeText, unattributed, statusSource, onMap }: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpen((s) => {
    const next = new Set(s);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const lines: Line[] = [];
  for (const c of rows) {
    const ck = `${c.adAccountId}:${c.campaignId}`;
    lines.push({ kind: 'campaign', key: ck, row: c });
    if (!open.has(ck)) continue;
    for (const s of c.adsets ?? []) {
      const sk = `${ck}:${s.adsetId}`;
      lines.push({ kind: 'adset', key: sk, row: s });
      if (!open.has(sk)) continue;
      for (const a of s.ads) lines.push({ kind: 'ad', key: `${sk}:${a.adId}`, row: a });
    }
    if (hasUnheld(c)) lines.push({ kind: 'nodata', key: `${ck}:nodata`, row: { spend: c.unattributedSpend! } });
  }
  if (unattributed) lines.push({ kind: 'unat', key: 'unattributed', row: unattributed });

  const num = (n: number | null | undefined) => <span className="num">{n === null || n === undefined ? '-' : count(n)}</span>;
  const cash = (v: MoneyView | null | undefined) => <span className="num">{money(v)}</span>;
  /** The Meta columns the ad set, ad and Unattributed rows do not carry show a dash. */
  const fig = (l: Line): Figures => l.row as Figures;
  const noFigures = (l: Line) => l.kind === 'unat' || l.kind === 'nodata';
  const meta = (l: Line, pick: (f: Figures) => number | null | undefined) => (noFigures(l) ? num(null) : num(pick(fig(l))));

  const chevron = (key: string, label: string) => (
    <button type="button" className="chevbtn" aria-expanded={open.has(key)} aria-label={label} onClick={() => toggle(key)}>
      <ChevronRight aria-hidden="true" />
    </button>
  );

  const nameCell = (l: Line) => {
    if (l.kind === 'campaign') {
      const has = (l.row.adsets?.length ?? 0) > 0 || hasUnheld(l.row);
      return <>{has ? chevron(l.key, `Ad sets in ${l.row.campaignName}`) : <span className="spacer" />}<b>{l.row.campaignName}</b></>;
    }
    if (l.kind === 'adset') {
      const has = l.row.ads.length > 0;
      return <>{has ? chevron(l.key, `Ads in ${l.row.adsetName}`) : <span className="spacer" />}{l.row.adsetName} <small>ad set</small></>;
    }
    if (l.kind === 'ad') return <><span className="spacer" />{l.row.adName} <small>ad</small></>;
    if (l.kind === 'nodata') return <><span className="spacer" />No ad-level data <small>Spend Meta reports for this campaign that no ad row holds</small></>;
    return <><span className="spacer" />Unattributed <small>Orders from Meta with no ad ID</small></>;
  };

  const statusCell = (l: Line) => {
    if (noFigures(l)) return null;
    const r = l.row;
    const lowData = r.lowData && <Tag tone="warn" className="lowtag">Low data</Tag>;
    if (r.status === null) {
      const msg = l.kind === 'campaign' ? l.row.maxCpa?.message : null;
      return <><span className="ink3">{msg ?? '-'}</span>{lowData}</>;
    }
    const campaign = l.kind === 'campaign' ? l.row : null;
    const metaRule = campaign?.statusSource === 'meta' && <small className="lowtag">Meta CPA</small>;
    return (
      <>
        {r.status === 'Not mapped' && campaign && onMap
          ? <button type="button" className="chipbtn" aria-label={`Map ${campaign.campaignName} to a product`} onClick={() => onMap(campaign)}><Tag tone="warn">Not mapped</Tag></button>
          : <Tag tone={TONE[r.status]}>{r.status}</Tag>}
        {metaRule}
        {lowData}
      </>
    );
  };

  const columns: Column<Line>[] = [
    { key: 'name', header: 'Campaign', total: 'Total', render: nameCell },
    {
      key: 'product', header: 'Product',
      render: (l) => {
        if (l.kind !== 'campaign') return null;
        const r = l.row;
        const label = r.product ? r.product.name : 'Not mapped';
        if (!onMap) return <>{label}{r.product?.archived && <small> archived</small>}</>;
        return (
          <button type="button" className="linkbtn" aria-label={`${r.product ? 'Change product of' : 'Map'} ${r.campaignName}`} onClick={() => onMap(r)}>
            {label}{r.product?.archived && <small> archived</small>}
          </button>
        );
      },
    },
    { key: 'status', header: 'Status', render: statusCell },
    { key: 'spend', header: 'Spend', right: true, total: cash(totals.spend), render: (l) => (l.kind === 'unat' ? <span className="num">-</span> : cash(l.row.spend)) },
    { key: 'imp', header: 'Impressions', right: true, total: num(totals.impressions), render: (l) => meta(l, (f) => f.impressions) },
    { key: 'clicks', header: 'Link clicks', right: true, total: num(totals.linkClicks), render: (l) => meta(l, (f) => f.linkClicks) },
    { key: 'lpv', header: 'Landing page views', right: true, total: num(totals.landingPageViews), render: (l) => (l.kind === 'campaign' ? num(l.row.landingPageViews) : num(null)) },
    { key: 'co', header: 'Checkouts started', right: true, total: num(totals.checkoutsStarted), render: (l) => (l.kind === 'campaign' ? num(l.row.checkoutsStarted) : num(null)) },
    { key: 'pur', header: 'Meta purchases', right: true, total: num(totals.purchases), render: (l) => meta(l, (f) => f.purchases) },
    { key: 'orders', header: 'Orders', right: true, total: num(totals.orders), render: (l) => num(fig(l).orders) },
    { key: 'delivered', header: 'Delivered', right: true, total: num(totals.delivered), render: (l) => num(fig(l).delivered) },
    { key: 'cpd', header: 'Cost per delivered', right: true, total: cash(totals.costPerDelivered), render: (l) => (l.kind === 'unat' || l.kind === 'nodata' ? <span className="num">-</span> : cash(fig(l).costPerDelivered)) },
    { key: 'cpa', header: 'CPA', right: true, total: cash(totals.cpa), render: (l) => (noFigures(l) ? cash(null) : cash(fig(l).cpa)) },
    { key: 'max', header: 'Max CPA', right: true, render: (l) => <span className="num">{!noFigures(l) && fig(l).maxCpa?.maxCpa ? money(fig(l).maxCpa!.maxCpa) : '-'}</span> },
    {
      key: 'proj', header: <span title="Meta purchases x product yield">Projected delivered</span>, right: true,
      total: <span className="num">{Number(totals.projectedDelivered.toFixed(1))}</span>,
      render: (l) => meta(l, (f) => f.projectedDelivered),
    },
  ];
  return (
    <Card title="Campaigns" aside={rangeText} className="mktcamp">
      {statusSource === 'meta' && <p className="note metanote">Status uses Meta CPA. No order in this range carries an ad ID yet.</p>}
      {rows.length === 0
        ? <p className="note">No campaign has spend in these dates.</p>
        : (
          <Table
            label="Campaigns" className="dt camp" columns={columns} rows={lines} rowKey={(l) => l.key}
            rowClass={(l) => (l.kind === 'adset' || l.kind === 'nodata' ? 'l1' : l.kind === 'ad' ? 'l2' : l.kind === 'unat' ? 'unat' : undefined)}
          />
        )}
      <p className="note">
        Max CPA is profit per delivered order before ads times the product's yield. Orders and Delivered are real CodAdmin orders matched to the ad by the ad ID saved on the order.
        Cost per delivered is spend divided by expected delivered orders. Status compares cost per delivered with the profit per delivered order: 85% or less is Winning, up to 100% is On track, above is Over max CPA.
        Orders from Meta with no ad ID show in the Unattributed row. Spend Meta reports for a campaign that no ad row holds shows as No ad-level data under that campaign.
        A campaign with no order carrying one of its ad IDs keeps the Meta CPA status.
      </p>
    </Card>
  );
}
