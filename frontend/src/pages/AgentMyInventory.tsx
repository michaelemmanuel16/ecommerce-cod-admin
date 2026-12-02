import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Boxes } from 'lucide-react';
import { inventoryService, type StockLevelRow, type Transfer } from '../services/inventory.service';
import { ReceiveDialog } from './inventory/TransferDialogs';
import { count } from './deliveries/model';
import { Button, Card, EmptyState, Skeleton, Tag, Tile } from '../components/ui-v2';
import { useV2Page } from '../components/shell/useV2Page';
import { OnHandCount } from './inventory/OnHandCount';
import { moveLabel, placeName, shortDateTime, signedQuantity, statusView } from './inventory/model';

const HISTORY_LIMIT = 20;

/**
 * The delivery agent's own stock (M4-T25, F-653). It reads /api/inventory/levels and /transfers, which the server limits to
 * the agent's own stock location, and shows no cost. Stock sent to the agent waits here until the agent confirms what arrived
 * (POST /transfers/:id/receive, own stock only). Agents do not count stock in the app: the owner enters an agent's count.
 * In the v2 look (unslop phase 2C); the same data and actions.
 */
export default function AgentMyInventory() {
  useV2Page();
  const [levels, setLevels] = useState<StockLevelRow[] | null>(null);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [failed, setFailed] = useState(false);
  // 403 "You have no stock location": the account has no location yet, which is not a load failure
  const [noLocation, setNoLocation] = useState(false);
  const [receiving, setReceiving] = useState<Transfer | null>(null);

  const load = useCallback(async () => {
    try {
      const [rows, list] = await Promise.all([inventoryService.levels(true), inventoryService.transfers({ limit: HISTORY_LIMIT }, true)]);
      setLevels(rows);
      setTransfers(list.transfers);
      setFailed(false);
      setNoLocation(false);
    } catch (err) {
      const res = (err as { response?: { status?: number; data?: { error?: string } } }).response;
      const none = res?.status === 403 && /no stock location/i.test(res.data?.error ?? '');
      setNoLocation(none);
      setFailed(!none);
      setLevels((l) => l ?? []);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (levels === null) {
    return (
      <div className="agentstock" aria-busy="true" aria-label="Loading">
        <Skeleton width={220} height={34} />
        <div className="grid kpis three">
          {[0, 1, 2].map((i) => <Skeleton key={i} height={104} />)}
        </div>
      </div>
    );
  }

  // Every row of the answer is at the agent's own location, so its id says which transfers are addressed to this agent.
  const mine = levels[0]?.locationId ?? null;
  const waiting = transfers.filter((t) => t.status === 'in_transit' && mine !== null && t.toLocation?.id === mine);
  const onHand = levels.reduce((sum, l) => sum + l.onHand, 0);
  const coming = levels.reduce((sum, l) => sum + l.inTransit, 0);

  return (
    <section className="agentstock">
      <div className="head">
        <div>
          <h1>My inventory</h1>
          <p>The stock you hold, and the stock on its way to you</p>
        </div>
      </div>

      {noLocation && (
        <p role="alert" className="awerror">You have no stock location yet. Ask the owner to add one.</p>
      )}

      {failed && (
        <p role="alert" className="awerror">
          Your stock could not load. <button type="button" className="linkbtn" onClick={() => void load()}>Try again</button>
        </p>
      )}

      <div className="grid kpis three">
        <Tile label="Products" value={count(levels.length)} />
        <Tile label="On hand" value={<OnHandCount value={onHand} />} />
        <Tile label="On the way to you" value={count(coming)} />
      </div>

      {waiting.length > 0 && (
        <Card title="Waiting for you">
          <p className="astext">Count what arrived, then confirm it. Until you do, it is not in your stock.</p>
          <ul className="aslist">
            {waiting.map((t) => (
              <li key={t.id}>
                <div className="asmain">
                  <b>{t.product.name} &times; {count(t.quantity)}</b>
                  <small>From {placeName(t, 'from')}, {shortDateTime(t.createdAt)}{t.overdue ? ' · Overdue' : ''}</small>
                </div>
                <Button
                  variant="primary"
                  size="mini"
                  aria-label={`Confirm received: ${t.product.name}`}
                  onClick={() => setReceiving(t)}
                >
                  Confirm received
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Assigned stock">
        {levels.length === 0 ? (
          <EmptyState
            icon={<Boxes />}
            title="No inventory assigned yet"
            text="Your assigned stock will appear here once an administrator allocates products to you."
          />
        ) : (
          <div className="tablewrap">
            <table aria-label="My stock">
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col" className="r">On hand</th>
                  <th scope="col" className="r">Reserved</th>
                  <th scope="col" className="r">In transit</th>
                </tr>
              </thead>
              <tbody>
                {levels.map((l) => (
                  <tr key={l.productId}>
                    <td>
                      <b>{l.productName}</b>
                      <small className="assub">{l.sku}</small>
                    </td>
                    <td className="r num"><b><OnHandCount value={l.onHand} /></b></td>
                    <td className="r num">{count(l.reserved)}</td>
                    <td className="r num">{count(l.inTransit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Recent moves">
        {transfers.length === 0 ? (
          <p className="astext">No moves yet.</p>
        ) : (
          <ul className="aslist">
            {transfers.map((t) => {
              const s = statusView(t);
              return (
                <li key={t.id}>
                  <div className="asmain">
                    <b>{[moveLabel(t.transferType), t.product.name].filter(Boolean).join(': ')}</b>
                    <small>{placeName(t, 'from')} &rarr; {placeName(t, 'to')} · {shortDateTime(t.createdAt)}</small>
                    {s.sub && <small>{s.sub}</small>}
                  </div>
                  <div className="asside">
                    <b className="num">{signedQuantity(t)}</b>
                    <Tag tone={s.tone} dot>{s.text}</Tag>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {receiving && <ReceiveDialog
        key={receiving.id}
        transfer={receiving}
        onClose={() => setReceiving(null)}
        onDone={(message) => {
          setReceiving(null);
          toast.success(message);
          void load();
        }}
      />}
    </section>
  );
}
