import { Order, OrderStatus, Rider, RiderStatus } from './types';

const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PLACED]: [OrderStatus.PREPARING, OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.PREPARING]: [OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.READY]: [OrderStatus.DISPATCHING, OrderStatus.ASSIGNED, OrderStatus.CANCELLED],
  [OrderStatus.DISPATCHING]: [OrderStatus.ASSIGNED, OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.ASSIGNED]: [OrderStatus.PICKED_UP, OrderStatus.DISPATCHING, OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.PICKED_UP]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};

export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function getAllowedTransitions(from: OrderStatus): OrderStatus[] {
  return [...(ALLOWED_TRANSITIONS[from] ?? [])];
}

export function isAssignableOrderStatus(status: OrderStatus): boolean {
  return status === OrderStatus.READY || status === OrderStatus.DISPATCHING;
}

export type AssignmentGuardResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'ORDER_ALREADY_ASSIGNED'
        | 'INVALID_ORDER_STATE'
        | 'RIDER_OFFLINE'
        | 'RIDER_STALE'
        | 'CAPACITY_EXCEEDED'
        | 'WEIGHT_LIMIT_EXCEEDED';
      message: string;
    };

export function validateAssignment(
  order: Order,
  rider: Rider,
  options?: { allowStale?: boolean }
): AssignmentGuardResult {
  if (order.assignedRiderId !== null) {
    return {
      ok: false,
      code: 'ORDER_ALREADY_ASSIGNED',
      message: `Order ${order.id} is already assigned to rider ${order.assignedRiderId}`,
    };
  }
  if (!isAssignableOrderStatus(order.status)) {
    return {
      ok: false,
      code: 'INVALID_ORDER_STATE',
      message: `Order ${order.id} in state ${order.status} cannot be assigned`,
    };
  }
  if (rider.status === RiderStatus.OFFLINE) {
    return {
      ok: false,
      code: 'RIDER_OFFLINE',
      message: `Rider ${rider.id} is offline`,
    };
  }
  if (rider.isStale && !options?.allowStale) {
    return {
      ok: false,
      code: 'RIDER_STALE',
      message: `Rider ${rider.id} has stale location telemetry`,
    };
  }
  if (rider.activeOrderIds.length >= rider.capacity) {
    return {
      ok: false,
      code: 'CAPACITY_EXCEEDED',
      message: `Rider ${rider.id} is at carrying capacity (${rider.activeOrderIds.length}/${rider.capacity})`,
    };
  }
  if (rider.currentLoadWeightKg + order.weightKg > rider.maxLoadWeightKg + 1e-6) {
    return {
      ok: false,
      code: 'WEIGHT_LIMIT_EXCEEDED',
      message: `Adding ${order.weightKg}kg exceeds rider ${rider.id} limit (${rider.currentLoadWeightKg.toFixed(1)}/${rider.maxLoadWeightKg}kg)`,
    };
  }
  return { ok: true };
}

export function deriveRiderStatus(rider: Pick<Rider, 'status' | 'activeOrderIds' | 'capacity'>): RiderStatus {
  if (rider.status === RiderStatus.OFFLINE) return RiderStatus.OFFLINE;
  return rider.activeOrderIds.length >= rider.capacity ? RiderStatus.BUSY : RiderStatus.AVAILABLE;
}
