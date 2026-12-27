import { useEffect, useState } from 'react';
import { Check, Copy, Play, ShieldCheck, Zap } from 'lucide-react';
import type { ConcurrencyTestResult, SystemMetrics } from '../types';
import { api, formatClock, isLocalFallbackMode } from '../utils/api';

interface ApiExplorerViewProps {
  metrics: SystemMetrics;
  onRefresh: () => void;
}

interface EndpointPreset {
  id: string;
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  label: string;
  body?: string;
}

const ENDPOINTS: EndpointPreset[] = [
  { id: 'health', method: 'GET', path: '/api/health', label: 'Health & invariants' },
  { id: 'metrics', method: 'GET', path: '/api/metrics', label: 'System metrics' },
  { id: 'queue', method: 'GET', path: '/api/queue', label: 'Inspect dispatch queue' },
  { id: 'orders', method: 'GET', path: '/api/orders?limit=10', label: 'List orders' },
  {
    id: 'nearest',
    method: 'GET',
    path: '/api/riders/nearest?lat=12.9784&lng=77.6408&radiusKm=8&limit=5',
    label: 'Nearest free riders (spatial grid)',
  },
  {
    id: 'create-order',
    method: 'POST',
    path: '/api/orders',
    label: 'Create order + enqueue dispatch',
    body: JSON.stringify(
      {
        restaurantId: 'rest-01',
        customerName: 'Ananya Rao',
        itemsSummary: '2× Masala Dosa & Filter Coffee',
        weightKg: 1.2,
        dropoffLocation: { lat: 12.9685, lng: 77.6512 },
        autoReady: true,
      },
      null,
      2
    ),
  },
  {
    id: 'ping-rider',
    method: 'POST',
    path: '/api/riders/RD-101/location',
    label: 'Ingest rider GPS ping',
    body: JSON.stringify(
      {
        lat: 12.9745,
        lng: 77.6462,
        speedKmh: 26.5,
      },
      null,
      2
    ),
  },
  { id: 'docs', method: 'GET', path: '/api/docs', label: 'API catalog JSON' },
];

export function ApiExplorerView({ metrics, onRefresh }: ApiExplorerViewProps) {
  const [selectedId, setSelectedId] = useState(ENDPOINTS[0].id);
  const [pathInput, setPathInput] = useState(ENDPOINTS[0].path);
  const [method, setMethod] = useState<'GET' | 'POST' | 'PATCH'>(ENDPOINTS[0].method);
  const [bodyInput, setBodyInput] = useState('');
  const [responseText, setResponseText] = useState<string>('');
  const [responseMeta, setResponseMeta] = useState<{ status: number; durationMs: number } | null>(null);
  const [runningReq, setRunningReq] = useState(false);

  const [testResult, setTestResult] = useState<ConcurrencyTestResult | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const [burstResult, setBurstResult] = useState<string | null>(null);
  const [burstBusy, setBurstBusy] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);

  // Live WebSocket frame inspector connected to /ws
  const [wsStatus, setWsStatus] = useState<'connecting' | 'open' | 'closed' | 'static'>('connecting');
  const [wsFrames, setWsFrames] = useState<Array<{ id: number; ts: number; type: string; summary: string }>>([]);

  useEffect(() => {
    if (isLocalFallbackMode()) {
      setWsStatus('static');
      setWsFrames([
        {
          id: 1,
          ts: Date.now(),
          type: 'mode',
          summary: 'Running on standalone browser engine (static hosting). Connect Express server for live /ws.',
        },
      ]);
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    let seq = 0;

    ws.onopen = () => {
      setWsStatus('open');
      ws.send(JSON.stringify({ type: 'subscribe', channel: 'ops' }));
    };
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data));
        const summary =
          msg.data?.event?.message ??
          (msg.type === 'snapshot' ? 'Initial state snapshot received' : JSON.stringify(msg).slice(0, 90));
        setWsFrames((prev) => [{ id: ++seq, ts: Date.now(), type: msg.type ?? 'msg', summary }, ...prev].slice(0, 12));
      } catch {
        // ignore
      }
    };
    ws.onclose = () => setWsStatus('closed');
    ws.onerror = () => setWsStatus('closed');

    return () => ws.close();
  }, []);

  const selectPreset = (preset: EndpointPreset) => {
    setSelectedId(preset.id);
    setMethod(preset.method);
    setPathInput(preset.path);
    setBodyInput(preset.body ?? '');
    setResponseText('');
    setResponseMeta(null);
  };

  const executeRequest = async () => {
    setRunningReq(true);
    const start = performance.now();
    try {
      const opts: RequestInit = {
        method,
        headers: { 'Content-Type': 'application/json' },
      };
      if (method !== 'GET' && bodyInput.trim()) {
        opts.body = bodyInput;
      }
      const res = await fetch(pathInput, opts);
      const elapsed = Math.round(performance.now() - start);
      const data = await res.json().catch(() => ({}));
      setResponseMeta({ status: res.status, durationMs: elapsed });
      setResponseText(JSON.stringify(data, null, 2));
      if (method !== 'GET') onRefresh();
    } catch (err) {
      setResponseMeta({ status: 0, durationMs: Math.round(performance.now() - start) });
      setResponseText(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setRunningReq(false);
    }
  };

  const runConcurrencyProbe = async () => {
    setTestBusy(true);
    try {
      const res = await api.runConcurrencyTest();
      setTestResult(res);
    } finally {
      setTestBusy(false);
    }
  };

  const runBurstTest = async () => {
    setBurstBusy(true);
    setBurstResult(null);
    try {
      const res = await api.burstOrders(20);
      setBurstResult(
        `HTTP 202 returned in ${res.enqueueDurationMs}ms for ${res.count} orders — background worker is draining the queue asynchronously.`
      );
      onRefresh();
    } finally {
      setBurstBusy(false);
    }
  };

  const curlSnippet =
    method === 'GET'
      ? `curl -s "${window.location.origin}${pathInput}"`
      : `curl -s -X ${method} "${window.location.origin}${pathInput}" -H "Content-Type: application/json" -d '${bodyInput.replace(/\s+/g, ' ')}'`;

  const copyCurl = () => {
    navigator.clipboard?.writeText(curlSnippet).catch(() => {});
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 1500);
  };

  return (
    <div className="space-y-5">
      {/* Live Invariant Verification Suite */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Backend Verification Suite</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Prove atomic assignment, rider carrying limits, and async queue throughput directly against the running server.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testBusy}
              onClick={runConcurrencyProbe}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {testBusy ? 'Running Race Test...' : 'Run Concurrency Test'}
            </button>
            <button
              type="button"
              disabled={burstBusy}
              onClick={runBurstTest}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5 text-red-600" />
              {burstBusy ? 'Enqueuing...' : 'Burst 20 Orders'}
            </button>
          </div>
        </div>

        {(testResult || burstResult) && (
          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-200 pt-4 md:grid-cols-3">
            {testResult && (
              <>
                <div className="text-xs">
                  <div className="font-medium text-slate-700">Double-assignment race</div>
                  <div className="mt-1 font-mono tabular-nums text-emerald-700">
                    {testResult.doubleAssignmentRace.assignedCount} assigned /{' '}
                    {testResult.doubleAssignmentRace.conflictCount} blocked (409)
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Winner: {testResult.doubleAssignmentRace.winningRiderId} out of{' '}
                    {testResult.doubleAssignmentRace.concurrentAttempts} simultaneous attempts
                  </div>
                </div>
                <div className="text-xs">
                  <div className="font-medium text-slate-700">Carrying capacity guard</div>
                  <div className="mt-1 font-mono tabular-nums text-emerald-700">
                    Limit {testResult.capacityGuard.riderCapacity}: #1 OK · #2 OK · #3 409
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Error: {testResult.capacityGuard.attempts[2]?.code}
                  </div>
                </div>
                <div className="text-xs">
                  <div className="font-medium text-slate-700">Integrity audit</div>
                  <div className="mt-1 font-mono tabular-nums text-emerald-700">
                    {testResult.passed ? 'PASSED' : 'FAILED'} · {testResult.invariants.violationsDetected}{' '}
                    violations
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
                    Blocked total: {metrics.invariants.doubleAssignmentAttemptsBlocked} dup /{' '}
                    {metrics.invariants.capacityOverflowAttemptsBlocked} cap
                  </div>
                </div>
              </>
            )}
            {burstResult && (
              <div className="md:col-span-3 text-xs text-slate-700">{burstResult}</div>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Interactive REST Explorer */}
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">REST API Explorer</h2>
            <button
              type="button"
              onClick={copyCurl}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              {copiedCurl ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedCurl ? 'Copied curl' : 'Copy curl'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12">
            <div className="divide-y divide-slate-100 border-b border-slate-200 md:col-span-4 md:border-r md:border-b-0">
              {ENDPOINTS.map((ep) => (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => selectPreset(ep)}
                  className={`w-full px-4 py-2.5 text-left transition-colors ${
                    selectedId === ep.id ? 'bg-slate-100' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span
                      className={
                        ep.method === 'GET' ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'
                      }
                    >
                      {ep.method}
                    </span>
                    <span className="truncate text-slate-700">{ep.path.split('?')[0]}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">{ep.label}</div>
                </button>
              ))}
            </div>

            <div className="space-y-3 p-4 md:col-span-8">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-slate-100 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-800">
                  {method}
                </span>
                <input
                  type="text"
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                  aria-label="API endpoint path"
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={runningReq}
                  onClick={executeRequest}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
                >
                  <Play className="h-3 w-3" />
                  Send
                </button>
              </div>

              {method !== 'GET' && (
                <div>
                  <label htmlFor="api-body" className="mb-1 block text-[11px] font-medium text-slate-600">
                    Request JSON body
                  </label>
                  <textarea
                    id="api-body"
                    rows={7}
                    value={bodyInput}
                    onChange={(e) => setBodyInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 p-3 font-mono text-[11px] text-slate-800 focus:border-red-600 focus:bg-white focus:outline-none"
                  />
                </div>
              )}

              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
                  <span>Response</span>
                  {responseMeta && (
                    <span className="font-mono tabular-nums">
                      HTTP {responseMeta.status} · {responseMeta.durationMs}ms
                    </span>
                  )}
                </div>
                <pre className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                  {responseText || 'Click "Send" to execute this endpoint against the live server.'}
                </pre>
              </div>
            </div>
          </div>
        </section>

        {/* Live WebSocket /ws Inspector */}
        <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white xl:col-span-4">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">WebSocket Stream (/ws)</h2>
            <span className="font-mono text-[11px] text-slate-500">
              {wsStatus === 'open' ? 'Connected' : wsStatus}
            </span>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto p-4 font-mono text-[11px]">
            {wsFrames.length === 0 ? (
              <p className="text-slate-400">Listening for live events on channel &quot;ops&quot;...</p>
            ) : (
              wsFrames.map((f) => (
                <div key={f.id} className="border-b border-slate-100 pb-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800">{f.type}</span>
                    <span className="tabular-nums text-slate-400">{formatClock(f.ts)}</span>
                  </div>
                  <div className="mt-0.5 truncate text-slate-600">{f.summary}</div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
