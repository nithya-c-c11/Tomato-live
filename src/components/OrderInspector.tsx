import { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Navigation, RefreshCw, XCircle } from 'lucide-react';
import type { DomainEvent, Order, OrderStatus, Rider } from '../types';
import { api, formatClock, isLocalFallbackMode, ORDER_STATUS_LABEL, ORDER_STATUS_TEXT_CLASS } from '../utils/api';

interface OrderInspectorProps {
  orders: Order[];
  riders: Rider[];
  recentEvents: DomainEvent[];
  selectedOrderId: string | null;
  onSelectOrder: (orderId: string | null) => void;
  onActionDone: () => void;
}

const STEPS: OrderStatus[] = ['PLACED', 'PREPARING', 'READY', 'ASSIGNED', 'PICKED_UP', 'DELIVERED'];

export function OrderInspector({
  orders,
  riders,
  recentEvents,
  selectedOrderId,
  onSelectOrder,
  onActionDone,
}: OrderInspectorProps) {
  const [trackedOrder, setTrackedOrder] = useState<Order | null>(null);
  const [trackedRider, setTrackedRider] = useState<Rider | null>(null);
  const [streamConnected, setStreamConnected] = useState(false);
  const [streamUpdates, setStreamUpdates] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Subscribe to per-order SSE customer tracking stream when an order is selected
  useEffect(() => {
    if (!selectedOrderId) {
      setTrackedOrder(null);
      setTrackedRider(null);
      setStreamConnected(false);
      setStreamUpdates(0);
      return;
    }

    if (isLocalFallbackMode()) {
      setTrackedOrder(null);
      setTrackedRider(null);
      setStreamConnected(true);
      return;
    }

    setError(null);
    const es = new EventSource(`/api/orders/${encodeURIComponent(selectedOrderId)}/stream`);

    const onSnapshot = (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data) as { order: Order; rider: Rider | null };
        setTrackedOrder(data.order);
        setTrackedRider(data.rider);
        setStreamConnected(true);
      } catch {
        // ignore parse errors
      }
    };

    const onUpdate = (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data) as { order?: Order; rider?: Rider | null };
        if (data.order) setTrackedOrder(data.order);
        if (data.rider !== undefined) setTrackedRider(data.rider);
        setStreamUpdates((c) => c + 1);
      } catch {
        // ignore
      }
    };

    es.onopen = () => setStreamConnected(true);
    es.onerror = () => setStreamConnected(false);
    es.addEventListener('snapshot', onSnapshot as EventListener);
    for (const evType of [
      'order.ready',
      'order.dispatching',
      'order.assigned',
      'order.picked_up',
      'order.delivered',
      'order.cancelled',
      'order.requeued',
      'rider.location',
      'eta.updated',
    ]) {
      es.addEventListener(evType, onUpdate as EventListener);
    }

    return () => {
      es.close();
      setStreamConnected(false);
    };
  }, [selectedOrderId]);

  // Fallback to snapshot order if SSE initial frame hasn't arrived yet
  const order =
    trackedOrder && trackedOrder.id === selectedOrderId
      ? trackedOrder
      : orders.find((o) => o.id === selectedOrderId) ?? null;

  const rider =
    order?.assignedRiderId
      ? trackedRider?.id === order.assignedRiderId
        ? trackedRider
        : riders.find((r) => r.id === order.assignedRiderId) ?? null
      : null;

  const runAction = async (fn: () => Promise<unknown>) => {
    setActionBusy(true);
    setError(null);
    try {
      await fn();
      onActionDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setActionBusy(false);
    }
  };

  if (order) {
    const activeStepIdx = (() => {
      if (order.status === 'DISPATCHING') return 2;
      if (order.status === 'CANCELLED') return -1;
      return STEPS.indexOf(order.status);
    })();

    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <button
            type="button"
            onClick={() => onSelectOrder(null)}
            className="flex items-center gap-1.5 text-xs font-medium text-slate-600 transition-colors hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All Orders
          </button>
          <span className="font-mono text-[11px] tabular-nums text-slate-500">
            {streamConnected ? `SSE live · ${streamUpdates} upd` : 'Connecting SSE...'}
          </span>
        </div>

        <div key={order.id} className="flex-1 space-y-5 overflow-y-auto p-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="font-mono text-base font-semibold text-slate-900">{order.id}</h3>
              <span className={`text-xs ${ORDER_STATUS_TEXT_CLASS[order.status]}`}>
                {ORDER_STATUS_LABEL[order.status]}
              </span>
            </div>
            <p className="mt-1 text-sm font-medium text-slate-800">{order.restaurantName}</p>
            <p className="mt-0.5 text-xs text-slate-500">
              {order.customerName} · {order.itemsSummary} ·{' '}
              <span className="font-mono tabular-nums">{order.weightKg} kg</span>
            </p>
          </div>

          {/* Live ETA panel */}
          {order.eta && order.status !== 'CANCELLED' && (
            <div className="border-y border-slate-200 py-3.5">
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-medium text-slate-500">
                  {order.eta.phase === 'TO_RESTAURANT'
                    ? 'Heading to restaurant'
                    : order.eta.phase === 'TO_CUSTOMER'
                      ? 'Heading to customer'
                      : order.eta.phase === 'DELIVERED'
                        ? 'Delivered'
                        : 'Estimated delivery'}
                </span>
                <span className="font-mono text-xl font-semibold tabular-nums text-slate-900">
                  {order.eta.phase === 'DELIVERED' ? '0 min' : `${order.eta.etaMinutes} min`}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-slate-500">
                <span>Remaining: {order.eta.totalRemainingKm.toFixed(2)} km</span>
                <span>·</span>
                <span>Speed: {order.eta.estimatedSpeedKmh} km/h</span>
                {order.dispatchLatencyMs !== null && (
                  <>
                    <span>·</span>
                    <span>Dispatch: {order.dispatchLatencyMs}ms</span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Lifecycle timeline */}
          <div>
            <p className="mb-2.5 text-xs font-medium text-slate-700">Order lifecycle</p>
            <ol className="space-y-2">
              {STEPS.map((step, idx) => {
                const done = activeStepIdx >= idx;
                const current = activeStepIdx === idx;
                return (
                  <li key={step} className="flex items-center gap-2.5 text-xs">
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        done
                          ? 'border-red-600 bg-red-600 text-white'
                          : 'border-slate-300 bg-white text-transparent'
                      }`}
                    >
                      <CheckCircle2 className="h-3 w-3" />
                    </span>
                    <span
                      className={
                        current
                          ? 'font-semibold text-slate-900'
                          : done
                            ? 'text-slate-700'
                            : 'text-slate-400'
                      }
                    >
                      {ORDER_STATUS_LABEL[step]}
                      {step === 'READY' && order.status === 'DISPATCHING' ? ' (Queued)' : ''}
                    </span>
                  </li>
                );
              })}
              {order.status === 'CANCELLED' && (
                <li className="flex items-center gap-2.5 text-xs font-medium text-red-700">
                  <XCircle className="h-4 w-4" />
                  <span>Cancelled</span>
                </li>
              )}
            </ol>
          </div>

          {/* Assigned rider details */}
          <div className="border-t border-slate-200 pt-4">
            <p className="mb-1.5 text-xs font-medium text-slate-700">Assigned rider</p>
            {rider ? (
              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-900">
                    {rider.name} ({rider.id})
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">
                    Load {rider.activeOrderIds.length}/{rider.capacity}
                  </span>
                </div>
                <p className="font-mono text-[11px] tabular-nums text-slate-500">
                  <Navigation className="mr-1 inline h-3 w-3 align-[-2px]" />
                  {rider.location.lat.toFixed(5)}, {rider.location.lng.toFixed(5)} · {rider.speedKmh} km/h
                </p>
                <p className="font-mono text-[11px] tabular-nums text-slate-500">
                  Weight: {rider.currentLoadWeightKg.toFixed(1)}/{rider.maxLoadWeightKg} kg · Seq #{rider.lastSeq}
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                {order.status === 'READY' || order.status === 'DISPATCHING'
                  ? 'Waiting for background dispatch worker assignment...'
                  : 'No rider assigned yet.'}
              </p>
            )}
          </div>

          {/* Real API Actions */}
          <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-4">
            {(order.status === 'PLACED' || order.status === 'PREPARING') && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => runAction(() => api.markOrderReady(order.id))}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
              >
                Mark Ready & Enqueue
              </button>
            )}
            {order.status === 'ASSIGNED' && (
              <>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => runAction(() => api.transitionOrder(order.id, 'PICKED_UP'))}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
                >
                  Mark Picked Up
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => runAction(() => api.reassignOrder(order.id))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw className="h-3 w-3" />
                  Reassign
                </button>
              </>
            )}
            {order.status === 'PICKED_UP' && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => runAction(() => api.transitionOrder(order.id, 'DELIVERED'))}
                className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-800 disabled:opacity-50"
              >
                Mark Delivered
              </button>
            )}
            {['PLACED', 'PREPARING', 'READY', 'DISPATCHING', 'ASSIGNED'].includes(order.status) && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => runAction(() => api.transitionOrder(order.id, 'CANCELLED'))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-red-300 hover:text-red-700 disabled:opacity-50"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Default overview panel: Active orders list + compact event feed
  const activeOrders = orders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-900">Active Orders</h2>
        <span className="font-mono text-xs tabular-nums text-slate-500">
          {activeOrders.length} open
        </span>
      </div>

      <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
        {activeOrders.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500">
            No active orders right now. Create an order or start traffic simulation.
          </div>
        ) : (
          activeOrders.slice(0, 14).map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => onSelectOrder(o.id)}
                className="flex w-full items-start justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-slate-50"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-900">{o.id}</span>
                    <span className="text-slate-300">·</span>
                    <span className={ORDER_STATUS_TEXT_CLASS[o.status]}>
                      {ORDER_STATUS_LABEL[o.status]}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-700">{o.restaurantName}</p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-500">
                    {o.assignedRiderName ? `${o.assignedRiderName}` : 'Unassigned'} · {o.customerName}
                  </p>
                </div>
                <div className="shrink-0 text-right font-mono text-[11px] tabular-nums text-slate-600">
                  {o.eta ? `${o.eta.etaMinutes}m ETA` : '—'}
                  {o.dispatchLatencyMs !== null && (
                    <div className="mt-0.5 text-[10px] text-slate-400">{o.dispatchLatencyMs}ms</div>
                  )}
                </div>
              </button>
          ))
        )}
      </div>

      <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-2.5">
        <p className="mb-1.5 text-[11px] font-medium text-slate-600">Recent Dispatch Events</p>
        <div className="space-y-1 font-mono text-[11px] text-slate-600">
          {recentEvents
            .filter((e) => e.type !== 'rider.location' && e.type !== 'eta.updated')
            .slice(0, 4)
            .map((e) => (
              <div key={e.id} className="truncate">
                <span className="tabular-nums text-slate-400">{formatClock(e.timestamp)}</span>{' '}
                <span>{e.message}</span>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
