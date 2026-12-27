export interface LatLng {
  lat: number;
  lng: number;
}

export type OrderStatus =
  | 'PLACED'
  | 'PREPARING'
  | 'READY'
  | 'DISPATCHING'
  | 'ASSIGNED'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type RiderStatus = 'AVAILABLE' | 'BUSY' | 'OFFLINE';

export type DispatchJobStatus =
  | 'PENDING'
  | 'IN_FLIGHT'
  | 'RETRYING'
  | 'COMPLETED'
  | 'DEAD_LETTER'
  | 'CANCELLED';

export interface Restaurant {
  id: string;
  name: string;
  neighborhood: string;
  location: LatLng;
  avgPrepMinutes: number;
}

export interface OrderEta {
  etaSeconds: number;
  etaMinutes: number;
  distanceToPickupKm: number;
  distanceToDropoffKm: number;
  totalRemainingKm: number;
  estimatedSpeedKmh: number;
  pickupDwellSeconds: number;
  computedAt: number;
  phase: 'TO_RESTAURANT' | 'TO_CUSTOMER' | 'DELIVERED' | 'WAITING_FOR_RIDER';
}

export interface AssignmentRecord {
  riderId: string;
  riderName: string;
  assignedAt: number;
  distanceKm: number;
  dispatchLatencyMs: number;
  attempt: number;
  reason?: string;
}

export interface Order {
  id: string;
  restaurantId: string;
  restaurantName: string;
  customerName: string;
  pickupLocation: LatLng;
  dropoffLocation: LatLng;
  itemsSummary: string;
  weightKg: number;
  status: OrderStatus;
  version: number;
  assignedRiderId: string | null;
  assignedRiderName: string | null;
  eta: OrderEta | null;
  dispatchJobId: string | null;
  dispatchAttempts: number;
  dispatchLatencyMs: number | null;
  readyAt: number | null;
  assignedAt: number | null;
  pickedUpAt: number | null;
  deliveredAt: number | null;
  cancelledAt: number | null;
  createdAt: number;
  updatedAt: number;
  assignmentHistory: AssignmentRecord[];
}

export interface Rider {
  id: string;
  name: string;
  vehicle: 'BIKE' | 'SCOOTER' | 'EBIKE';
  status: RiderStatus;
  location: LatLng;
  headingDeg: number;
  speedKmh: number;
  capacity: number;
  maxLoadWeightKg: number;
  activeOrderIds: string[];
  currentLoadWeightKg: number;
  lastPingAt: number;
  lastSeq: number;
  isStale: boolean;
  totalCompleted: number;
  totalPings: number;
  createdAt: number;
  updatedAt: number;
}

export interface DispatchJob {
  id: string;
  orderId: string;
  status: DispatchJobStatus;
  attempts: number;
  maxAttempts: number;
  enqueuedAt: number;
  nextAttemptAt: number;
  startedAt: number | null;
  completedAt: number | null;
  lastError: string | null;
  excludedRiderIds: string[];
  assignedRiderId: string | null;
  queueWaitMs: number | null;
}

export interface DomainEvent {
  id: string;
  type: string;
  orderId?: string;
  riderId?: string;
  timestamp: number;
  message: string;
  payload?: Record<string, unknown>;
}

export interface SystemMetrics {
  uptimeSeconds: number;
  ordersTotal: number;
  ordersByStatus: Record<OrderStatus, number>;
  ridersTotal: number;
  ridersByStatus: Record<RiderStatus, number>;
  staleRiders: number;
  queue: {
    pending: number;
    inFlight: number;
    retrying: number;
    completed: number;
    deadLetter: number;
    enqueuedTotal: number;
    processedTotal: number;
    retriedTotal: number;
    avgQueueWaitMs: number;
  };
  dispatch: {
    avgLatencyMs: number;
    p95LatencyMs: number;
    maxLatencyMs: number;
    sampleCount: number;
  };
  ingestion: {
    totalPings: number;
    rejectedOutOfOrderPings: number;
    pingsPerSecond: number;
  };
  invariants: {
    doubleAssignmentAttemptsBlocked: number;
    capacityOverflowAttemptsBlocked: number;
    violationsDetected: number;
  };
  realtime: {
    sseClients: number;
    wsClients: number;
  };
  simulation: {
    running: boolean;
    ticksCompleted: number;
  };
}

export interface SnapshotPayload {
  orders: Order[];
  riders: Rider[];
  restaurants: Restaurant[];
  queue: {
    pending: DispatchJob[];
    inFlight: DispatchJob[];
    retrying: DispatchJob[];
    deadLetter: DispatchJob[];
    recentCompleted: DispatchJob[];
  };
  metrics: SystemMetrics;
  recentEvents: DomainEvent[];
}

export interface ConcurrencyTestResult {
  passed: boolean;
  doubleAssignmentRace: {
    concurrentAttempts: number;
    assignedCount: number;
    conflictCount: number;
    winningRiderId: string | null;
  };
  capacityGuard: {
    riderCapacity: number;
    attempts: Array<{ orderNum: number; ok: boolean; code?: string }>;
  };
  invariants: {
    violationsDetected: number;
    details: string[];
  };
  ranAt: number;
}
