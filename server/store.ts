import crypto from 'node:crypto';
import { bearingDeg, computeOrderEta, haversineKm, smoothSpeedKmh, SpatialGridIndex } from './geo';
import { canTransitionOrder, deriveRiderStatus, getAllowedTransitions, validateAssignment } from './stateMachine';
import {
  DomainEvent,
  LatLng,
  Order,
  OrderStatus,
  Restaurant,
  Rider,
  RiderStatus,
} from './types';

export const RIDER_STALE_THRESHOLD_MS = 25_000;
const MAX_EVENTS_BUFFER = 180;
const MAX_LATENCY_SAMPLES = 500;
const IDEMPOTENCY_TTL_MS = 10 * 60_000;

export class DomainError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export interface CreateOrderInput {
  restaurantId: string;
  customerName: string;
  dropoffLocation: LatLng;
  itemsSummary: string;
  weightKg?: number;
  autoReady?: boolean;
  idempotencyKey?: string;
}

export interface CreateRiderInput {
  id?: string;
  name: string;
  vehicle?: 'BIKE' | 'SCOOTER' | 'EBIKE';
  capacity?: number;
  maxLoadWeightKg?: number;
  location: LatLng;
}

export interface LocationPingInput {
  lat: number;
  lng: number;
  speedKmh?: number;
  headingDeg?: number;
  seq?: number;
  recordedAt?: number;
}

export interface CandidateRider {
  rider: Rider;
  distanceKm: number;
  score: number;
}

export type StoreListener = (event: DomainEvent, snapshotRef?: { order?: Order; rider?: Rider }) => void;

export const SEED_RESTAURANTS: Restaurant[] = [
  { id: 'rest-01', name: 'Spice Route Kitchen', neighborhood: 'Indiranagar', location: { lat: 12.9784, lng: 77.6408 }, avgPrepMinutes: 14 },
  { id: 'rest-02', name: 'Corner House Grill', neighborhood: 'Koramangala', location: { lat: 12.9352, lng: 77.6245 }, avgPrepMinutes: 12 },
  { id: 'rest-03', name: 'Lavelle Woodfire', neighborhood: 'MG Road', location: { lat: 12.9716, lng: 77.5946 }, avgPrepMinutes: 18 },
  { id: 'rest-04', name: 'HSR Bowl Lab', neighborhood: 'HSR Layout', location: { lat: 12.9121, lng: 77.6446 }, avgPrepMinutes: 10 },
  { id: 'rest-05', name: 'Ulsoor Noodle Bar', neighborhood: 'Ulsoor', location: { lat: 12.9817, lng: 77.6284 }, avgPrepMinutes: 13 },
  { id: 'rest-06', name: 'Domlur Hearth', neighborhood: 'Domlur', location: { lat: 12.9609, lng: 77.6387 }, avgPrepMinutes: 15 },
  { id: 'rest-07', name: 'Richmond Dum Biryani', neighborhood: 'Richmond Town', location: { lat: 12.9612, lng: 77.6001 }, avgPrepMinutes: 16 },
  { id: 'rest-08', name: 'Bellandur Smokehouse', neighborhood: 'Bellandur', location: { lat: 12.9279, lng: 77.6762 }, avgPrepMinutes: 15 },
  { id: 'rest-09', name: 'Jayanagar Filter Tiffin', neighborhood: 'Jayanagar', location: { lat: 12.9250, lng: 77.5938 }, avgPrepMinutes: 9 },
  { id: 'rest-10', name: 'CV Raman Pizzeria', neighborhood: 'CV Raman Nagar', location: { lat: 12.9854, lng: 77.6602 }, avgPrepMinutes: 14 },
];

export const CITY_BOUNDS = {
  minLat: 12.900,
  maxLat: 13.000,
  minLng: 77.575,
  maxLng: 77.695,
  center: { lat: 12.952, lng: 77.632 },
};

export class DispatchStore {
  private readonly restaurants = new Map<string, Restaurant>();
  private readonly orders = new Map<string, Order>();
  private readonly riders = new Map<string, Rider>();
  private readonly geoIndex = new SpatialGridIndex();
  private readonly events: DomainEvent[] = [];
  private readonly listeners = new Set<StoreListener>();
  private readonly idempotencyCache = new Map<string, { orderId: string; expiresAt: number }>();

  private orderCounter = 1000;
  private riderCounter = 100;
  private eventCounter = 0;

  // Metrics & invariant tracking
  public readonly startedAt = Date.now();
  public doubleAssignmentAttemptsBlocked = 0;
  public capacityOverflowAttemptsBlocked = 0;
  public totalPings = 0;
  public rejectedOutOfOrderPings = 0;
  private readonly pingTimestamps: number[] = [];
  private readonly dispatchLatenciesMs: number[] = [];

  constructor(seedData = true) {
    if (seedData) {
      this.seedCity();
    }
  }

  onEvent(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(
    event: Omit<DomainEvent, 'id' | 'timestamp'>,
    snapshotRef?: { order?: Order; rider?: Rider }
  ): DomainEvent {
    const full: DomainEvent = {
      ...event,
      id: `evt-${++this.eventCounter}`,
      timestamp: Date.now(),
    };
    this.events.unshift(full);
    if (this.events.length > MAX_EVENTS_BUFFER) {
      this.events.length = MAX_EVENTS_BUFFER;
    }
    for (const listener of this.listeners) {
      listener(full, snapshotRef);
    }
    return full;
  }

  private nextOrderId(): string {
    return `TM-${++this.orderCounter}`;
  }

  private nextRiderId(): string {
    return `RD-${++this.riderCounter}`;
  }

  seedCity(): void {
    this.restaurants.clear();
    this.orders.clear();
    this.riders.clear();
    this.geoIndex.clear();
    this.events.length = 0;
    this.idempotencyCache.clear();
    this.dispatchLatenciesMs.length = 0;
    this.pingTimestamps.length = 0;
    this.doubleAssignmentAttemptsBlocked = 0;
    this.capacityOverflowAttemptsBlocked = 0;
    this.totalPings = 0;
    this.rejectedOutOfOrderPings = 0;
    this.orderCounter = 1000;
    this.riderCounter = 100;

    for (const r of SEED_RESTAURANTS) {
      this.restaurants.set(r.id, { ...r, location: { ...r.location } });
    }

    const now = Date.now();
    const riderSeeds: Array<{ name: string; vehicle: 'BIKE' | 'SCOOTER' | 'EBIKE'; lat: number; lng: number; capacity: number; maxWeight: number }> = [
      { name: 'Arjun Nair', vehicle: 'SCOOTER', lat: 12.9762, lng: 77.6431, capacity: 2, maxWeight: 8 },
      { name: 'Priya Menon', vehicle: 'EBIKE', lat: 12.9375, lng: 77.6212, capacity: 2, maxWeight: 6 },
      { name: 'Karthik Rao', vehicle: 'BIKE', lat: 12.9701, lng: 77.5975, capacity: 3, maxWeight: 10 },
      { name: 'Sneha Kulkarni', vehicle: 'SCOOTER', lat: 12.9154, lng: 77.6410, capacity: 2, maxWeight: 8 },
      { name: 'Rohan Desai', vehicle: 'BIKE', lat: 12.9802, lng: 77.6305, capacity: 2, maxWeight: 8 },
      { name: 'Meera Iyer', vehicle: 'EBIKE', lat: 12.9592, lng: 77.6361, capacity: 2, maxWeight: 6 },
      { name: 'Vikram Shetty', vehicle: 'BIKE', lat: 12.9635, lng: 77.6032, capacity: 3, maxWeight: 12 },
      { name: 'Ananya Verma', vehicle: 'SCOOTER', lat: 12.9301, lng: 77.6725, capacity: 2, maxWeight: 8 },
      { name: 'Deepak Sharma', vehicle: 'SCOOTER', lat: 12.9285, lng: 77.5980, capacity: 2, maxWeight: 8 },
      { name: 'Neha Joshi', vehicle: 'EBIKE', lat: 12.9830, lng: 77.6560, capacity: 2, maxWeight: 6 },
      { name: 'Siddharth Gupta', vehicle: 'BIKE', lat: 12.9488, lng: 77.6260, capacity: 3, maxWeight: 10 },
      { name: 'Kavya Reddy', vehicle: 'SCOOTER', lat: 12.9554, lng: 77.6145, capacity: 2, maxWeight: 8 },
      { name: 'Imran Siddiqui', vehicle: 'BIKE', lat: 12.9665, lng: 77.6520, capacity: 2, maxWeight: 8 },
      { name: 'Divya Krishnan', vehicle: 'EBIKE', lat: 12.9420, lng: 77.6540, capacity: 2, maxWeight: 6 },
    ];

    for (const seed of riderSeeds) {
      const id = this.nextRiderId();
      const rider: Rider = {
        id,
        name: seed.name,
        vehicle: seed.vehicle,
        status: RiderStatus.AVAILABLE,
        location: { lat: seed.lat, lng: seed.lng },
        headingDeg: Math.round(Math.random() * 360),
        speedKmh: 22 + Math.round(Math.random() * 8),
        capacity: seed.capacity,
        maxLoadWeightKg: seed.maxWeight,
        activeOrderIds: [],
        currentLoadWeightKg: 0,
        lastPingAt: now,
        lastSeq: 1,
        isStale: false,
        totalCompleted: 4 + Math.floor(Math.random() * 20),
        totalPings: 1,
        createdAt: now - 3600_000,
        updatedAt: now,
      };
      this.riders.set(id, rider);
      this.geoIndex.upsert(id, rider.location);
    }

    // Seed 5 initial active orders in realistic lifecycle states
    const o1 = this.createOrder({
      restaurantId: 'rest-01',
      customerName: 'Aarav Sen',
      dropoffLocation: { lat: 12.9685, lng: 77.6521 },
      itemsSummary: '2× Malabar Parotta Combo',
      weightKg: 1.4,
    }).order;
    this.markOrderReady(o1.id);
    this.assignOrderToRiderAtomic(o1.id, 'RD-101', 1, 'initial-seed');
    this.transitionOrder(o1.id, OrderStatus.PICKED_UP);

    const o2 = this.createOrder({
      restaurantId: 'rest-02',
      customerName: 'Ishita Malhotra',
      dropoffLocation: { lat: 12.9445, lng: 77.6142 },
      itemsSummary: '1× Peri-Peri Bowl & Cooler',
      weightKg: 1.1,
    }).order;
    this.markOrderReady(o2.id);
    this.assignOrderToRiderAtomic(o2.id, 'RD-102', 1, 'initial-seed');

    const o3 = this.createOrder({
      restaurantId: 'rest-03',
      customerName: 'Kabir Bhatia',
      dropoffLocation: { lat: 12.9598, lng: 77.6064 },
      itemsSummary: '1× Truffle Mushroom Pizza',
      weightKg: 0.9,
    }).order;
    this.markOrderReady(o3.id);
    this.assignOrderToRiderAtomic(o3.id, 'RD-103', 1, 'initial-seed');

    const o4 = this.createOrder({
      restaurantId: 'rest-04',
      customerName: 'Maya Kapoor',
      dropoffLocation: { lat: 12.9218, lng: 77.6512 },
      itemsSummary: '2× Harvest Grain Bowls',
      weightKg: 1.2,
    }).order;
    this.transitionOrder(o4.id, OrderStatus.PREPARING);

    const o5 = this.createOrder({
      restaurantId: 'rest-06',
      customerName: 'Nikhil Menon',
      dropoffLocation: { lat: 12.9710, lng: 77.6248 },
      itemsSummary: '3× Sourdough Flatbreads',
      weightKg: 1.8,
    }).order;
    this.transitionOrder(o5.id, OrderStatus.PREPARING);
  }

  getRestaurants(): Restaurant[] {
    return Array.from(this.restaurants.values());
  }

  getRestaurant(id: string): Restaurant | undefined {
    return this.restaurants.get(id);
  }

  listOrders(filter?: { status?: OrderStatus; riderId?: string; restaurantId?: string; limit?: number }): Order[] {
    let list = Array.from(this.orders.values());
    if (filter?.status) list = list.filter((o) => o.status === filter.status);
    if (filter?.riderId) list = list.filter((o) => o.assignedRiderId === filter.riderId);
    if (filter?.restaurantId) list = list.filter((o) => o.restaurantId === filter.restaurantId);
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    if (filter?.limit && filter.limit > 0) list = list.slice(0, filter.limit);
    return list;
  }

  getOrder(id: string): Order | undefined {
    return this.orders.get(id);
  }

  listRiders(filter?: { status?: RiderStatus; near?: LatLng; includeOffline?: boolean }): Array<Rider & { distanceKm?: number }> {
    let list: Array<Rider & { distanceKm?: number }> = Array.from(this.riders.values()).map((r) => ({
      ...r,
      activeOrderIds: [...r.activeOrderIds],
    }));
    if (filter?.status) list = list.filter((r) => r.status === filter.status);
    if (filter?.includeOffline === false) list = list.filter((r) => r.status !== RiderStatus.OFFLINE);
    if (filter?.near) {
      list = list
        .map((r) => ({
          ...r,
          distanceKm: Number(haversineKm(filter.near!, r.location).toFixed(2)),
        }))
        .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0));
    } else {
      list.sort((a, b) => a.id.localeCompare(b.id));
    }
    return list;
  }

  getRider(id: string): Rider | undefined {
    return this.riders.get(id);
  }

  getRecentEvents(limit = 50): DomainEvent[] {
    return this.events.slice(0, limit);
  }

  createOrder(input: CreateOrderInput): { order: Order; idempotentReplay: boolean } {
    if (input.idempotencyKey) {
      this.pruneIdempotencyCache();
      const cached = this.idempotencyCache.get(input.idempotencyKey);
      if (cached) {
        const existing = this.orders.get(cached.orderId);
        if (existing) return { order: existing, idempotentReplay: true };
      }
    }

    const restaurant = this.restaurants.get(input.restaurantId);
    if (!restaurant) {
      throw new DomainError(404, 'RESTAURANT_NOT_FOUND', `Restaurant '${input.restaurantId}' not found`);
    }

    const now = Date.now();
    const id = this.nextOrderId();
    const order: Order = {
      id,
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      customerName: input.customerName.trim(),
      pickupLocation: { ...restaurant.location },
      dropoffLocation: { lat: input.dropoffLocation.lat, lng: input.dropoffLocation.lng },
      itemsSummary: input.itemsSummary.trim(),
      weightKg: Number((input.weightKg ?? 1.2).toFixed(2)),
      status: OrderStatus.PLACED,
      version: 1,
      assignedRiderId: null,
      assignedRiderName: null,
      eta: null,
      dispatchJobId: null,
      dispatchAttempts: 0,
      dispatchLatencyMs: null,
      readyAt: null,
      assignedAt: null,
      pickedUpAt: null,
      deliveredAt: null,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
      assignmentHistory: [],
    };
    order.eta = computeOrderEta({
      orderStatus: order.status,
      pickupLocation: order.pickupLocation,
      dropoffLocation: order.dropoffLocation,
      riderLocation: null,
      riderSpeedKmh: 24,
      now,
    });

    this.orders.set(id, order);
    if (input.idempotencyKey) {
      this.idempotencyCache.set(input.idempotencyKey, {
        orderId: id,
        expiresAt: now + IDEMPOTENCY_TTL_MS,
      });
    }

    this.emit(
      {
        type: 'order.created',
        orderId: order.id,
        message: `Order ${order.id} placed at ${restaurant.name} for ${order.customerName}`,
        payload: { restaurantId: restaurant.id, weightKg: order.weightKg },
      },
      { order }
    );

    if (input.autoReady) {
      this.markOrderReady(order.id);
    }

    return { order, idempotentReplay: false };
  }

  private pruneIdempotencyCache(): void {
    const now = Date.now();
    for (const [key, val] of this.idempotencyCache) {
      if (val.expiresAt <= now) this.idempotencyCache.delete(key);
    }
  }

  markOrderReady(orderId: string): Order {
    const order = this.orders.get(orderId);
    if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${orderId}' not found`);

    if (order.status === OrderStatus.READY || order.status === OrderStatus.DISPATCHING) {
      return order;
    }

    if (!canTransitionOrder(order.status, OrderStatus.READY)) {
      throw new DomainError(
        409,
        'INVALID_TRANSITION',
        `Cannot mark order ${orderId} READY from state ${order.status}`,
        { allowed: getAllowedTransitions(order.status) }
      );
    }

    const now = Date.now();
    order.status = OrderStatus.READY;
    order.readyAt = now;
    order.updatedAt = now;
    order.version += 1;

    this.emit(
      {
        type: 'order.ready',
        orderId: order.id,
        message: `Order ${order.id} food ready at ${order.restaurantName} — queued for dispatch`,
      },
      { order }
    );

    return order;
  }

  markOrderDispatching(orderId: string, jobId: string): Order | undefined {
    const order = this.orders.get(orderId);
    if (!order) return undefined;
    if (order.assignedRiderId !== null) return order;
    if (order.status === OrderStatus.READY || order.status === OrderStatus.DISPATCHING) {
      order.status = OrderStatus.DISPATCHING;
      order.dispatchJobId = jobId;
      order.updatedAt = Date.now();
      order.version += 1;
      this.emit(
        {
          type: 'order.dispatching',
          orderId: order.id,
          message: `Dispatch worker searching nearest rider for ${order.id}`,
          payload: { jobId },
        },
        { order }
      );
    }
    return order;
  }

  transitionOrder(orderId: string, nextStatus: OrderStatus, expectedVersion?: number): Order {
    const order = this.orders.get(orderId);
    if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${orderId}' not found`);

    if (expectedVersion !== undefined && order.version !== expectedVersion) {
      throw new DomainError(409, 'VERSION_CONFLICT', `Order ${orderId} version mismatch`, {
        expectedVersion,
        currentVersion: order.version,
      });
    }

    if (order.status === nextStatus) return order;

    if (!canTransitionOrder(order.status, nextStatus)) {
      throw new DomainError(
        409,
        'INVALID_TRANSITION',
        `Cannot transition order ${orderId} from ${order.status} to ${nextStatus}`,
        { allowed: getAllowedTransitions(order.status) }
      );
    }

    const now = Date.now();
    order.status = nextStatus;
    order.updatedAt = now;
    order.version += 1;

    if (nextStatus === OrderStatus.READY && !order.readyAt) {
      order.readyAt = now;
    }

    if (nextStatus === OrderStatus.PICKED_UP) {
      order.pickedUpAt = now;
      const rider = order.assignedRiderId ? this.riders.get(order.assignedRiderId) : undefined;
      order.eta = computeOrderEta({
        orderStatus: order.status,
        pickupLocation: order.pickupLocation,
        dropoffLocation: order.dropoffLocation,
        riderLocation: rider?.location ?? order.pickupLocation,
        riderSpeedKmh: rider?.speedKmh ?? 24,
        now,
      });
      this.emit(
        {
          type: 'order.picked_up',
          orderId: order.id,
          riderId: order.assignedRiderId ?? undefined,
          message: `${order.assignedRiderName ?? 'Rider'} picked up ${order.id} — ETA ${order.eta.etaMinutes} min`,
        },
        { order, rider }
      );
    } else if (nextStatus === OrderStatus.DELIVERED) {
      order.deliveredAt = now;
      order.eta = computeOrderEta({
        orderStatus: order.status,
        pickupLocation: order.pickupLocation,
        dropoffLocation: order.dropoffLocation,
        riderLocation: order.dropoffLocation,
        riderSpeedKmh: 0,
        now,
      });
      const rider = order.assignedRiderId ? this.releaseOrderFromRider(order, true) : undefined;
      this.emit(
        {
          type: 'order.delivered',
          orderId: order.id,
          riderId: rider?.id,
          message: `Order ${order.id} delivered by ${rider?.name ?? 'rider'}`,
        },
        { order, rider }
      );
    } else if (nextStatus === OrderStatus.CANCELLED) {
      order.cancelledAt = now;
      order.eta = null;
      const rider = order.assignedRiderId ? this.releaseOrderFromRider(order, false) : undefined;
      this.emit(
        {
          type: 'order.cancelled',
          orderId: order.id,
          riderId: rider?.id,
          message: `Order ${order.id} cancelled`,
        },
        { order, rider }
      );
    } else if (nextStatus === OrderStatus.READY) {
      this.emit(
        {
          type: 'order.ready',
          orderId: order.id,
          message: `Order ${order.id} marked ready`,
        },
        { order }
      );
    }

    return order;
  }

  private releaseOrderFromRider(order: Order, completed: boolean): Rider | undefined {
    if (!order.assignedRiderId) return undefined;
    const rider = this.riders.get(order.assignedRiderId);
    if (!rider) return undefined;

    rider.activeOrderIds = rider.activeOrderIds.filter((id) => id !== order.id);
    rider.currentLoadWeightKg = Math.max(0, Number((rider.currentLoadWeightKg - order.weightKg).toFixed(2)));
    if (completed) {
      rider.totalCompleted += 1;
    }
    rider.status = deriveRiderStatus(rider);
    rider.updatedAt = Date.now();
    return rider;
  }

  releaseForReassignment(orderId: string, reason = 'manual-reassign'): { order: Order; previousRiderId: string | null } {
    const order = this.orders.get(orderId);
    if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${orderId}' not found`);
    if (order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELLED || order.status === OrderStatus.PICKED_UP) {
      throw new DomainError(409, 'CANNOT_REASSIGN', `Order ${orderId} cannot be reassigned from state ${order.status}`);
    }

    const previousRiderId = order.assignedRiderId;
    const previousRider = previousRiderId ? this.releaseOrderFromRider(order, false) : undefined;
    order.assignedRiderId = null;
    order.assignedRiderName = null;
    order.assignedAt = null;
    order.status = OrderStatus.READY;
    order.readyAt = order.readyAt ?? Date.now();
    order.updatedAt = Date.now();
    order.version += 1;
    order.eta = computeOrderEta({
      orderStatus: order.status,
      pickupLocation: order.pickupLocation,
      dropoffLocation: order.dropoffLocation,
      riderLocation: null,
      riderSpeedKmh: 24,
    });

    this.emit(
      {
        type: 'order.requeued',
        orderId: order.id,
        riderId: previousRiderId ?? undefined,
        message: `Order ${order.id} released (${reason}) and requeued for dispatch`,
      },
      { order, rider: previousRider }
    );

    return { order, previousRiderId };
  }

  /**
   * CRITICAL SECTION — Atomic single-turn assignment transaction.
   * Guarantees:
   *  1) No order can ever be assigned to two riders.
   *  2) No rider can ever exceed carrying count or weight capacity.
   *  3) Stale or offline riders are rejected unless explicitly overridden.
   */
  assignOrderToRiderAtomic(
    orderId: string,
    riderId: string,
    attempt = 1,
    reason?: string,
    options?: { allowStale?: boolean }
  ): { order: Order; rider: Rider; distanceKm: number; dispatchLatencyMs: number } {
    const order = this.orders.get(orderId);
    if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${orderId}' not found`);

    const rider = this.riders.get(riderId);
    if (!rider) throw new DomainError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);

    const guard = validateAssignment(order, rider, options);
    if (!guard.ok) {
      if (guard.code === 'ORDER_ALREADY_ASSIGNED') {
        this.doubleAssignmentAttemptsBlocked += 1;
      } else if (guard.code === 'CAPACITY_EXCEEDED' || guard.code === 'WEIGHT_LIMIT_EXCEEDED') {
        this.capacityOverflowAttemptsBlocked += 1;
      }
      throw new DomainError(409, guard.code, guard.message, {
        orderId: order.id,
        riderId: rider.id,
        currentAssignedRiderId: order.assignedRiderId,
        riderLoad: `${rider.activeOrderIds.length}/${rider.capacity}`,
        riderWeightKg: `${rider.currentLoadWeightKg}/${rider.maxLoadWeightKg}`,
      });
    }

    const now = Date.now();
    const distanceKm = Number(haversineKm(rider.location, order.pickupLocation).toFixed(2));
    const dispatchLatencyMs = order.readyAt ? Math.max(1, now - order.readyAt) : 1;

    // Mutate both aggregates together synchronously (atomic in Node's single-threaded turn)
    order.assignedRiderId = rider.id;
    order.assignedRiderName = rider.name;
    order.status = OrderStatus.ASSIGNED;
    order.assignedAt = now;
    order.dispatchAttempts = Math.max(order.dispatchAttempts, attempt);
    order.dispatchLatencyMs = dispatchLatencyMs;
    order.updatedAt = now;
    order.version += 1;
    order.assignmentHistory.push({
      riderId: rider.id,
      riderName: rider.name,
      assignedAt: now,
      distanceKm,
      dispatchLatencyMs,
      attempt,
      reason,
    });
    order.eta = computeOrderEta({
      orderStatus: order.status,
      pickupLocation: order.pickupLocation,
      dropoffLocation: order.dropoffLocation,
      riderLocation: rider.location,
      riderSpeedKmh: rider.speedKmh,
      now,
    });

    rider.activeOrderIds.push(order.id);
    rider.currentLoadWeightKg = Number((rider.currentLoadWeightKg + order.weightKg).toFixed(2));
    rider.status = deriveRiderStatus(rider);
    rider.updatedAt = now;

    if (reason !== 'initial-seed') {
      this.dispatchLatenciesMs.push(dispatchLatencyMs);
      if (this.dispatchLatenciesMs.length > MAX_LATENCY_SAMPLES) {
        this.dispatchLatenciesMs.shift();
      }
    }

    this.emit(
      {
        type: 'order.assigned',
        orderId: order.id,
        riderId: rider.id,
        message: `Assigned ${order.id} to ${rider.name} (${distanceKm} km away · ${dispatchLatencyMs}ms)`,
        payload: { distanceKm, dispatchLatencyMs, etaMinutes: order.eta.etaMinutes, attempt },
      },
      { order, rider }
    );

    return { order, rider, distanceKm, dispatchLatencyMs };
  }

  /**
   * Finds nearest eligible riders using the spatial grid index with expanding radii.
   */
  findNearestEligibleRiders(
    pickupLocation: LatLng,
    weightKg: number,
    options?: { excludeRiderIds?: string[]; limit?: number; maxRadiusKm?: number }
  ): CandidateRider[] {
    const excluded = new Set(options?.excludeRiderIds ?? []);
    const limit = options?.limit ?? 5;
    const maxRadiusKm = options?.maxRadiusKm ?? 15;
    const radii = [2, 4, 8, maxRadiusKm];

    const seen = new Set<string>();
    const eligible: CandidateRider[] = [];

    for (const rKm of radii) {
      const candidateIds = this.geoIndex.queryRadiusCandidateIds(pickupLocation, rKm);
      for (const id of candidateIds) {
        if (seen.has(id) || excluded.has(id)) continue;
        seen.add(id);

        const rider = this.riders.get(id);
        if (!rider) continue;
        if (rider.status === RiderStatus.OFFLINE || rider.isStale) continue;
        if (rider.activeOrderIds.length >= rider.capacity) continue;
        if (rider.currentLoadWeightKg + weightKg > rider.maxLoadWeightKg + 1e-6) continue;

        const distanceKm = haversineKm(rider.location, pickupLocation);
        if (distanceKm > maxRadiusKm) continue;

        // Slight load penalty favors idle riders over partially-loaded riders at nearly equal distance
        const loadPenaltyKm = rider.activeOrderIds.length * 0.65;
        eligible.push({
          rider,
          distanceKm: Number(distanceKm.toFixed(3)),
          score: Number((distanceKm + loadPenaltyKm).toFixed(3)),
        });
      }
      if (eligible.length >= limit) break;
    }

    eligible.sort((a, b) => a.score - b.score || a.distanceKm - b.distanceKm);
    return eligible.slice(0, limit);
  }

  createRider(input: CreateRiderInput): Rider {
    const id = input.id?.trim() || this.nextRiderId();
    if (this.riders.has(id)) {
      throw new DomainError(409, 'RIDER_EXISTS', `Rider '${id}' already exists`);
    }
    const now = Date.now();
    const rider: Rider = {
      id,
      name: input.name.trim(),
      vehicle: input.vehicle ?? 'SCOOTER',
      status: RiderStatus.AVAILABLE,
      location: { lat: input.location.lat, lng: input.location.lng },
      headingDeg: 0,
      speedKmh: 24,
      capacity: input.capacity ?? 2,
      maxLoadWeightKg: input.maxLoadWeightKg ?? 8,
      activeOrderIds: [],
      currentLoadWeightKg: 0,
      lastPingAt: now,
      lastSeq: 0,
      isStale: false,
      totalCompleted: 0,
      totalPings: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.riders.set(id, rider);
    this.geoIndex.upsert(id, rider.location);
    this.emit(
      {
        type: 'rider.status',
        riderId: rider.id,
        message: `Rider ${rider.name} (${rider.id}) joined fleet`,
      },
      { rider }
    );
    return rider;
  }

  setRiderStatus(riderId: string, status: RiderStatus.AVAILABLE | RiderStatus.OFFLINE): Rider {
    const rider = this.riders.get(riderId);
    if (!rider) throw new DomainError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);

    if (status === RiderStatus.OFFLINE && rider.activeOrderIds.length > 0) {
      throw new DomainError(
        409,
        'RIDER_HAS_ACTIVE_ORDERS',
        `Cannot set rider ${riderId} offline while carrying ${rider.activeOrderIds.length} active order(s)`
      );
    }

    rider.status = status === RiderStatus.OFFLINE ? RiderStatus.OFFLINE : deriveRiderStatus({ ...rider, status: RiderStatus.AVAILABLE });
    rider.updatedAt = Date.now();
    if (status === RiderStatus.AVAILABLE) {
      rider.lastPingAt = Date.now();
      rider.isStale = false;
    }

    this.emit(
      {
        type: 'rider.status',
        riderId: rider.id,
        message: `Rider ${rider.name} is now ${rider.status}`,
      },
      { rider }
    );
    return rider;
  }

  /**
   * High-throughput 5-second GPS location ping ingestion.
   * Rejects out-of-order pings via monotonic `seq` or stale `recordedAt`.
   * Recomputes ETA for every active order carried by this rider.
   */
  ingestRiderPing(
    riderId: string,
    ping: LocationPingInput
  ): { rider: Rider; accepted: boolean; reason?: string; updatedOrders: Order[] } {
    const rider = this.riders.get(riderId);
    if (!rider) throw new DomainError(404, 'RIDER_NOT_FOUND', `Rider '${riderId}' not found`);

    const now = Date.now();
    const recordedAt = ping.recordedAt ?? now;

    if (ping.seq !== undefined && ping.seq <= rider.lastSeq) {
      this.rejectedOutOfOrderPings += 1;
      return { rider, accepted: false, reason: `Out-of-order seq ${ping.seq} <= ${rider.lastSeq}`, updatedOrders: [] };
    }
    if (ping.recordedAt !== undefined && recordedAt + 500 < rider.lastPingAt) {
      this.rejectedOutOfOrderPings += 1;
      return { rider, accepted: false, reason: `Stale recordedAt ${recordedAt} < ${rider.lastPingAt}`, updatedOrders: [] };
    }

    const prevLoc = rider.location;
    const nextLoc = { lat: Number(ping.lat.toFixed(6)), lng: Number(ping.lng.toFixed(6)) };
    const distMovedKm = haversineKm(prevLoc, nextLoc);

    let derivedSpeed = ping.speedKmh;
    if (derivedSpeed === undefined && rider.lastPingAt > 0 && distMovedKm > 0.005) {
      const dtHours = Math.max(1, now - rider.lastPingAt) / 3_600_000;
      const implied = distMovedKm / dtHours;
      if (implied <= 90) derivedSpeed = implied;
    }

    rider.headingDeg =
      ping.headingDeg !== undefined
        ? Math.round(ping.headingDeg)
        : distMovedKm > 0.004
          ? Math.round(bearingDeg(prevLoc, nextLoc))
          : rider.headingDeg;
    rider.speedKmh = smoothSpeedKmh(rider.speedKmh, derivedSpeed);
    rider.location = nextLoc;
    rider.lastPingAt = recordedAt > now ? now : recordedAt;
    rider.lastSeq = ping.seq !== undefined ? ping.seq : rider.lastSeq + 1;
    rider.isStale = false;
    rider.totalPings += 1;
    rider.updatedAt = now;

    this.geoIndex.upsert(rider.id, nextLoc);
    this.totalPings += 1;
    this.pingTimestamps.push(now);
    const cutoff = now - 10_000;
    while (this.pingTimestamps.length > 0 && this.pingTimestamps[0] < cutoff) {
      this.pingTimestamps.shift();
    }

    const updatedOrders: Order[] = [];
    for (const orderId of rider.activeOrderIds) {
      const order = this.orders.get(orderId);
      if (!order) continue;
      const prevEtaMin = order.eta?.etaMinutes;
      order.eta = computeOrderEta({
        orderStatus: order.status,
        pickupLocation: order.pickupLocation,
        dropoffLocation: order.dropoffLocation,
        riderLocation: rider.location,
        riderSpeedKmh: rider.speedKmh,
        now,
      });
      order.updatedAt = now;
      updatedOrders.push(order);

      this.emit(
        {
          type: 'eta.updated',
          orderId: order.id,
          riderId: rider.id,
          message: `Order ${order.id} ETA updated to ${order.eta.etaMinutes} min`,
          payload: {
            etaSeconds: order.eta.etaSeconds,
            etaMinutes: order.eta.etaMinutes,
            changed: prevEtaMin !== order.eta.etaMinutes,
            riderLocation: rider.location,
          },
        },
        { order, rider }
      );
    }

    this.emit(
      {
        type: 'rider.location',
        riderId: rider.id,
        message: `Ping from ${rider.id}`,
        payload: {
          lat: rider.location.lat,
          lng: rider.location.lng,
          headingDeg: rider.headingDeg,
          speedKmh: rider.speedKmh,
          activeOrderIds: rider.activeOrderIds,
        },
      },
      { rider }
    );

    return { rider, accepted: true, updatedOrders };
  }

  reapStaleRiders(thresholdMs = RIDER_STALE_THRESHOLD_MS): Rider[] {
    const now = Date.now();
    const newlyStale: Rider[] = [];
    for (const rider of this.riders.values()) {
      if (rider.status === RiderStatus.OFFLINE) continue;
      const shouldBeStale = now - rider.lastPingAt > thresholdMs;
      if (shouldBeStale && !rider.isStale) {
        rider.isStale = true;
        rider.updatedAt = now;
        newlyStale.push(rider);
        this.emit(
          {
            type: 'rider.stale',
            riderId: rider.id,
            message: `Rider ${rider.name} (${rider.id}) telemetry stale — excluded from new dispatch`,
          },
          { rider }
        );
      }
    }
    return newlyStale;
  }

  checkInvariants(): { violationsDetected: number; details: string[] } {
    const details: string[] = [];
    const seenOrderAssignments = new Map<string, string>();

    for (const rider of this.riders.values()) {
      if (rider.activeOrderIds.length > rider.capacity) {
        details.push(`Rider ${rider.id} exceeds capacity (${rider.activeOrderIds.length}/${rider.capacity})`);
      }
      if (rider.currentLoadWeightKg > rider.maxLoadWeightKg + 0.01) {
        details.push(`Rider ${rider.id} exceeds weight (${rider.currentLoadWeightKg}/${rider.maxLoadWeightKg})`);
      }
      for (const orderId of rider.activeOrderIds) {
        if (seenOrderAssignments.has(orderId)) {
          details.push(`Order ${orderId} assigned to both ${seenOrderAssignments.get(orderId)} and ${rider.id}`);
        }
        seenOrderAssignments.set(orderId, rider.id);
      }
    }

    for (const order of this.orders.values()) {
      if (
        (order.status === OrderStatus.ASSIGNED || order.status === OrderStatus.PICKED_UP) &&
        order.assignedRiderId
      ) {
        const mapped = seenOrderAssignments.get(order.id);
        if (mapped !== order.assignedRiderId) {
          details.push(`Order ${order.id} rider pointer mismatch (${order.assignedRiderId} vs ${mapped})`);
        }
      }
    }

    return { violationsDetected: details.length, details };
  }

  getOrderCountsByStatus(): Record<OrderStatus, number> {
    const counts: Record<OrderStatus, number> = {
      [OrderStatus.PLACED]: 0,
      [OrderStatus.PREPARING]: 0,
      [OrderStatus.READY]: 0,
      [OrderStatus.DISPATCHING]: 0,
      [OrderStatus.ASSIGNED]: 0,
      [OrderStatus.PICKED_UP]: 0,
      [OrderStatus.DELIVERED]: 0,
      [OrderStatus.CANCELLED]: 0,
    };
    for (const o of this.orders.values()) counts[o.status] += 1;
    return counts;
  }

  getRiderCountsByStatus(): { counts: Record<RiderStatus, number>; stale: number } {
    const counts: Record<RiderStatus, number> = {
      [RiderStatus.AVAILABLE]: 0,
      [RiderStatus.BUSY]: 0,
      [RiderStatus.OFFLINE]: 0,
    };
    let stale = 0;
    for (const r of this.riders.values()) {
      counts[r.status] += 1;
      if (r.isStale) stale += 1;
    }
    return { counts, stale };
  }

  getDispatchLatencyStats(): { avgLatencyMs: number; p95LatencyMs: number; maxLatencyMs: number; sampleCount: number } {
    const samples = this.dispatchLatenciesMs;
    if (samples.length === 0) {
      return { avgLatencyMs: 0, p95LatencyMs: 0, maxLatencyMs: 0, sampleCount: 0 };
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    return {
      avgLatencyMs: Math.round(sum / sorted.length),
      p95LatencyMs: Math.round(sorted[p95Idx]),
      maxLatencyMs: Math.round(sorted[sorted.length - 1]),
      sampleCount: sorted.length,
    };
  }

  getPingsPerSecond(): number {
    const now = Date.now();
    const cutoff = now - 10_000;
    while (this.pingTimestamps.length > 0 && this.pingTimestamps[0] < cutoff) {
      this.pingTimestamps.shift();
    }
    return Number((this.pingTimestamps.length / 10).toFixed(1));
  }

  generateRequestId(): string {
    return crypto.randomUUID().slice(0, 8);
  }

  geoStats() {
    return this.geoIndex.stats();
  }
}
