import { useState, useEffect } from 'react';
import { Wallet } from 'lucide-react';
import { format } from 'date-fns';
import apiClient from '../services/api';
import toast from 'react-hot-toast';
import { formatCurrency } from '../utils/format';
import { Card, EmptyState, Skeleton, Tag, Tile } from '../components/ui-v2';
import { useV2Page } from '../components/shell/useV2Page';

interface Payout {
    id: number;
    amount: number;
    method: string;
    payoutDate: string;
    status: string;
    notes?: string;
    orderCount: number;
}

export default function EarningsHistory() {
    useV2Page();
    const [payouts, setPayouts] = useState<Payout[]>([]);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        fetchPayoutHistory();
    }, []);

    const fetchPayoutHistory = async () => {
        try {
            setIsLoading(true);
            const response = await apiClient.get('/api/users/me/payout-history');
            setPayouts(response.data.payouts);
        } catch (error: any) {
            console.error('Failed to fetch payout history:', error);
            toast.error(error.response?.data?.message || 'Failed to load payout history');
        } finally {
            setIsLoading(false);
        }
    };

    const formatDate = (dateString: string) => {
        return format(new Date(dateString), 'MMM dd, yyyy');
    };

    if (isLoading) {
        return (
            <div className="earnings" role="status" aria-busy="true">
                <span className="sr-only">Loading...</span>
                <Skeleton width={220} height={34} />
                <div className="grid kpis three">
                    {[0, 1, 2].map((i) => <Skeleton key={i} height={104} />)}
                </div>
            </div>
        );
    }

    return (
        <section className="earnings">
            {/* Header */}
            <div className="head">
                <div>
                    <h1>Earnings history</h1>
                    <p>View your complete payment history and processed commissions</p>
                </div>
            </div>

            {/* Summary tiles */}
            <div className="grid kpis three">
                <Tile label="Total paid" value={formatCurrency(payouts.reduce((sum, p) => sum + p.amount, 0))} />
                <Tile label="Total payments" value={payouts.length} />
                <Tile label="Orders paid" value={payouts.reduce((sum, p) => sum + p.orderCount, 0)} />
            </div>

            {/* Payout History Table */}
            <Card title="Payment history">
                {payouts.length === 0 ? (
                    <EmptyState
                        icon={<Wallet />}
                        title="No payment history yet"
                        text="Your payment history will appear here once your commissions are processed by an administrator."
                    />
                ) : (
                    <div className="tablewrap">
                        <table aria-label="Payment history">
                            <thead>
                                <tr>
                                    <th scope="col">Date</th>
                                    <th scope="col" className="r">Amount</th>
                                    <th scope="col">Method</th>
                                    <th scope="col" className="r">Orders</th>
                                    <th scope="col">Status</th>
                                    <th scope="col">Notes</th>
                                </tr>
                            </thead>
                            <tbody>
                                {payouts.map((payout) => (
                                    <tr key={payout.id}>
                                        <td>{formatDate(payout.payoutDate)}</td>
                                        <td className="r num"><b>{formatCurrency(payout.amount)}</b></td>
                                        <td>{payout.method}</td>
                                        <td className="r num">{payout.orderCount}</td>
                                        <td><Tag tone="ok" dot>{payout.status}</Tag></td>
                                        <td className="mut">{payout.notes || '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Card>
        </section>
    );
}
