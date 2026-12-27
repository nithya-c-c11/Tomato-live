import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOrderEta, haversineKm, SpatialGridIndex } from './geo';
import { DispatchQueue } from './queue';
import { canTransitionOrder } from './stateMachine';
import { DispatchStore, DomainError } from './store';
import { DispatchWorker } from './worker';
import { DispatchJobStatus, OrderStatus, RiderStatus } from './types';

test('haversineKm and spatial grid find nearest candidate accurately', () => {
  const origin = { lat: 12.9716, lng: 77.5946 };
  const near = { lat: 12.974, lng: 77.598 };
  const far = { lat: 12.91, lng: 77.68 };

  assert.ok(haversineKm(origin, near) < 1);
  assert.ok(haversineKm(origin, far) > 10);

  const grid = new SpatialGridIndex();
  grid.upsert('r-near', near);
  grid.upsert('r-far', far);

  const found = grid.queryRadiusCandidateIds(origin, 2);
  assert.deepEqual(found, ['r-near']);

  // Move rider out of cell and ensure old cell is cleaned
  grid.upsert('r-near', far);
  const foundAfterMove = grid.queryRadiusCandidateIds(origin, 2);
  assert.deepEqual(foundAfterMove, []);
});

test('computeOrderEta switches cleanly between TO_RESTAURANT, TO_CUSTOMER, and DELIVERED', () => {
  const pickup = { lat: 12.9784, lng: 77.6408 };
  const dropoff = { lat: 12.96, lng: 77.62 };
  const riderLoc = { lat: 12.982, lng: 77.646 };

  const assignedEta = computeOrderEta({
    orderStatus: OrderStatus.ASSIGNED,
    pickupLocation: pickup,
    dropoffLocation: dropoff,
    riderLocation: riderLoc,
    riderSpeedKmh: 24,
  });
  assert.equal(assignedEta.phase, 'TO_RESTAURANT');
  assert.ok(assignedEta.distanceToPickupKm > 0);
  assert.ok(assignedEta.etaSeconds > 0);

  const pickedUpEta = computeOrderEta({
    orderStatus: OrderStatus.PICKED_UP,
    pickupLocation: pickup,
    dropoffLocation: dropoff,
    riderLocation: pickup,
    riderSpeedKmh: 24,
  });
  assert.equal(pickedUpEta.phase, 'TO_CUSTOMER');
  assert.equal(pickedUpEta.distanceToPickupKm, 0);
  assert.ok(pickedUpEta.etaSeconds < assignedEta.etaSeconds);

  const deliveredEta = computeOrderEta({
    orderStatus: OrderStatus.DELIVERED,
    pickupLocation: pickup,
    dropoffLocation: dropoff,
    riderLocation: dropoff,
    riderSpeedKmh: 0,
  });
  assert.equal(deliveredEta.phase, 'DELIVERED');
  assert.equal(deliveredEta.etaSeconds, 0);
});

test('order state machine blocks invalid lifecycle transitions', () => {
  assert.equal(canTransitionOrder(OrderStatus.PLACED, OrderStatus.READY), true);
  assert.equal(canTransitionOrder(OrderStatus.PLACED, OrderStatus.DELIVERED), false);
  assert.equal(canTransitionOrder(OrderStatus.DELIVERED, OrderStatus.CANCELLED), false);
  assert.equal(canTransitionOrder(OrderStatus.ASSIGNED, OrderStatus.PICKED_UP), true);
  assert.equal(canTransitionOrder(OrderStatus.PICKED_UP, OrderStatus.READY), false);
});

test('INVARIANT: no order can ever be assigned to two riders under concurrent race', async () => {
  const store = new DispatchStore(true);
  const { order } = store.createOrder({
    restaurantId: 'rest-01',
    customerName: 'Race Customer',
    dropoffLocation: { lat: 12.965, lng: 77.648 },
    itemsSummary: 'Test Meal',
    weightKg: 1.5,
    autoReady: true,
  });

  const riders = store.listRiders();
  const results = await Promise.all(
    riders.map(async (r) => {
      try {
        store.assignOrderToRiderAtomic(order.id, r.id, 1, 'race');
        return 'assigned';
      } catch (err) {
        assert.ok(err instanceof DomainError);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'ORDER_ALREADY_ASSIGNED');
        return 'conflict';
      }
    })
  );

  const assignedCount = results.filter((x) => x === 'assigned').length;
  assert.equal(assignedCount, 1);
  assert.equal(store.doubleAssignmentAttemptsBlocked, riders.length - 1);
  assert.equal(store.checkInvariants().violationsDetected, 0);
});

test('INVARIANT: rider count and weight capacities are strictly enforced', () => {
  const store = new DispatchStore(true);
  const rider = store.createRider({
    name: 'Cap Rider',
    capacity: 2,
    maxLoadWeightKg: 4,
    location: { lat: 12.9784, lng: 77.6408 },
  });

  const o1 = store.createOrder({
    restaurantId: 'rest-01',
    customerName: 'C1',
    dropoffLocation: { lat: 12.97, lng: 77.65 },
    itemsSummary: 'Item 1',
    weightKg: 2,
    autoReady: true,
  }).order;
  const o2 = store.createOrder({
    restaurantId: 'rest-01',
    customerName: 'C2',
    dropoffLocation: { lat: 12.97, lng: 77.65 },
    itemsSummary: 'Item 2',
    weightKg: 2,
    autoReady: true,
  }).order;
  const o3 = store.createOrder({
    restaurantId: 'rest-01',
    customerName: 'C3',
    dropoffLocation: { lat: 12.97, lng: 77.65 },
    itemsSummary: 'Item 3',
    weightKg: 0.5,
    autoReady: true,
  }).order;

  store.assignOrderToRiderAtomic(o1.id, rider.id);
  store.assignOrderToRiderAtomic(o2.id, rider.id);
  assert.equal(rider.status, RiderStatus.BUSY);

  assert.throws(
    () => store.assignOrderToRiderAtomic(o3.id, rider.id),
    (err: unknown) => err instanceof DomainError && err.code === 'CAPACITY_EXCEEDED'
  );

  // Weight limit test on a fresh rider
  const lightRider = store.createRider({
    name: 'Light Rider',
    capacity: 3,
    maxLoadWeightKg: 3,
    location: { lat: 12.9784, lng: 77.6408 },
  });
  const heavy = store.createOrder({
    restaurantId: 'rest-01',
    customerName: 'Heavy',
    dropoffLocation: { lat: 12.97, lng: 77.65 },
    itemsSummary: 'Catering Box',
    weightKg: 4.5,
    autoReady: true,
  }).order;
  assert.throws(
    () => store.assignOrderToRiderAtomic(heavy.id, lightRider.id),
    (err: unknown) => err instanceof DomainError && err.code === 'WEIGHT_LIMIT_EXCEEDED'
  );

  assert.equal(store.checkInvariants().violationsDetected, 0);
});

test('async dispatch queue deduplicates jobs, assigns nearest free rider off-thread, and routes exhausted retries to DLQ', async () => {
  const store = new DispatchStore(false);
  // Seed a minimal store by running seedCity then trimming to 1 rider near rest-01
  store.seedCity();
  for (const r of store.listRiders()) {
    if (r.activeOrderIds.length === 0) {
      store.setRiderStatus(r.id, RiderStatus.OFFLINE);
    }
  }

  const nearRider = store.createRider({
    id: 'RD-NEAR',
    name: 'Nearest Free',
    capacity: 1,
    maxLoadWeightKg: 10,
    location: { lat: 12.9785, lng: 77.6409 },
  });
  store.createRider({
    id: 'RD-FAR',
    name: 'Far Free',
    capacity: 1,
    maxLoadWeightKg: 10,
    location: { lat: 12.92, lng: 77.60 },
  });

  const queue = new DispatchQueue({ maxAttempts: 2, baseBackoffMs: 20, maxBackoffMs: 40 });
  const worker = new DispatchWorker(store, queue, { pollIntervalMs: 30 });
  worker.start();

  try {
    const { order } = store.createOrder({
      restaurantId: 'rest-01',
      customerName: 'Async Customer',
      dropoffLocation: { lat: 12.97, lng: 77.65 },
      itemsSummary: 'Noodles',
      weightKg: 1,
      autoReady: true,
    });

    const first = queue.enqueue(order.id);
    const dup = queue.enqueue(order.id);
    assert.equal(first.deduplicated, false);
    assert.equal(dup.deduplicated, true);

    // Order is NOT assigned synchronously before worker runs
    assert.equal(store.getOrder(order.id)?.assignedRiderId, null);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(store.getOrder(order.id)?.assignedRiderId, nearRider.id);

    // Now cancel seeded orders on partially-loaded riders and set ALL riders offline so zero riders are free
    for (const o of store.listOrders()) {
      if (o.id !== order.id && o.status !== OrderStatus.DELIVERED && o.status !== OrderStatus.CANCELLED && o.status !== OrderStatus.PICKED_UP) {
        store.transitionOrder(o.id, OrderStatus.CANCELLED);
      } else if (o.id !== order.id && o.status === OrderStatus.PICKED_UP) {
        store.transitionOrder(o.id, OrderStatus.DELIVERED);
      }
    }
    for (const r of store.listRiders()) {
      if (r.activeOrderIds.length === 0 && r.status !== RiderStatus.OFFLINE) {
        store.setRiderStatus(r.id, RiderStatus.OFFLINE);
      }
    }

    const { order: unserviceable } = store.createOrder({
      restaurantId: 'rest-01',
      customerName: 'Retry Customer',
      dropoffLocation: { lat: 12.97, lng: 77.65 },
      itemsSummary: 'Soup',
      weightKg: 1,
      autoReady: true,
    });
    queue.enqueue(unserviceable.id);

    await new Promise((r) => setTimeout(r, 220));
    const snap = queue.snapshot();
    assert.equal(snap.deadLetter.length, 1);
    assert.equal(snap.deadLetter[0].orderId, unserviceable.id);
    assert.equal(snap.deadLetter[0].status, DispatchJobStatus.DEAD_LETTER);
  } finally {
    worker.stop();
  }
});

test('GPS ingestion rejects out-of-order seq pings and updates ETA on valid pings', () => {
  const store = new DispatchStore(true);
  const rider = store.getRider('RD-101')!;
  const initialSeq = rider.lastSeq;

  const accepted = store.ingestRiderPing(rider.id, {
    lat: 12.975,
    lng: 77.646,
    speedKmh: 28,
    seq: initialSeq + 5,
  });
  assert.equal(accepted.accepted, true);
  assert.ok(accepted.updatedOrders.length >= 1);

  const rejected = store.ingestRiderPing(rider.id, {
    lat: 12.90,
    lng: 77.50,
    seq: initialSeq + 2, // older seq!
  });
  assert.equal(rejected.accepted, false);
  assert.equal(store.getRider(rider.id)?.location.lat, 12.975);
});
