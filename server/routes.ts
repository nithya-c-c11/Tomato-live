import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { DispatchQueue } from './queue';
import { RealtimeGateway } from './realtime';
import { TrafficSimulator } from './simulator';
import { CITY_BOUNDS, DispatchStore, DomainError } from './store';
import { OrderStatus, RiderStatus, type SnapshotPayload, type SystemMetrics } from './types';

const latLngSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
});

const createOrderSchema = z.object({
  restaurantId: z.string().trim().min(1).max(64),
  customerName: z.string().trim().min(1).max(80),
  dropoffLocation: latLngSchema,
  itemsSummary: z.string().trim().min(1).max(200),
  weightKg: z.number().finite().positive().max(25).optional(),
  autoReady: z.boolean().optional(),
});

const transitionSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  expectedVersion: z.number().int().positive().optional(),
});

const assignSchema = z.object({
  riderId: z.string().trim().min(1).max(64),
  reason: z.string().trim().max(120).optional(),
});

const createRiderSchema = z.object({
  id: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(1).max(80),
  vehicle: z.enum(['BIKE', 'SCOOTER', 'EBIKE']).optional(),
  capacity: z.number().int().min(1).max(10).optional(),
  maxLoadWeightKg: z.number().finite().min(1).max(50).optional(),
  location: latLngSchema,
});

const riderStatusSchema = z.object({
  status: z.enum([RiderStatus.AVAILABLE, RiderStatus.OFFLINE]),
});

const pingSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  speedKmh: z.number().finite().min(0).max(140).optional(),
  headingDeg: z.number().finite().min(0).max(360).optional(),
  seq: z.number().int().nonnegative().optional(),
  recordedAt: z.number().finite().positive().optional(),
});

const batchPingSchema = z.object({
  pings: z
    .array(
      pingSchema.extend({
        riderId: z.string().trim().min(1).max(64),
      })
    )
    .min(1)
    .max(500),
});

const burstSchema = z.object({
  count: z.number().int().min(1).max(60).optional(),
});

export function buildMetrics(
  store: DispatchStore,
  queue: DispatchQueue,
  realtime: RealtimeGateway,
  simulator: TrafficSimulator
): SystemMetrics {
  const riderCounts = store.getRiderCountsByStatus();
  const inv = store.checkInvariants();
  return {
    uptimeSeconds: Math.floor((Date.now() - store.startedAt) / 1000),
    ordersTotal: store.listOrders().length,
    ordersByStatus: store.getOrderCountsByStatus(),
    ridersTotal: store.listRiders().length,
    ridersByStatus: riderCounts.counts,
    staleRiders: riderCounts.stale,
    queue: queue.metrics(),
    dispatch: store.getDispatchLatencyStats(),
    ingestion: {
      totalPings: store.totalPings,
      rejectedOutOfOrderPings: store.rejectedOutOfOrderPings,
      pingsPerSecond: store.getPingsPerSecond(),
    },
    invariants: {
      doubleAssignmentAttemptsBlocked: store.doubleAssignmentAttemptsBlocked,
      capacityOverflowAttemptsBlocked: store.capacityOverflowAttemptsBlocked,
      violationsDetected: inv.violationsDetected,
    },
    realtime: realtime.counts(),
    simulation: {
      running: simulator.running,
      ticksCompleted: simulator.ticksCompleted,
    },
  };
}

export function buildSnapshot(
  store: DispatchStore,
  queue: DispatchQueue,
  realtime: RealtimeGateway,
  simulator: TrafficSimulator
): SnapshotPayload {
  return {
    orders: store.listOrders({ limit: 80 }),
    riders: store.listRiders(),
    restaurants: store.getRestaurants(),
    queue: queue.snapshot(),
    metrics: buildMetrics(store, queue, realtime, simulator),
    recentEvents: store.getRecentEvents(40),
  };
}

export function createApiRouter(deps: {
  store: DispatchStore;
  queue: DispatchQueue;
  realtime: RealtimeGateway;
  simulator: TrafficSimulator;
}): Router {
  const { store, queue, realtime, simulator } = deps;
  const router = Router();

  const validate = <T>(schema: z.ZodSchema<T>, data: unknown): T => {
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      throw new DomainError(400, 'VALIDATION_ERROR', 'Invalid request payload', {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    }
    return parsed.data;
  };

  // Health & Telemetry
  router.get('/health', (_req, res) => {
    const inv = store.checkInvariants();
    res.json({
      status: inv.violationsDetected === 0 ? 'ok' : 'degraded',
      uptimeSeconds: Math.floor((Date.now() - store.startedAt) / 1000),
      queue: queue.metrics(),
      geoIndex: store.geoStats(),
      invariants: inv,
      realtime: realtime.counts(),
    });
  });

  router.get('/metrics', (_req, res) => {
    res.json(buildMetrics(store, queue, realtime, simulator));
  });

  router.get('/snapshot', (_req, res) => {
    res.json(buildSnapshot(store, queue, realtime, simulator));
  });

  router.get('/city', (_req, res) => {
    res.json({ bounds: CITY_BOUNDS, restaurants: store.getRestaurants() });
  });

  router.get('/restaurants', (_req, res) => {
    res.json({ restaurants: store.getRestaurants() });
  });

  router.get('/events', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
    res.json({ events: store.getRecentEvents(limit) });
  });

  router.get('/docs', (_req, res) => {
    res.json({
      service: 'Tomato Live — Order Dispatch & Live Tracking Backend',
      version: '1.0.0',
      architecture: [
        'Order API (REST, Idempotency-Key support, optimistic versioning)',
        'Async Dispatch Queue (FIFO + deduplication + exponential backoff + DLQ)',
        'Background Dispatch Worker (never runs inside HTTP request handler)',
        'Spatial Grid Index (O(1) cell upsert + expanding-ring nearest-rider search)',
        '5s GPS Ingestion Pipeline (monotonic seq / stale timestamp rejection + live ETA)',
        'Realtime Gateway (SSE /api/stream, /api/orders/:id/stream + WebSocket /ws)',
      ],
      endpoints: [
        { method: 'POST', path: '/api/orders', description: 'Create order (optional autoReady + Idempotency-Key header)' },
        { method: 'GET', path: '/api/orders', description: 'List orders with ?status=&riderId=&restaurantId=&limit=' },
        { method: 'GET', path: '/api/orders/:id', description: 'Get order detail, live ETA, and assigned rider' },
        { method: 'POST', path: '/api/orders/:id/ready', description: 'Mark food READY and asynchronously enqueue dispatch job (202 Accepted)' },
        { method: 'POST', path: '/api/orders/:id/transition', description: 'Advance state machine (PREPARING, PICKED_UP, DELIVERED, CANCELLED)' },
        { method: 'POST', path: '/api/orders/:id/assign', description: 'Atomic guarded rider assignment (409 on double-assign or capacity exceeded)' },
        { method: 'POST', path: '/api/orders/:id/reassign', description: 'Release current rider and requeue order into dispatch queue' },
        { method: 'GET', path: '/api/orders/:id/stream', description: 'SSE live customer tracking stream' },
        { method: 'POST', path: '/api/riders', description: 'Register rider with capacity and weight limits' },
        { method: 'GET', path: '/api/riders', description: 'List fleet with optional ?status=&lat=&lng=' },
        { method: 'GET', path: '/api/riders/nearest', description: 'Query spatial grid index for nearest free riders' },
        { method: 'POST', path: '/api/riders/:id/location', description: 'Ingest single 5-second GPS location ping' },
        { method: 'POST', path: '/api/riders/locations/batch', description: 'Ingest batch of GPS pings (up to 500 per request)' },
        { method: 'PATCH', path: '/api/riders/:id/status', description: 'Set rider AVAILABLE or OFFLINE' },
        { method: 'GET', path: '/api/queue', description: 'Inspect pending, in-flight, retrying, dead-letter, and completed jobs' },
        { method: 'POST', path: '/api/queue/dlq/:jobId/retry', description: 'Re-enqueue a dead-letter dispatch job' },
        { method: 'GET', path: '/api/stream', description: 'SSE operations live event stream' },
        { method: 'WS', path: '/ws', description: 'WebSocket gateway (subscribe to ops or order:<id>)' },
        { method: 'POST', path: '/api/simulation/start', description: 'Start city traffic driver (GPS pings + order flow)' },
        { method: 'POST', path: '/api/simulation/stop', description: 'Stop city traffic driver' },
        { method: 'POST', path: '/api/simulation/burst', description: 'Enqueue burst of READY orders into the async queue' },
        { method: 'POST', path: '/api/simulation/concurrency-test', description: 'Run live race-condition verification (no double assign + capacity cap)' },
        { method: 'POST', path: '/api/simulation/reset', description: 'Reset city dataset and clear queue' },
      ],
    });
  });

  // Realtime SSE Streams
  router.get('/stream', (_req, res) => {
    realtime.registerSseOps(res);
  });

  router.get('/orders/:id/stream', (req, res) => {
    const ok = realtime.registerSseOrder(req.params.id, res);
    if (!ok) {
      res.status(404).json({
        error: { code: 'ORDER_NOT_FOUND', message: `Order '${req.params.id}' not found` },
      });
    }
  });

  // Orders API
  router.post('/orders', (req, res) => {
    const body = validate(createOrderSchema, req.body);
    const idempotencyKey = typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim()
      : undefined;

    const { order, idempotentReplay } = store.createOrder({
      ...body,
      idempotencyKey,
    });

    let job = null;
    let deduplicated = false;
    if (body.autoReady) {
      const enq = queue.enqueue(order.id);
      job = enq.job;
      deduplicated = enq.deduplicated;
    }

    res.status(idempotentReplay ? 200 : body.autoReady ? 202 : 201).json({
      order,
      job,
      deduplicated,
      idempotentReplay,
    });
  });

  router.get('/orders', (req, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : undefined;
    const status = statusParam && statusParam in OrderStatus ? (statusParam as OrderStatus) : undefined;
    const riderId = typeof req.query.riderId === 'string' ? req.query.riderId : undefined;
    const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId : undefined;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));

    res.json({
      orders: store.listOrders({ status, riderId, restaurantId, limit }),
    });
  });

  router.get('/orders/:id', (req, res) => {
    const order = store.getOrder(req.params.id);
    if (!order) {
      throw new DomainError(404, 'ORDER_NOT_FOUND', `Order '${req.params.id}' not found`);
    }
    const rider = order.assignedRiderId ? store.getRider(order.assignedRiderId) ?? null : null;
    res.json({ order, rider });
  });

  // Key architectural guarantee: marks READY and enqueues async job; NEVER dispatches synchronously in HTTP handler
  router.post('/orders/:id/ready', (req, res) => {
    const order = store.markOrderReady(req.params.id);
    const { job, deduplicated } = queue.enqueue(order.id);
    res.status(202).json({
      message: deduplicated
        ? 'Order already queued for asynchronous dispatch'
        : 'Order marked READY and enqueued for asynchronous dispatch',
      order,
      job,
      deduplicated,
    });
  });

  router.post('/orders/:id/transition', (req, res) => {
    const body = validate(transitionSchema, req.body);
    const order = store.transitionOrder(req.params.id, body.status, body.expectedVersion);

    let job = null;
    if (body.status === OrderStatus.READY) {
      job = queue.enqueue(order.id).job;
    } else if (body.status === OrderStatus.CANCELLED || body.status === OrderStatus.DELIVERED) {
      queue.cancelByOrderId(order.id, `Order transitioned to ${body.status}`);
    }

    res.json({ order, job });
  });

  router.post('/orders/:id/assign', (req, res) => {
    const body = validate(assignSchema, req.body);
    const result = store.assignOrderToRiderAtomic(req.params.id, body.riderId, 1, body.reason ?? 'direct-api-assign');
    queue.cancelByOrderId(req.params.id, 'Assigned directly via API');
    res.json(result);
  });

  router.post('/orders/:id/reassign', (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 100) : 'manual-reassign';
    const { order, previousRiderId } = store.releaseForReassignment(req.params.id, reason);
    const { job } = queue.enqueue(order.id, {
      excludedRiderIds: previousRiderId ? [previousRiderId] : [],
    });
    res.status(202).json({ order, previousRiderId, job });
  });

  // Riders API
  router.post('/riders', (req, res) => {
    const body = validate(createRiderSchema, req.body);
    const rider = store.createRider(body);
    res.status(201).json({ rider });
  });

  router.get('/riders/nearest', (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new DomainError(400, 'INVALID_COORDS', 'Query params lat and lng must be valid coordinates');
    }
    const radiusKm = Math.min(25, Math.max(0.5, Number(req.query.radiusKm) || 12));
    const limit = Math.min(25, Math.max(1, Number(req.query.limit) || 5));
    const weightKg = Math.max(0, Number(req.query.weightKg) || 1);

    const candidates = store.findNearestEligibleRiders({ lat, lng }, weightKg, {
      limit,
      maxRadiusKm: radiusKm,
    });
    res.json({
      query: { lat, lng, radiusKm, weightKg, limit },
      candidates,
    });
  });

  router.get('/riders', (req, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : undefined;
    const status = statusParam && statusParam in RiderStatus ? (statusParam as RiderStatus) : undefined;
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lng = req.query.lng !== undefined ? Number(req.query.lng) : undefined;
    const near = lat !== undefined && lng !== undefined && Number.isFinite(lat) && Number.isFinite(lng)
      ? { lat, lng }
      : undefined;

    res.json({
      riders: store.listRiders({ status, near }),
    });
  });

  router.get('/riders/:id', (req, res) => {
    const rider = store.getRider(req.params.id);
    if (!rider) {
      throw new DomainError(404, 'RIDER_NOT_FOUND', `Rider '${req.params.id}' not found`);
    }
    const activeOrders = rider.activeOrderIds.map((id) => store.getOrder(id)).filter(Boolean);
    res.json({ rider, activeOrders });
  });

  router.patch('/riders/:id/status', (req, res) => {
    const body = validate(riderStatusSchema, req.body);
    const rider = store.setRiderStatus(req.params.id, body.status);
    res.json({ rider });
  });

  router.post('/riders/:id/location', (req, res) => {
    const body = validate(pingSchema, req.body);
    const result = store.ingestRiderPing(req.params.id, body);
    res.status(result.accepted ? 200 : 202).json(result);
  });

  router.post('/riders/locations/batch', (req, res) => {
    const body = validate(batchPingSchema, req.body);
    let accepted = 0;
    let rejected = 0;
    const errors: Array<{ riderId: string; reason: string }> = [];

    for (const item of body.pings) {
      try {
        const result = store.ingestRiderPing(item.riderId, item);
        if (result.accepted) accepted += 1;
        else {
          rejected += 1;
          errors.push({ riderId: item.riderId, reason: result.reason ?? 'Rejected' });
        }
      } catch (err) {
        rejected += 1;
        errors.push({ riderId: item.riderId, reason: err instanceof Error ? err.message : 'Error' });
      }
    }

    res.json({ total: body.pings.length, accepted, rejected, errors: errors.slice(0, 20) });
  });

  // Queue & DLQ Inspection API
  router.get('/queue', (_req, res) => {
    res.json({
      metrics: queue.metrics(),
      latency: store.getDispatchLatencyStats(),
      ...queue.snapshot(),
    });
  });

  router.post('/queue/dlq/:jobId/retry', (req, res) => {
    const job = queue.retryDeadLetter(req.params.jobId);
    if (!job) {
      throw new DomainError(404, 'JOB_NOT_FOUND', `Dead-letter job '${req.params.jobId}' not found`);
    }
    res.status(202).json({ job });
  });

  // Simulation & Live Verification Suite
  router.post('/simulation/start', (_req, res) => {
    simulator.ensureMinimumFreeRiders();
    simulator.start(2000);
    res.json({ running: true, ticksCompleted: simulator.ticksCompleted });
  });

  router.post('/simulation/stop', (_req, res) => {
    simulator.stop();
    res.json({ running: false, ticksCompleted: simulator.ticksCompleted });
  });

  router.post('/simulation/burst', (req, res) => {
    const body = validate(burstSchema, req.body ?? {});
    const count = body.count ?? 12;
    const started = Date.now();
    const { orderIds, jobIds } = simulator.burstOrders(count);
    res.status(202).json({
      message: `Enqueued ${orderIds.length} orders into async dispatch queue`,
      enqueueDurationMs: Date.now() - started,
      count: orderIds.length,
      orderIds,
      jobIds,
    });
  });

  router.post('/simulation/concurrency-test', async (_req, res) => {
    const tempStore = new DispatchStore(true);
    const { order } = tempStore.createOrder({
      restaurantId: 'rest-01',
      customerName: 'Race Test Customer',
      dropoffLocation: { lat: 12.96, lng: 77.64 },
      itemsSummary: 'Concurrency Probe',
      weightKg: 2,
      autoReady: true,
    });

    const racers = tempStore.listRiders().slice(0, 12);
    const raceResults = await Promise.all(
      racers.map(async (r) => {
        try {
          tempStore.assignOrderToRiderAtomic(order.id, r.id, 1, 'race-probe');
          return { riderId: r.id, status: 200, outcome: 'ASSIGNED' as const };
        } catch (err) {
          return {
            riderId: r.id,
            status: err instanceof DomainError ? err.status : 500,
            outcome: 'CONFLICT' as const,
            code: err instanceof DomainError ? err.code : 'ERROR',
          };
        }
      })
    );

    const winners = raceResults.filter((x) => x.outcome === 'ASSIGNED');
    const conflicts = raceResults.filter((x) => x.outcome === 'CONFLICT');

    // Capacity overflow test: rider with capacity 2
    const capRider = tempStore.createRider({
      name: 'Capacity Probe Rider',
      capacity: 2,
      maxLoadWeightKg: 5,
      location: { lat: 12.978, lng: 77.64 },
    });
    const capOutcomes: Array<{ orderNum: number; ok: boolean; code?: string }> = [];
    for (let i = 1; i <= 3; i++) {
      const { order: capOrd } = tempStore.createOrder({
        restaurantId: 'rest-01',
        customerName: `Cap Test ${i}`,
        dropoffLocation: { lat: 12.97, lng: 77.65 },
        itemsSummary: 'Load Item',
        weightKg: 2,
        autoReady: true,
      });
      try {
        tempStore.assignOrderToRiderAtomic(capOrd.id, capRider.id, 1, 'cap-probe');
        capOutcomes.push({ orderNum: i, ok: true });
      } catch (err) {
        capOutcomes.push({
          orderNum: i,
          ok: false,
          code: err instanceof DomainError ? err.code : 'ERROR',
        });
      }
    }

    const invariants = tempStore.checkInvariants();

    res.json({
      passed:
        winners.length === 1 &&
        conflicts.length === racers.length - 1 &&
        capOutcomes[0].ok &&
        capOutcomes[1].ok &&
        !capOutcomes[2].ok &&
        capOutcomes[2].code === 'CAPACITY_EXCEEDED' &&
        invariants.violationsDetected === 0,
      doubleAssignmentRace: {
        concurrentAttempts: racers.length,
        assignedCount: winners.length,
        conflictCount: conflicts.length,
        winningRiderId: winners[0]?.riderId ?? null,
      },
      capacityGuard: {
        riderCapacity: 2,
        attempts: capOutcomes,
      },
      invariants,
      ranAt: Date.now(),
    });
  });

  router.post('/simulation/reset', (_req, res) => {
    simulator.stop();
    queue.clear();
    store.seedCity();
    realtime.broadcastSnapshot('reset');
    res.json(buildSnapshot(store, queue, realtime, simulator));
  });

  // Error handler scoped to /api
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      res.status(err.status).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
      return;
    }
    const status = (err as { status?: number })?.status;
    if (status === 400) {
      res.status(400).json({
        error: { code: 'INVALID_JSON', message: 'Malformed JSON request body' },
      });
      return;
    }
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Unexpected server error',
      },
    });
  });

  return router;
}
