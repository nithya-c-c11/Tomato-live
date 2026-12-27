import { DispatchJob, DispatchJobStatus } from './types';

export interface QueueOptions {
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  recentCompletedLimit?: number;
}

/**
 * Asynchronous FIFO Dispatch Queue with:
 * - Job deduplication by active orderId
 * - Exponential backoff retry scheduling
 * - In-flight visibility tracking
 * - Dead Letter Queue (DLQ) for exhausted jobs
 */
export class DispatchQueue {
  private readonly jobs = new Map<string, DispatchJob>();
  private readonly activeOrderToJobId = new Map<string, string>();
  private readonly pendingIds: string[] = [];
  private readonly recentCompleted: DispatchJob[] = [];
  private readonly deadLetterIds = new Set<string>();
  private readonly wakeListeners = new Set<() => void>();

  private jobSeq = 0;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly recentCompletedLimit: number;

  public enqueuedTotal = 0;
  public processedTotal = 0;
  public retriedTotal = 0;
  private readonly queueWaitSamples: number[] = [];

  constructor(options?: QueueOptions) {
    this.maxAttempts = options?.maxAttempts ?? 6;
    this.baseBackoffMs = options?.baseBackoffMs ?? 800;
    this.maxBackoffMs = options?.maxBackoffMs ?? 10_000;
    this.recentCompletedLimit = options?.recentCompletedLimit ?? 30;
  }

  onJobAvailable(listener: () => void): () => void {
    this.wakeListeners.add(listener);
    return () => this.wakeListeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.wakeListeners) {
      listener();
    }
  }

  enqueue(orderId: string, options?: { excludedRiderIds?: string[]; maxAttempts?: number }): { job: DispatchJob; deduplicated: boolean } {
    const existingJobId = this.activeOrderToJobId.get(orderId);
    if (existingJobId) {
      const existing = this.jobs.get(existingJobId);
      if (existing && (existing.status === DispatchJobStatus.PENDING || existing.status === DispatchJobStatus.RETRYING || existing.status === DispatchJobStatus.IN_FLIGHT)) {
        return { job: existing, deduplicated: true };
      }
    }

    const now = Date.now();
    const job: DispatchJob = {
      id: `job-${++this.jobSeq}`,
      orderId,
      status: DispatchJobStatus.PENDING,
      attempts: 0,
      maxAttempts: options?.maxAttempts ?? this.maxAttempts,
      enqueuedAt: now,
      nextAttemptAt: now,
      startedAt: null,
      completedAt: null,
      lastError: null,
      excludedRiderIds: [...(options?.excludedRiderIds ?? [])],
      assignedRiderId: null,
      queueWaitMs: null,
    };

    this.jobs.set(job.id, job);
    this.activeOrderToJobId.set(orderId, job.id);
    this.pendingIds.push(job.id);
    this.enqueuedTotal += 1;

    this.notify();
    return { job, deduplicated: false };
  }

  claimNextReady(now = Date.now()): DispatchJob | null {
    for (let i = 0; i < this.pendingIds.length; i++) {
      const id = this.pendingIds[i];
      const job = this.jobs.get(id);
      if (!job) {
        this.pendingIds.splice(i, 1);
        i--;
        continue;
      }
      if (job.nextAttemptAt <= now) {
        this.pendingIds.splice(i, 1);
        job.status = DispatchJobStatus.IN_FLIGHT;
        job.attempts += 1;
        job.startedAt = now;
        job.queueWaitMs = Math.max(0, now - job.enqueuedAt);
        this.queueWaitSamples.push(job.queueWaitMs);
        if (this.queueWaitSamples.length > 300) this.queueWaitSamples.shift();
        return job;
      }
    }
    return null;
  }

  markCompleted(jobId: string, assignedRiderId: string): DispatchJob | undefined {
    const job = this.jobs.get(jobId);
    if (!job) return undefined;

    job.status = DispatchJobStatus.COMPLETED;
    job.completedAt = Date.now();
    job.assignedRiderId = assignedRiderId;
    job.lastError = null;

    this.activeOrderToJobId.delete(job.orderId);
    this.processedTotal += 1;
    this.recentCompleted.unshift({ ...job });
    if (this.recentCompleted.length > this.recentCompletedLimit) {
      this.recentCompleted.length = this.recentCompletedLimit;
    }
    this.jobs.delete(jobId);
    return job;
  }

  markCancelled(jobId: string, reason: string): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    job.status = DispatchJobStatus.CANCELLED;
    job.completedAt = Date.now();
    job.lastError = reason;
    this.activeOrderToJobId.delete(job.orderId);
    const idx = this.pendingIds.indexOf(jobId);
    if (idx !== -1) this.pendingIds.splice(idx, 1);
    this.jobs.delete(jobId);
  }

  cancelByOrderId(orderId: string, reason: string): void {
    const jobId = this.activeOrderToJobId.get(orderId);
    if (jobId) this.markCancelled(jobId, reason);
  }

  /**
   * Re-schedules a job with exponential backoff, or routes it to the Dead Letter Queue.
   */
  markRetryOrDeadLetter(jobId: string, errorMessage: string, excludeRiderId?: string): { status: DispatchJobStatus; job: DispatchJob | undefined } {
    const job = this.jobs.get(jobId);
    if (!job) return { status: DispatchJobStatus.CANCELLED, job: undefined };

    job.lastError = errorMessage;
    if (excludeRiderId && !job.excludedRiderIds.includes(excludeRiderId)) {
      job.excludedRiderIds.push(excludeRiderId);
    }

    if (job.attempts >= job.maxAttempts) {
      job.status = DispatchJobStatus.DEAD_LETTER;
      job.completedAt = Date.now();
      this.activeOrderToJobId.delete(job.orderId);
      this.deadLetterIds.add(job.id);
      this.processedTotal += 1;
      return { status: DispatchJobStatus.DEAD_LETTER, job };
    }

    const backoffMs = Math.min(this.maxBackoffMs, this.baseBackoffMs * Math.pow(2, Math.max(0, job.attempts - 1)));
    job.status = DispatchJobStatus.RETRYING;
    job.nextAttemptAt = Date.now() + backoffMs;
    this.pendingIds.push(job.id);
    this.retriedTotal += 1;
    return { status: DispatchJobStatus.RETRYING, job };
  }

  retryDeadLetter(jobId: string): DispatchJob | null {
    const job = this.jobs.get(jobId);
    if (!job || !this.deadLetterIds.has(jobId)) return null;

    this.deadLetterIds.delete(jobId);
    job.status = DispatchJobStatus.PENDING;
    job.attempts = 0;
    job.nextAttemptAt = Date.now();
    job.completedAt = null;
    job.lastError = null;
    job.excludedRiderIds = [];
    this.activeOrderToJobId.set(job.orderId, job.id);
    this.pendingIds.push(job.id);
    this.notify();
    return job;
  }

  clear(): void {
    this.jobs.clear();
    this.activeOrderToJobId.clear();
    this.pendingIds.length = 0;
    this.recentCompleted.length = 0;
    this.deadLetterIds.clear();
    this.enqueuedTotal = 0;
    this.processedTotal = 0;
    this.retriedTotal = 0;
    this.queueWaitSamples.length = 0;
  }

  snapshot() {
    const pending: DispatchJob[] = [];
    const inFlight: DispatchJob[] = [];
    const retrying: DispatchJob[] = [];
    const deadLetter: DispatchJob[] = [];

    for (const job of this.jobs.values()) {
      if (job.status === DispatchJobStatus.PENDING) pending.push({ ...job });
      else if (job.status === DispatchJobStatus.IN_FLIGHT) inFlight.push({ ...job });
      else if (job.status === DispatchJobStatus.RETRYING) retrying.push({ ...job });
      else if (job.status === DispatchJobStatus.DEAD_LETTER) deadLetter.push({ ...job });
    }

    return {
      pending,
      inFlight,
      retrying,
      deadLetter,
      recentCompleted: this.recentCompleted.map((j) => ({ ...j })),
    };
  }

  metrics() {
    const snap = this.snapshot();
    const avgQueueWaitMs =
      this.queueWaitSamples.length === 0
        ? 0
        : Math.round(this.queueWaitSamples.reduce((a, b) => a + b, 0) / this.queueWaitSamples.length);
    return {
      pending: snap.pending.length,
      inFlight: snap.inFlight.length,
      retrying: snap.retrying.length,
      completed: this.processedTotal - this.deadLetterIds.size,
      deadLetter: snap.deadLetter.length,
      enqueuedTotal: this.enqueuedTotal,
      processedTotal: this.processedTotal,
      retriedTotal: this.retriedTotal,
      avgQueueWaitMs,
    };
  }
}
