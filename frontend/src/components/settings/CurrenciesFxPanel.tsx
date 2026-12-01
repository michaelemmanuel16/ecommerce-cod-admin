import React, { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Button, Card, Input, Select, Table, Tag, Tile } from '../ui-v2';
import type { Column } from '../ui-v2/Table';
import { adminService } from '../../services/admin.service';
import { analyticsService } from '../../services/analytics.service';
import { fxService, FxCurrentRate, FxHistoryRow, FxRatesResponse } from '../../services/fx.service';
import { SUPPORTED_CURRENCIES, getCurrencyOptionLabel } from '../../utils/countries';
import { formatCurrency } from '../../utils/format';
import { STALE_MANUAL_DAYS, formatRateHelper, formatSampleRate, isStaleManualRate } from '../../utils/fx';
import '../../styles/currencies.css';

interface Props {
  /** Called after the store currency was saved, so the rest of the app reloads its config. */
  onStoreCurrencySaved?: () => void;
}

/**
 * Settings, Currencies and FX tab (M1-T32), in the v2 look.
 * Tiles: revenue in the store currency and a sample rate. The ad spend tile is left out: the app stores no ad
 * account currency yet, so there is nothing to show.
 */
type HistoryColumn = Column<FxHistoryRow>;

const HISTORY_COLUMNS: HistoryColumn[] = [
  { key: 'date', header: 'Date', render: (h) => h.date },
  { key: 'pair', header: 'Pair', render: (h) => `${h.from} to ${h.to}` },
  { key: 'rate', header: 'Rate', render: (h) => h.rate },
  { key: 'source', header: 'Source', render: (h) => (h.source === 'manual' ? 'Manual' : 'Automatic') },
];

export const CurrenciesFxPanel: React.FC<Props> = ({ onStoreCurrencySaved }) => {
  const [data, setData] = useState<FxRatesResponse | null>(null);
  const [history, setHistory] = useState<FxHistoryRow[]>([]);
  const [revenue, setRevenue] = useState<{ value: number; currency: string } | null>(null);
  /** Store currency picked in the select and not saved yet. Null: show the saved one. */
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null);
  /** Manual rate typed in a row, by currency. Saved with the Save button. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [newCurrency, setNewCurrency] = useState('');
  const [newRate, setNewRate] = useState('');
  const [saving, setSaving] = useState(false);

  const loadRates = useCallback(async () => {
    try {
      const [rates, rows] = await Promise.all([fxService.getRates(), fxService.getHistory()]);
      setData(rates);
      setHistory(rows);
      setDrafts({});
    } catch (error) {
      console.error('Failed to load FX rates:', error);
      toast.error('Failed to load currencies');
    }
  }, []);

  // Revenue is a side tile: a failure leaves it out.
  const loadRevenue = useCallback(() => {
    analyticsService.getMonthRevenue().then(setRevenue).catch(() => setRevenue(null));
  }, []);

  useEffect(() => { loadRates(); loadRevenue(); }, [loadRates, loadRevenue]);

  if (!data) return <Card><p className="setnote">Loading currencies</p></Card>;

  const storeCurrency = currencyOverride ?? data.storeCurrency;
  const currencyChanged = storeCurrency !== data.storeCurrency;
  const sample: FxCurrentRate | undefined = data.rates.find((r) => r.rate !== null);
  const usedCurrencies = new Set([data.storeCurrency, ...data.rates.map((r) => r.to)]);
  const addable = SUPPORTED_CURRENCIES.filter((c) => !usedCurrencies.has(c));

  const handleUseToday = async (to: string) => {
    try {
      await fxService.useToday(to);
      toast.success(`${to} is back on the daily automatic rate`);
      await loadRates();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || "Could not get today's rate");
    }
  };

  const handleAdd = async () => {
    const rate = Number(newRate);
    if (!newCurrency || !(rate > 0)) {
      toast.error('Pick a currency and enter a rate above 0');
      return;
    }
    try {
      await fxService.saveManualRate(newCurrency, rate);
      setNewCurrency('');
      setNewRate('');
      await loadRates();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Failed to add the currency');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const entries = Object.entries(drafts).filter(([, text]) => text.trim() !== '');
      const rates = entries.map(([to, text]) => {
        const rate = Number(text);
        if (!(rate > 0)) throw new Error(`The ${to} rate must be above 0`);
        return { to, rate };
      });
      await Promise.all(rates.map(({ to, rate }) => fxService.saveManualRate(to, rate)));
      if (currencyChanged) {
        await adminService.updateSystemConfig({ currency: storeCurrency });
        onStoreCurrencySaved?.();
      }
      toast.success('Currency settings saved');
      setCurrencyOverride(null);
      await loadRates();
      if (currencyChanged) loadRevenue();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || error?.message || 'Failed to save currency settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="secs">
      <div className="curtiles">
        <div data-testid="tile-revenue">
          <Tile
            label={`Revenue this month, in ${data.storeCurrency}`}
            value={revenue ? formatCurrency(revenue.value, revenue.currency) : '-'}
          />
        </div>
        <div data-testid="tile-sample-rate">
          <Tile
            label="Sample rate"
            value={sample && sample.rate !== null ? formatSampleRate(sample.from, sample.to, sample.rate, true) : 'No rate yet'}
          />
        </div>
      </div>

      <Card title="Store currency">
        <div className="fields">
          <Select
            label="Store currency"
            className="full"
            value={storeCurrency}
            onChange={(e) => setCurrencyOverride(e.target.value)}
            hint="All figures show in the store currency. You can change it at any time."
          >
            {!SUPPORTED_CURRENCIES.includes(storeCurrency as any) && <option value={storeCurrency}>{storeCurrency}</option>}
            {SUPPORTED_CURRENCIES.map((c) => (
              <option key={c} value={c}>{getCurrencyOptionLabel(c)}</option>
            ))}
          </Select>
        </div>
        {currencyChanged && (
          <p data-testid="currency-change-note" className="setbar warn curnote">
            Old orders keep the currency they were entered in. Nothing is rewritten. Reports convert each record
            at the rate of its own date, so every past day needs a rate; a missing day uses the nearest earlier rate.
          </p>
        )}
      </Card>

      <Card title="Extra currencies">
        {data.rates.length === 0 && <p className="setnote">No extra currency in use. Add one below.</p>}
        {data.rates.map((r) => {
          const stale = isStaleManualRate(r, data.today);
          const draft = drafts[r.to] ?? '';
          const shown = draft !== '' && Number(draft) > 0 ? Number(draft) : r.rate;
          return (
            <div key={r.to} className="currow" data-testid={`row-${r.to}`}>
              <div className="curhead">
                <b>{r.to}</b>
                <span>{r.rate !== null ? formatSampleRate(r.from, r.to, r.rate, true) : 'No rate yet'}</span>
                <Tag data-testid={`source-${r.to}`}>{r.source === 'manual' ? 'Manual' : 'Automatic'}</Tag>
                <small>{r.exact ? `Rate of ${r.date}` : `Nearest earlier rate, ${r.date}`}</small>
              </div>
              {stale && (
                <p data-testid={`stale-warning-${r.to}`} className="setbar warn">
                  This manual rate is more than {STALE_MANUAL_DAYS} days old. Enter a new one or use today&apos;s rate.
                </p>
              )}
              <div className="curact">
                <Input
                  compact
                  label={`Manual rate for ${r.to}`}
                  type="number"
                  step="any"
                  min="0"
                  placeholder={`Manual rate (1 ${r.from} = ? ${r.to})`}
                  value={draft}
                  onChange={(e) => setDrafts({ ...drafts, [r.to]: e.target.value })}
                />
                <Button onClick={() => handleUseToday(r.to)}>Use today&apos;s rate</Button>
              </div>
              {shown !== null && <p className="hint">{formatRateHelper(r.from, r.to, shown)}</p>}
            </div>
          );
        })}

        <div className="curadd">
          <Select compact label="Add a currency" value={newCurrency} onChange={(e) => setNewCurrency(e.target.value)}>
            <option value="">Add a currency</option>
            {addable.map((c) => (
              <option key={c} value={c}>{getCurrencyOptionLabel(c)}</option>
            ))}
          </Select>
          <Input
            compact
            label="Rate for the new currency"
            type="number"
            step="any"
            min="0"
            placeholder={`1 ${data.storeCurrency} = ?`}
            value={newRate}
            onChange={(e) => setNewRate(e.target.value)}
          />
          <Button onClick={handleAdd}>Add</Button>
        </div>
      </Card>

      <Card title="Rate history">
        <div data-testid="fx-history">
          {history.length === 0 ? (
            <p className="setnote">No rates stored yet.</p>
          ) : (
            <Table label="Rate history" columns={HISTORY_COLUMNS} rows={history} rowKey={(h) => h.id} />
          )}
        </div>
        <p className="hint curprov">
          Daily rates by <a href={data.provider.url}>{data.provider.name}</a>.
        </p>
      </Card>

      <div className="curfoot">
        <Button variant="primary" type="submit" disabled={saving}>Save</Button>
      </div>
    </form>
  );
};
