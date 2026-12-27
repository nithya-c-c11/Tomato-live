import type {
  ConcurrencyTestResult,
  DispatchJob,
  Order,
  OrderStatus,
  Rider,
  RiderStatus,
  SnapshotPayload,
  SystemMetrics,
} from '../types';
import { localEngine } from './localEngine';

let useLocalMode = false;
let modeChecked = false;

export function isLocalFallbackMode(): boolean {
  return useLocalMode;
}

export function subscribeLocal(fn: (snap: SnapshotPayload) => void): () => void {
  return localEngine.subscribe(fn);
}

async function detectBackend(): Promise<boolean> {
  if (modeChecked) return !useLocalMode;
  modeChecked = true;
  try {
    const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      useLocalMode = true;
    }
  } catch {
    useLocalMode = true;
  }
  return !useLocalMode;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
    ...options,
  });

  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    useLocalMode = true;
    throw new Error('Static deployment mode active');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error?.message || `Request failed (${res.status})`;
    const err = new Error(message) as Error & { status?: number; code?: string; payload?: unknown };
    err.status = res.status;
    err.code = data?.error?.code;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export const api = {
  detectBackend,
  getSnapshot: async (): Promise<SnapshotPayload> => {
    if (!(await detectBackend())) return localEngine.getSnapshot();
    try {
      return await request<SnapshotPayload>('/api/snapshot');
    } catch {
      useLocalMode = true;
      return localEngine.getSnapshot();
    }
  },
  getMetrics: async (): Promise<SystemMetrics> => {
    if (useLocalMode) return localEngine.getSnapshot().metrics;
    return request<SystemMetrics>('/api/metrics');
  },
  createOrder: async (body: {
    restaurantId: string;
    customerName: string;
    dropoffLocation: { lat: number; lng: number };
    itemsSummary: string;
    weightKg: number;
    autoReady: boolean;
  }) => {
    if (useLocalMode) return localEngine.createOrder(body);
    return request<{ order: Order; job: DispatchJob | null }>('/api/orders', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  markOrderReady: async (orderId: string) => {
    if (useLocalMode) return localEngine.markOrderReady(orderId);
    return request<{ order: Order; job: DispatchJob }>(`/api/orders/${encodeURIComponent(orderId)}/ready`, {
      method: 'POST',
    });
  },
  transitionOrder: async (orderId: string, status: OrderStatus) => {
    if (useLocalMode) return localEngine.transitionOrder(orderId, status);
    return request<{ order: Order }>(`/api/orders/${encodeURIComponent(orderId)}/transition`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
  },
  reassignOrder: async (orderId: string, reason = 'operator-reassign') => {
    if (useLocalMode) return localEngine.reassignOrder(orderId);
    return request<{ order: Order; job: DispatchJob }>(`/api/orders/${encodeURIComponent(orderId)}/reassign`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  createRider: async (body: {
    name: string;
    vehicle: 'BIKE' | 'SCOOTER' | 'EBIKE';
    capacity: number;
    maxLoadWeightKg: number;
    location: { lat: number; lng: number };
  }) => {
    if (useLocalMode) return localEngine.createRider(body);
    return request<{ rider: Rider }>('/api/riders', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  setRiderStatus: async (riderId: string, status: 'AVAILABLE' | 'OFFLINE') => {
    if (useLocalMode) return localEngine.setRiderStatus(riderId, status);
    return request<{ rider: Rider }>(`/api/riders/${encodeURIComponent(riderId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },
  sendRiderPing: async (
    riderId: string,
    ping: { lat: number; lng: number; speedKmh?: number; seq?: number }
  ) => {
    if (useLocalMode) return localEngine.sendRiderPing(riderId, ping);
    return request<{ rider: Rider; accepted: boolean; reason?: string }>(
      `/api/riders/${encodeURIComponent(riderId)}/location`,
      {
        method: 'POST',
        body: JSON.stringify(ping),
      }
    );
  },
  retryDeadLetter: async (jobId: string) => {
    if (useLocalMode) return localEngine.retryDeadLetter(jobId);
    return request<{ job: DispatchJob }>(`/api/queue/dlq/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    });
  },
  startSim: async () => {
    if (useLocalMode) return localEngine.startSim();
    return request<{ running: boolean }>('/api/simulation/start', { method: 'POST' });
  },
  stopSim: async () => {
    if (useLocalMode) return localEngine.stopSim();
    return request<{ running: boolean }>('/api/simulation/stop', { method: 'POST' });
  },
  burstOrders: async (count = 12) => {
    if (useLocalMode) return localEngine.burstOrders(count);
    return request<{ enqueueDurationMs: number; count: number; orderIds: string[] }>(
      '/api/simulation/burst',
      {
        method: 'POST',
        body: JSON.stringify({ count }),
      }
    );
  },
  runConcurrencyTest: async () => {
    if (useLocalMode) return localEngine.runConcurrencyTest();
    return request<ConcurrencyTestResult>('/api/simulation/concurrency-test', { method: 'POST' });
  },
  resetCity: async () => {
    if (useLocalMode) return localEngine.reset();
    return request<SnapshotPayload>('/api/simulation/reset', { method: 'POST' });
  },
};

export const CITY_BOUNDS = {
  minLat: 12.900,
  maxLat: 13.000,
  minLng: 77.575,
  maxLng: 77.695,
};

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  PREPARING: 'Preparing',
  READY: 'Ready',
  DISPATCHING: 'Dispatching',
  ASSIGNED: 'Assigned',
  PICKED_UP: 'Picked up',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const ORDER_STATUS_TEXT_CLASS: Record<OrderStatus, string> = {
  PLACED: 'text-slate-600',
  PREPARING: 'text-amber-700',
  READY: 'text-red-700 font-medium',
  DISPATCHING: 'text-red-600 font-medium',
  ASSIGNED: 'text-blue-700 font-medium',
  PICKED_UP: 'text-emerald-700 font-medium',
  DELIVERED: 'text-slate-500',
  CANCELLED: 'text-slate-400',
};

export const RIDER_STATUS_TEXT_CLASS: Record<RiderStatus, string> = {
  AVAILABLE: 'text-emerald-700 font-medium',
  BUSY: 'text-amber-700 font-medium',
  OFFLINE: 'text-slate-500',
};

export function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatAge(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}
