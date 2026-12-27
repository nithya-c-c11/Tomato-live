import { haversineKm, moveTowards } from './geo';
import { DispatchQueue } from './queue';
import { CITY_BOUNDS, DispatchStore } from './store';
import { OrderStatus, RiderStatus } from './types';

const SAMPLE_CUSTOMERS = [
  'Riya Deshmukh',
  'Vikash Tiwari',
  'Tanvi Patel',
  'Arnav Choudhary',
  'Pooja Bhatt',
  'Devansh Nair',
  'Shruti Hegde',
  'Pranav Rao',
  'Aditi Joshi',
  'Karan Malhotra',
  'Zoya Khan',
  'Harsh Vardhan',
];

const SAMPLE_ITEMS = [
  '2× Chicken Biryani & Raita',
  '1× Margherita Woodfire Pizza',
  '2× Crispy Tofu Ramen Bowls',
  '1× Butter Chicken & Garlic Naan',
  '3× Masala Dosa & Filter Coffee',
  '2× Grilled Paneer Wraps',
  '1× Spicy Korean Fried Chicken',
  '2× Mediterranean Mezzeh Platter',
];

/**
 * Optional backend city traffic driver that exercises the EXACT same store,
 * GPS ingestion pipeline, async queue, and realtime gateway.
 */
export class TrafficSimulator {
  private tickTimer: NodeJS.Timeout | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  public running = false;
  public ticksCompleted = 0;

  constructor(
    private readonly store: DispatchStore,
    private readonly queue: DispatchQueue
  ) {
    // Keep seeded riders' heartbeats fresh while server runs idle so they stay dispatch-eligible
    // until a user explicitly sets a rider offline or disables ping keepalive.
    this.keepAliveTimer = setInterval(() => {
      if (this.running) return;
      const now = Date.now();
      for (const rider of this.store.listRiders({ includeOffline: false })) {
        if (now - rider.lastPingAt > 12_000) {
          this.store.ingestRiderPing(rider.id, {
            lat: rider.location.lat,
            lng: rider.location.lng,
            speedKmh: rider.speedKmh,
            headingDeg: rider.headingDeg,
          });
        }
      }
    }, 5_000);
    this.keepAliveTimer.unref?.();
  }

  start(intervalMs = 2000): void {
    if (this.running) return;
    this.running = true;
    this.step();
    this.tickTimer = setInterval(() => this.step(), intervalMs);
    this.tickTimer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  shutdown(): void {
    this.stop();
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  step(): void {
    this.ticksCompleted += 1;
    const riders = this.store.listRiders({ includeOffline: false });

    // Move riders along active delivery legs & ingest GPS pings through the real pipeline
    for (const rider of riders) {
      const targetOrder = rider.activeOrderIds
        .map((id) => this.store.getOrder(id))
        .find((o) => o && (o.status === OrderStatus.ASSIGNED || o.status === OrderStatus.PICKED_UP));

      if (targetOrder) {
        const dest =
          targetOrder.status === OrderStatus.ASSIGNED
            ? targetOrder.pickupLocation
            : targetOrder.dropoffLocation;
        const stepKm = 0.22 + Math.random() * 0.14;
        const nextLoc = moveTowards(rider.location, dest, stepKm);
        const speedKmh = 20 + Math.random() * 14;
        this.store.ingestRiderPing(rider.id, {
          lat: nextLoc.lat,
          lng: nextLoc.lng,
          speedKmh: Number(speedKmh.toFixed(1)),
        });

        const distLeft = haversineKm(nextLoc, dest);
        if (distLeft < 0.09) {
          if (targetOrder.status === OrderStatus.ASSIGNED) {
            this.store.transitionOrder(targetOrder.id, OrderStatus.PICKED_UP);
          } else if (targetOrder.status === OrderStatus.PICKED_UP) {
            this.store.transitionOrder(targetOrder.id, OrderStatus.DELIVERED);
          }
        }
      } else {
        // Idle cruise drift inside city bounds
        const driftLat = (Math.random() - 0.5) * 0.0022;
        const driftLng = (Math.random() - 0.5) * 0.0024;
        const nextLat = Math.max(CITY_BOUNDS.minLat + 0.004, Math.min(CITY_BOUNDS.maxLat - 0.004, rider.location.lat + driftLat));
        const nextLng = Math.max(CITY_BOUNDS.minLng + 0.004, Math.min(CITY_BOUNDS.maxLng - 0.004, rider.location.lng + driftLng));
        this.store.ingestRiderPing(rider.id, {
          lat: nextLat,
          lng: nextLng,
          speedKmh: 16 + Math.random() * 10,
        });
      }
    }

    // Advance one PREPARING order every 3 ticks into READY + async queue
    if (this.ticksCompleted % 3 === 0) {
      const preparing = this.store.listOrders({ status: OrderStatus.PREPARING });
      if (preparing.length > 0) {
        const ord = preparing[preparing.length - 1];
        this.store.markOrderReady(ord.id);
        this.queue.enqueue(ord.id);
      }
    }

    // Spawn a fresh incoming order every 4 ticks if active orders aren't huge
    if (this.ticksCompleted % 4 === 0) {
      const activeCount =
        this.store.getOrderCountsByStatus().PLACED +
        this.store.getOrderCountsByStatus().PREPARING +
        this.store.getOrderCountsByStatus().READY +
        this.store.getOrderCountsByStatus().DISPATCHING +
        this.store.getOrderCountsByStatus().ASSIGNED +
        this.store.getOrderCountsByStatus().PICKED_UP;
      if (activeCount < 14) {
        const order = this.createRandomOrder(true);
        this.queue.enqueue(order.id);
      }
    }
  }

  createRandomOrder(autoReady = true) {
    const restaurants = this.store.getRestaurants();
    const rest = restaurants[Math.floor(Math.random() * restaurants.length)];
    const dLat = (Math.random() - 0.5) * 0.042;
    const dLng = (Math.random() - 0.5) * 0.048;
    const dropoffLocation = {
      lat: Number(Math.max(CITY_BOUNDS.minLat + 0.004, Math.min(CITY_BOUNDS.maxLat - 0.004, rest.location.lat + dLat)).toFixed(5)),
      lng: Number(Math.max(CITY_BOUNDS.minLng + 0.004, Math.min(CITY_BOUNDS.maxLng - 0.004, rest.location.lng + dLng)).toFixed(5)),
    };
    const { order } = this.store.createOrder({
      restaurantId: rest.id,
      customerName: SAMPLE_CUSTOMERS[Math.floor(Math.random() * SAMPLE_CUSTOMERS.length)],
      dropoffLocation,
      itemsSummary: SAMPLE_ITEMS[Math.floor(Math.random() * SAMPLE_ITEMS.length)],
      weightKg: Number((0.6 + Math.random() * 2.2).toFixed(1)),
      autoReady,
    });
    return order;
  }

  burstOrders(count: number): { orderIds: string[]; jobIds: string[] } {
    const clamped = Math.max(1, Math.min(60, Math.round(count)));
    const orderIds: string[] = [];
    const jobIds: string[] = [];
    for (let i = 0; i < clamped; i++) {
      const order = this.createRandomOrder(true);
      const { job } = this.queue.enqueue(order.id);
      orderIds.push(order.id);
      jobIds.push(job.id);
    }
    return { orderIds, jobIds };
  }

  ensureMinimumFreeRiders(): void {
    const riders = this.store.listRiders();
    for (const r of riders) {
      if (r.status === RiderStatus.OFFLINE) {
        this.store.setRiderStatus(r.id, RiderStatus.AVAILABLE);
      }
    }
  }
}
