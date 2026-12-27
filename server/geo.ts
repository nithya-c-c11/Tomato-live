import { LatLng, OrderEta, OrderStatus } from './types';

const EARTH_RADIUS_KM = 6371;
const ROAD_CIRCUITY_FACTOR = 1.3;
const DEFAULT_CITY_SPEED_KMH = 24;
const MIN_SPEED_KMH = 12;
const MAX_SPEED_KMH = 42;
const PICKUP_DWELL_SECONDS = 90; // average handover time at restaurant

// ~0.01 deg latitude is ~1.11 km; using 0.012 deg (~1.33 km) cells balances cell count and scan cost
export const DEFAULT_GRID_CELL_DEG = 0.012;

export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const dLng = toRad(to.lng - from.lng);
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);

  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function moveTowards(from: LatLng, to: LatLng, stepKm: number): LatLng {
  const dist = haversineKm(from, to);
  if (dist <= 0.001 || stepKm >= dist) {
    return { lat: to.lat, lng: to.lng };
  }
  const ratio = stepKm / dist;
  return {
    lat: Number((from.lat + (to.lat - from.lat) * ratio).toFixed(6)),
    lng: Number((from.lng + (to.lng - from.lng) * ratio).toFixed(6)),
  };
}

export function smoothSpeedKmh(prevSpeedKmh: number, measuredSpeedKmh?: number, alpha = 0.35): number {
  const base = Number.isFinite(prevSpeedKmh) && prevSpeedKmh > 0 ? prevSpeedKmh : DEFAULT_CITY_SPEED_KMH;
  if (measuredSpeedKmh === undefined || !Number.isFinite(measuredSpeedKmh) || measuredSpeedKmh <= 0) {
    return clampSpeed(base);
  }
  const clamped = clampSpeed(measuredSpeedKmh);
  return Number((base * (1 - alpha) + clamped * alpha).toFixed(1));
}

function clampSpeed(speed: number): number {
  return Math.max(MIN_SPEED_KMH, Math.min(MAX_SPEED_KMH, speed));
}

export function computeOrderEta(params: {
  orderStatus: OrderStatus;
  pickupLocation: LatLng;
  dropoffLocation: LatLng;
  riderLocation: LatLng | null;
  riderSpeedKmh: number;
  now?: number;
}): OrderEta {
  const now = params.now ?? Date.now();
  const speedKmh = clampSpeed(params.riderSpeedKmh || DEFAULT_CITY_SPEED_KMH);
  const directTripKm = haversineKm(params.pickupLocation, params.dropoffLocation) * ROAD_CIRCUITY_FACTOR;

  if (params.orderStatus === OrderStatus.DELIVERED) {
    return {
      etaSeconds: 0,
      etaMinutes: 0,
      distanceToPickupKm: 0,
      distanceToDropoffKm: 0,
      totalRemainingKm: 0,
      estimatedSpeedKmh: speedKmh,
      pickupDwellSeconds: 0,
      computedAt: now,
      phase: 'DELIVERED',
    };
  }

  if (!params.riderLocation) {
    const travelSec = Math.round((directTripKm / speedKmh) * 3600) + PICKUP_DWELL_SECONDS + 120;
    return {
      etaSeconds: travelSec,
      etaMinutes: Math.max(1, Math.ceil(travelSec / 60)),
      distanceToPickupKm: 0,
      distanceToDropoffKm: Number(directTripKm.toFixed(2)),
      totalRemainingKm: Number(directTripKm.toFixed(2)),
      estimatedSpeedKmh: speedKmh,
      pickupDwellSeconds: PICKUP_DWELL_SECONDS,
      computedAt: now,
      phase: 'WAITING_FOR_RIDER',
    };
  }

  if (params.orderStatus === OrderStatus.PICKED_UP) {
    const remainingKm = haversineKm(params.riderLocation, params.dropoffLocation) * ROAD_CIRCUITY_FACTOR;
    const travelSec = Math.round((remainingKm / speedKmh) * 3600);
    return {
      etaSeconds: Math.max(15, travelSec),
      etaMinutes: Math.max(1, Math.ceil(travelSec / 60)),
      distanceToPickupKm: 0,
      distanceToDropoffKm: Number(remainingKm.toFixed(2)),
      totalRemainingKm: Number(remainingKm.toFixed(2)),
      estimatedSpeedKmh: speedKmh,
      pickupDwellSeconds: 0,
      computedAt: now,
      phase: 'TO_CUSTOMER',
    };
  }

  // ASSIGNED or pre-pickup with a rider assigned: rider -> restaurant -> dwell -> customer
  const toPickupKm = haversineKm(params.riderLocation, params.pickupLocation) * ROAD_CIRCUITY_FACTOR;
  const totalKm = toPickupKm + directTripKm;
  const dwell = toPickupKm < 0.08 ? 45 : PICKUP_DWELL_SECONDS;
  const travelSec = Math.round((totalKm / speedKmh) * 3600) + dwell;
  return {
    etaSeconds: Math.max(30, travelSec),
    etaMinutes: Math.max(1, Math.ceil(travelSec / 60)),
    distanceToPickupKm: Number(toPickupKm.toFixed(2)),
    distanceToDropoffKm: Number(directTripKm.toFixed(2)),
    totalRemainingKm: Number(totalKm.toFixed(2)),
    estimatedSpeedKmh: speedKmh,
    pickupDwellSeconds: dwell,
    computedAt: now,
    phase: 'TO_RESTAURANT',
  };
}

/**
 * Spatial Grid Index for O(1) rider location updates and expanding-ring k-nearest search.
 */
export class SpatialGridIndex {
  private readonly cellSizeDeg: number;
  private readonly cells = new Map<string, Set<string>>();
  private readonly riderCell = new Map<string, string>();

  constructor(cellSizeDeg = DEFAULT_GRID_CELL_DEG) {
    this.cellSizeDeg = cellSizeDeg;
  }

  private coordsToCell(lat: number, lng: number): [number, number] {
    return [Math.floor(lat / this.cellSizeDeg), Math.floor(lng / this.cellSizeDeg)];
  }

  private key(row: number, col: number): string {
    return `${row}:${col}`;
  }

  upsert(id: string, loc: LatLng): void {
    const [row, col] = this.coordsToCell(loc.lat, loc.lng);
    const nextKey = this.key(row, col);
    const prevKey = this.riderCell.get(id);
    if (prevKey === nextKey) return;

    if (prevKey) {
      const prevSet = this.cells.get(prevKey);
      if (prevSet) {
        prevSet.delete(id);
        if (prevSet.size === 0) this.cells.delete(prevKey);
      }
    }

    let bucket = this.cells.get(nextKey);
    if (!bucket) {
      bucket = new Set();
      this.cells.set(nextKey, bucket);
    }
    bucket.add(id);
    this.riderCell.set(id, nextKey);
  }

  remove(id: string): void {
    const prevKey = this.riderCell.get(id);
    if (!prevKey) return;
    const prevSet = this.cells.get(prevKey);
    if (prevSet) {
      prevSet.delete(id);
      if (prevSet.size === 0) this.cells.delete(prevKey);
    }
    this.riderCell.delete(id);
  }

  clear(): void {
    this.cells.clear();
    this.riderCell.clear();
  }

  queryRadiusCandidateIds(center: LatLng, radiusKm: number): string[] {
    const [cRow, cCol] = this.coordsToCell(center.lat, center.lng);
    const kmPerLatDeg = 111.32;
    const kmPerLngDeg = Math.max(15, 111.32 * Math.cos((center.lat * Math.PI) / 180));
    const latRings = Math.ceil(radiusKm / (this.cellSizeDeg * kmPerLatDeg));
    const lngRings = Math.ceil(radiusKm / (this.cellSizeDeg * kmPerLngDeg));

    const results: string[] = [];
    for (let dr = -latRings; dr <= latRings; dr++) {
      for (let dc = -lngRings; dc <= lngRings; dc++) {
        const bucket = this.cells.get(this.key(cRow + dr, cCol + dc));
        if (!bucket) continue;
        for (const id of bucket) {
          results.push(id);
        }
      }
    }
    return results;
  }

  stats(): { activeCells: number; indexedCount: number } {
    return { activeCells: this.cells.size, indexedCount: this.riderCell.size };
  }
}
