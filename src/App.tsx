import { useCallback, useEffect, useState } from 'react';
import { Pause, Play, RotateCcw, Zap } from 'lucide-react';
import { ApiExplorerView } from './components/ApiExplorerView';
import { CityMap } from './components/CityMap';
import { CityMap3D } from './components/CityMap3D';
import { NewOrderModal } from './components/NewOrderModal';
import { OrderInspector } from './components/OrderInspector';
import { OrdersQueueView } from './components/OrdersQueueView';
import { RidersView } from './components/RidersView';
import type { SnapshotPayload } from './types';
import { api, isLocalFallbackMode, subscribeLocal } from './utils/api';

type TabKey = 'map' | 'orders' | 'riders' | 'api';

const TABS: Array<{ key: TabKey; label: string; shortLabel: string }> = [
  { key: 'map', label: '3D Live Map', shortLabel: '3D Map' },
  { key: 'orders', label: 'Orders & Queue', shortLabel: 'Orders' },
  { key: 'riders', label: 'Riders Fleet', shortLabel: 'Riders' },
  { key: 'api', label: 'API & Tests', shortLabel: 'API' },
];

export default function App() {
  const [tab, setTab] = useState<TabKey>('map');
  const [mapMode, setMapMode] = useState<'3d' | '2d'>('3d');
  const [snapshot, setSnapshot] = useState<SnapshotPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedRiderId, setSelectedRiderId] = useState<string | null>(null);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [sseState, setSseState] = useState<'connecting' | 'live' | 'reconnecting' | 'browser'>('connecting');
  const [simBusy, setSimBusy] = useState(false);

  const refreshSnapshot = useCallback(async () => {
    try {
      const snap = await api.getSnapshot();
      setSnapshot(snap);
      setError(null);
      if (isLocalFallbackMode()) setSseState('browser');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach backend API');
    } finally {
      setLoading(false);
    }
  }, []);

  // Detect live Express backend (SSE) vs static Netlify deployment (in-browser engine)
  useEffect(() => {
    let es: EventSource | null = null;
    let syncTimer: number | null = null;
    let fallbackInterval: number | null = null;
    let unsubLocal: (() => void) | null = null;
    let cancelled = false;

    const init = async () => {
      const hasBackend = await api.detectBackend();
      if (cancelled) return;

      await refreshSnapshot();
      if (cancelled) return;

      if (!hasBackend || isLocalFallbackMode()) {
        setSseState('browser');
        unsubLocal = subscribeLocal((snap) => setSnapshot(snap));
        return;
      }

      es = new EventSource('/api/stream');
      const scheduleRefresh = () => {
        if (syncTimer !== null) return;
        syncTimer = window.setTimeout(() => {
          syncTimer = null;
          refreshSnapshot();
        }, 220);
      };

      es.onopen = () => setSseState('live');
      es.onerror = () => setSseState('reconnecting');
      es.addEventListener('snapshot', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data) as SnapshotPayload;
          setSnapshot(data);
          setLoading(false);
          setSseState('live');
        } catch {
          // ignore
        }
      });

      for (const evType of [
        'order.created',
        'order.ready',
        'order.dispatching',
        'order.assigned',
        'order.picked_up',
        'order.delivered',
        'order.cancelled',
        'order.requeued',
        'rider.location',
        'rider.status',
        'rider.stale',
        'eta.updated',
      ]) {
        es.addEventListener(evType, scheduleRefresh);
      }

      fallbackInterval = window.setInterval(() => {
        refreshSnapshot();
      }, 5000);
    };

    init();

    return () => {
      cancelled = true;
      es?.close();
      unsubLocal?.();
      if (syncTimer !== null) window.clearTimeout(syncTimer);
      if (fallbackInterval !== null) window.clearInterval(fallbackInterval);
    };
  }, [refreshSnapshot]);

  const handleToggleSim = async () => {
    if (!snapshot) return;
    setSimBusy(true);
    try {
      if (snapshot.metrics.simulation.running) {
        await api.stopSim();
      } else {
        await api.startSim();
      }
      await refreshSnapshot();
    } finally {
      setSimBusy(false);
    }
  };

  const handleBurst = async () => {
    setSimBusy(true);
    try {
      await api.burstOrders(12);
      await refreshSnapshot();
    } finally {
      setSimBusy(false);
    }
  };

  const handleReset = async () => {
    setSimBusy(true);
    try {
      const snap = await api.resetCity();
      setSnapshot(snap);
      setSelectedOrderId(null);
      setSelectedRiderId(null);
    } finally {
      setSimBusy(false);
    }
  };

  const activeOrdersCount = snapshot
    ? snapshot.metrics.ordersByStatus.PLACED +
      snapshot.metrics.ordersByStatus.PREPARING +
      snapshot.metrics.ordersByStatus.READY +
      snapshot.metrics.ordersByStatus.DISPATCHING +
      snapshot.metrics.ordersByStatus.ASSIGNED +
      snapshot.metrics.ordersByStatus.PICKED_UP
    : 0;

  return (
    <div className="flex min-h-screen flex-col bg-[#f6f7f9] text-slate-900">
      {/* Three-zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-3">
          <button
            type="button"
            onClick={() => setTab('map')}
            className="whitespace-nowrap shrink-0 font-display text-lg font-bold tracking-tight text-slate-900"
          >
            Tomato <span className="text-red-600">Live</span>
          </button>

          <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
            {TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`whitespace-nowrap shrink-0 border-b-2 py-1 text-sm font-medium transition-colors ${
                  tab === item.key
                    ? 'border-red-600 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setNewOrderOpen(true)}
              className="whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-red-700"
            >
              New Order
            </button>
          </div>
        </div>

        {/* Mobile navigation row */}
        <nav aria-label="Mobile sections" className="grid grid-cols-4 gap-1 border-t border-slate-100 px-3 py-2 md:hidden">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`whitespace-nowrap rounded-md px-2 py-1.5 text-center text-xs font-medium ${
                tab === item.key ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              {item.shortLabel}
            </button>
          ))}
        </nav>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1440px] flex-1 space-y-5 px-4 py-5 sm:px-6">
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
            {error}
          </div>
        )}

        {loading || !snapshot ? (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
            ))}
          </div>
        ) : (
          <>
            {/* Compact 4-Metric KPI Strip */}
            <section
              aria-label="Live dispatch metrics"
              className="grid grid-cols-2 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white lg:grid-cols-4 lg:divide-x lg:divide-y-0"
            >
              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">Active Orders</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
                    {activeOrdersCount}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    {snapshot.metrics.ordersByStatus.DELIVERED} delivered
                  </span>
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">Available Riders</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold tabular-nums text-emerald-700">
                    {snapshot.metrics.ridersByStatus.AVAILABLE}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    of {snapshot.metrics.ridersTotal} · {snapshot.metrics.ridersByStatus.BUSY} full
                  </span>
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">Avg Dispatch Latency</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
                    {snapshot.metrics.dispatch.sampleCount > 0
                      ? `${snapshot.metrics.dispatch.avgLatencyMs}ms`
                      : '—'}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    {snapshot.metrics.dispatch.sampleCount > 0
                      ? `p95 ${snapshot.metrics.dispatch.p95LatencyMs}ms`
                      : 'no samples yet'}
                  </span>
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="text-xs text-slate-500">Queue & Integrity</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
                    {snapshot.metrics.queue.pending +
                      snapshot.metrics.queue.inFlight +
                      snapshot.metrics.queue.retrying}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    queued · {snapshot.metrics.invariants.violationsDetected} violations
                  </span>
                </div>
              </div>
            </section>

            {/* Active Workspace View */}
            {tab === 'map' && (
              <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
                <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-8">
                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 px-4 py-3 sm:px-5">
                    <div className="flex items-center gap-2">
                      <h1 className="text-sm font-semibold text-slate-900">
                        {mapMode === '3d' ? '3D City Dispatch' : '2D City Dispatch'}
                      </h1>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-500">
                        {sseState === 'live'
                          ? 'Live SSE'
                          : sseState === 'browser'
                            ? 'Standalone demo'
                            : sseState}{' '}
                        · {snapshot.metrics.ingestion.totalPings} pings
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={simBusy}
                        onClick={handleToggleSim}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                          snapshot.metrics.simulation.running
                            ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                            : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        {snapshot.metrics.simulation.running ? (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            Stop Traffic
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            Run Traffic
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={simBusy}
                        onClick={handleBurst}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Zap className="h-3.5 w-3.5 text-red-600" />
                        Burst 12
                      </button>

                      {mapMode === '2d' && (
                        <button
                          type="button"
                          onClick={() => setMapMode('3d')}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                        >
                          3D View
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={simBusy}
                        onClick={handleReset}
                        aria-label="Reset city state"
                        title="Reset city state"
                        className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="h-[440px] flex-1 sm:h-[530px]">
                    {mapMode === '3d' ? (
                      <CityMap3D
                        restaurants={snapshot.restaurants}
                        riders={snapshot.riders}
                        orders={snapshot.orders}
                        selectedOrderId={selectedOrderId}
                        selectedRiderId={selectedRiderId}
                        onSelectOrder={setSelectedOrderId}
                        onSelectRider={setSelectedRiderId}
                        onSwitchTo2D={() => setMapMode('2d')}
                      />
                    ) : (
                      <CityMap
                        restaurants={snapshot.restaurants}
                        riders={snapshot.riders}
                        orders={snapshot.orders}
                        selectedOrderId={selectedOrderId}
                        selectedRiderId={selectedRiderId}
                        onSelectOrder={setSelectedOrderId}
                        onSelectRider={setSelectedRiderId}
                      />
                    )}
                  </div>
                </section>

                <aside className="flex h-[520px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-4 lg:h-[585px]">
                  <OrderInspector
                    orders={snapshot.orders}
                    riders={snapshot.riders}
                    recentEvents={snapshot.recentEvents}
                    selectedOrderId={selectedOrderId}
                    onSelectOrder={setSelectedOrderId}
                    onActionDone={refreshSnapshot}
                  />
                </aside>
              </div>
            )}

            {tab === 'orders' && (
              <OrdersQueueView
                orders={snapshot.orders}
                queue={snapshot.queue}
                metrics={snapshot.metrics}
                onSelectOrderAndMap={(orderId) => {
                  setSelectedOrderId(orderId);
                  setTab('map');
                }}
                onRefresh={refreshSnapshot}
              />
            )}

            {tab === 'riders' && (
              <RidersView riders={snapshot.riders} onRefresh={refreshSnapshot} />
            )}

            {tab === 'api' && (
              <ApiExplorerView metrics={snapshot.metrics} onRefresh={refreshSnapshot} />
            )}
          </>
        )}
      </main>

      <NewOrderModal
        open={newOrderOpen}
        restaurants={snapshot?.restaurants ?? []}
        onClose={() => setNewOrderOpen(false)}
        onCreated={(orderId) => {
          setSelectedOrderId(orderId);
          setTab('map');
          refreshSnapshot();
        }}
      />
    </div>
  );
}
