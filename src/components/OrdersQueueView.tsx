import { useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { DispatchJob, Order, OrderStatus, SystemMetrics } from '../types';
import { api, formatClock, ORDER_STATUS_LABEL, ORDER_STATUS_TEXT_CLASS } from '../utils/api';

interface OrdersQueueViewProps {
  orders: Order[];
  queue: {
    pending: DispatchJob[];
    inFlight: DispatchJob[];
    retrying: DispatchJob[];
    deadLetter: DispatchJob[];
    recentCompleted: DispatchJob[];
  };
  metrics: SystemMetrics;
  onSelectOrderAndMap: (orderId: string) => void;
  onRefresh: () => void;
}

const FILTERS: Array<{ value: 'ALL' | OrderStatus; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'READY', label: 'Ready' },
  { value: 'DISPATCHING', label: 'Dispatching' },
  { value: 'ASSIGNED', label: 'Assigned' },
  { value: 'PICKED_UP', label: 'Picked up' },
  { value: 'DELIVERED', label: 'Delivered' },
];

export function OrdersQueueView({
  orders,
  queue,
  metrics,
  onSelectOrderAndMap,
  onRefresh,
}: OrdersQueueViewProps) {
  const [filter, setFilter] = useState<'ALL' | OrderStatus>('ALL');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      if (filter !== 'ALL' && o.status !== filter) return false;
      if (!q) return true;
      return (
        o.id.toLowerCase().includes(q) ||
        o.restaurantName.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        (o.assignedRiderName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [orders, filter, query]);

  const handleAction = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusyId(key);
    setFeedback(null);
    try {
      await fn();
      setFeedback(msg);
      onRefresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Orders Table */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white xl:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setFilter(f.value)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  filter === f.value
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[200px]">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search order, restaurant, rider"
              aria-label="Search orders"
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
            />
          </div>
        </div>

        {feedback && (
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-2 text-xs text-slate-700">
            {feedback}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Order</th>
                <th className="px-4 py-2.5 font-medium">Restaurant</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Rider</th>
                <th className="px-4 py-2.5 text-right font-medium">ETA</th>
                <th className="px-4 py-2.5 text-right font-medium">Dispatch</th>
                <th className="px-4 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No matching orders found.
                  </td>
                </tr>
              ) : (
                filtered.map((o) => (
                  <tr key={o.id} className="transition-colors hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-slate-900">
                      <button
                        type="button"
                        onClick={() => onSelectOrderAndMap(o.id)}
                        className="hover:text-red-600 hover:underline"
                      >
                        {o.id}
                      </button>
                      <div className="font-sans text-[11px] font-normal text-slate-500">
                        {o.customerName}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      <div className="max-w-[160px] truncate">{o.restaurantName}</div>
                      <div className="font-mono text-[11px] tabular-nums text-slate-400">
                        {o.weightKg} kg
                      </div>
                    </td>
                    <td className={`whitespace-nowrap px-4 py-2.5 ${ORDER_STATUS_TEXT_CLASS[o.status]}`}>
                      {ORDER_STATUS_LABEL[o.status]}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">
                      {o.assignedRiderName ? (
                        <div>
                          <span>{o.assignedRiderName}</span>
                          <div className="font-mono text-[11px] text-slate-400">
                            {o.assignedRiderId}
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {o.eta && o.status !== 'CANCELLED' ? `${o.eta.etaMinutes} min` : '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                      {o.dispatchLatencyMs !== null ? `${o.dispatchLatencyMs}ms` : '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        {(o.status === 'PLACED' || o.status === 'PREPARING') && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() =>
                              handleAction(
                                o.id,
                                () => api.markOrderReady(o.id),
                                `${o.id} marked ready & queued for dispatch.`
                              )
                            }
                            className="font-medium text-red-600 hover:underline disabled:opacity-50"
                          >
                            Ready
                          </button>
                        )}
                        {o.status === 'ASSIGNED' && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() =>
                              handleAction(
                                o.id,
                                () => api.transitionOrder(o.id, 'PICKED_UP'),
                                `${o.id} marked picked up.`
                              )
                            }
                            className="font-medium text-blue-700 hover:underline disabled:opacity-50"
                          >
                            Pick up
                          </button>
                        )}
                        {o.status === 'PICKED_UP' && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() =>
                              handleAction(
                                o.id,
                                () => api.transitionOrder(o.id, 'DELIVERED'),
                                `${o.id} delivered.`
                              )
                            }
                            className="font-medium text-emerald-700 hover:underline disabled:opacity-50"
                          >
                            Deliver
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectOrderAndMap(o.id)}
                          className="text-slate-600 hover:text-slate-900 hover:underline"
                        >
                          Track
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Async Dispatch Queue Inspector */}
      <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white xl:col-span-4">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">Async Dispatch Queue</h2>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
            Enqueued {metrics.queue.enqueuedTotal} · Processed {metrics.queue.processedTotal} · Retries{' '}
            {metrics.queue.retriedTotal}
          </p>
        </div>

        <div className="grid grid-cols-3 divide-x divide-slate-200 border-b border-slate-200 text-center">
          <div className="py-3">
            <div className="font-mono text-lg font-semibold tabular-nums text-slate-900">
              {queue.pending.length + queue.inFlight.length}
            </div>
            <div className="text-[11px] text-slate-500">Active</div>
          </div>
          <div className="py-3">
            <div className="font-mono text-lg font-semibold tabular-nums text-amber-700">
              {queue.retrying.length}
            </div>
            <div className="text-[11px] text-slate-500">Retrying</div>
          </div>
          <div className="py-3">
            <div className="font-mono text-lg font-semibold tabular-nums text-red-700">
              {queue.deadLetter.length}
            </div>
            <div className="text-[11px] text-slate-500">Dead letter</div>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {/* Active / Retrying */}
          <div>
            <h3 className="mb-2 font-medium text-slate-700">In Queue / Retrying</h3>
            {queue.pending.length + queue.inFlight.length + queue.retrying.length === 0 ? (
              <p className="text-slate-400">Queue is caught up.</p>
            ) : (
              <div className="space-y-2">
                {[...queue.inFlight, ...queue.pending, ...queue.retrying].map((j) => (
                  <div
                    key={j.id}
                    className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2"
                  >
                    <div>
                      <span className="font-mono font-semibold text-slate-900">{j.orderId}</span>{' '}
                      <span className="text-slate-400">({j.id})</span>
                      {j.lastError && <div className="mt-0.5 text-[11px] text-amber-700">{j.lastError}</div>}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500">
                      {j.status} · #{j.attempts}/{j.maxAttempts}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Dead Letter Queue */}
          <div className="border-t border-slate-200 pt-3">
            <h3 className="mb-2 font-medium text-slate-700">Dead Letter Queue (DLQ)</h3>
            {queue.deadLetter.length === 0 ? (
              <p className="text-slate-400">No exhausted jobs.</p>
            ) : (
              <div className="space-y-2">
                {queue.deadLetter.map((j) => (
                  <div
                    key={j.id}
                    className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2"
                  >
                    <div>
                      <span className="font-mono font-semibold text-red-700">{j.orderId}</span>
                      <div className="mt-0.5 text-[11px] text-slate-600">{j.lastError}</div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === j.id}
                      onClick={() =>
                        handleAction(j.id, () => api.retryDeadLetter(j.id), `Retrying ${j.id}.`)
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Retry
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Recently Dispatched */}
          <div className="border-t border-slate-200 pt-3">
            <h3 className="mb-2 font-medium text-slate-700">Recently Completed Jobs</h3>
            {queue.recentCompleted.length === 0 ? (
              <p className="text-slate-400">No completed async jobs yet.</p>
            ) : (
              <div className="space-y-1.5 font-mono text-[11px]">
                {queue.recentCompleted.slice(0, 10).map((j) => (
                  <div key={j.id} className="flex items-center justify-between text-slate-600">
                    <span>
                      {j.orderId} → {j.assignedRiderId}
                    </span>
                    <span className="tabular-nums text-slate-400">
                      wait {j.queueWaitMs ?? 0}ms · {j.completedAt ? formatClock(j.completedAt) : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
