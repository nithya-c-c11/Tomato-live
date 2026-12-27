import { DispatchQueue } from './queue';
import { isAssignableOrderStatus } from './stateMachine';
import { DispatchStore, DomainError } from './store';
import { DispatchJobStatus } from './types';

export interface WorkerOptions {
  pollIntervalMs?: number;
  maxBatchPerTick?: number;
  onDeadLetter?: (orderId: string, jobId: string, reason: string) => void;
}

/**
 * Asynchronous background Dispatch Worker.
 * Runs exclusively off the HTTP request thread via setImmediate / timer polling.
 */
export class DispatchWorker {
  private timer: NodeJS.Timeout | null = null;
  private drainScheduled = false;
  private running = false;
  private unsubscribeWake: (() => void) | null = null;

  private readonly pollIntervalMs: number;
  private readonly maxBatchPerTick: number;

  constructor(
    private readonly store: DispatchStore,
    private readonly queue: DispatchQueue,
    private readonly options?: WorkerOptions
  ) {
    this.pollIntervalMs = options?.pollIntervalMs ?? 250;
    this.maxBatchPerTick = options?.maxBatchPerTick ?? 25;
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    this.unsubscribeWake = this.queue.onJobAvailable(() => {
      this.scheduleDrain();
    });

    this.timer = setInterval(() => {
      this.store.reapStaleRiders();
      this.drain();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.unsubscribeWake) {
      this.unsubscribeWake();
      this.unsubscribeWake = null;
    }
  }

  /**
   * Schedules async processing on the next event-loop turn (never synchronously inside HTTP handler).
   */
  scheduleDrain(): void {
    if (!this.running || this.drainScheduled) return;
    this.drainScheduled = true;
    setImmediate(() => {
      this.drainScheduled = false;
      this.drain();
    });
  }

  /**
   * Processes up to `maxBatchPerTick` ready jobs from the queue.
   * Returns number of jobs attempted.
   */
  drain(): number {
    let processed = 0;

    for (let i = 0; i < this.maxBatchPerTick; i++) {
      const job = this.queue.claimNextReady();
      if (!job) break;
      processed += 1;
      this.processJob(job.id, job.orderId, job.attempts, job.excludedRiderIds);
    }

    return processed;
  }

  private processJob(jobId: string, orderId: string, attempt: number, excludedRiderIds: string[]): void {
    const order = this.store.getOrder(orderId);
    if (!order) {
      this.queue.markCancelled(jobId, 'Order no longer exists');
      return;
    }

    if (order.assignedRiderId !== null) {
      this.queue.markCompleted(jobId, order.assignedRiderId);
      return;
    }

    if (!isAssignableOrderStatus(order.status)) {
      this.queue.markCancelled(jobId, `Order state ${order.status} is not dispatchable`);
      return;
    }

    this.store.markOrderDispatching(order.id, jobId);

    const candidates = this.store.findNearestEligibleRiders(order.pickupLocation, order.weightKg, {
      excludeRiderIds: excludedRiderIds,
      limit: 5,
    });

    if (candidates.length === 0) {
      const res = this.queue.markRetryOrDeadLetter(
        jobId,
        'No free rider within range with available carrying capacity'
      );
      if (res.status === DispatchJobStatus.DEAD_LETTER) {
        this.options?.onDeadLetter?.(order.id, jobId, 'Max retry attempts exhausted (no rider available)');
      }
      return;
    }

    let lastError = 'All candidate assignments conflicted';
    for (const candidate of candidates) {
      try {
        this.store.assignOrderToRiderAtomic(order.id, candidate.rider.id, attempt, 'async-worker-dispatch');
        this.queue.markCompleted(jobId, candidate.rider.id);
        return;
      } catch (err) {
        if (err instanceof DomainError && err.code === 'ORDER_ALREADY_ASSIGNED') {
          this.queue.markCompleted(jobId, order.assignedRiderId ?? candidate.rider.id);
          return;
        }
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    const res = this.queue.markRetryOrDeadLetter(jobId, lastError);
    if (res.status === DispatchJobStatus.DEAD_LETTER) {
      this.options?.onDeadLetter?.(order.id, jobId, lastError);
    }
  }
}
