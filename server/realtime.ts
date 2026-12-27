import type { Server as HttpServer } from 'node:http';
import type { Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type { DispatchStore } from './store';
import type { DomainEvent, Order, Rider, SnapshotPayload } from './types';

interface SseClient {
  id: string;
  res: Response;
  channel: string; // 'ops' | 'order:<id>'
}

interface WsClient {
  id: string;
  socket: WebSocket;
  channels: Set<string>;
}

/**
 * Unified Realtime Gateway serving both:
 * - Server-Sent Events: GET /api/stream (ops) and GET /api/orders/:id/stream (customer tracking)
 * - WebSocket: WS /ws (supports subscribe/unsubscribe to 'ops' and 'order:<id>')
 */
export class RealtimeGateway {
  private readonly sseClients = new Map<string, SseClient>();
  private readonly wsClients = new Map<string, WsClient>();
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private clientSeq = 0;
  private unsubscribeStore: (() => void) | null = null;

  constructor(
    private readonly store: DispatchStore,
    private readonly buildSnapshot: () => SnapshotPayload
  ) {}

  attach(server: HttpServer): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (socket) => {
      const id = `ws-${++this.clientSeq}`;
      const client: WsClient = { id, socket, channels: new Set() };
      this.wsClients.set(id, client);

      this.sendWs(socket, {
        type: 'connected',
        clientId: id,
        timestamp: Date.now(),
        supportedChannels: ['ops', 'order:<orderId>'],
      });

      socket.on('message', (raw) => {
        this.handleWsMessage(client, String(raw));
      });

      socket.on('close', () => {
        this.wsClients.delete(id);
      });

      socket.on('error', () => {
        this.wsClients.delete(id);
      });
    });

    this.unsubscribeStore = this.store.onEvent((event, snapshotRef) => {
      this.broadcastEvent(event, snapshotRef);
    });

    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeats();
    }, 15_000);
    this.heartbeatTimer.unref?.();
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }
    for (const client of this.sseClients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
    for (const client of this.wsClients.values()) {
      try {
        client.socket.close();
      } catch {
        // ignore
      }
    }
    this.wsClients.clear();
    this.wss?.close();
    this.wss = null;
  }

  private handleWsMessage(client: WsClient, raw: string): void {
    let msg: { type?: string; channel?: string };
    try {
      msg = JSON.parse(raw);
    } catch {
      this.sendWs(client.socket, { type: 'error', message: 'Invalid JSON message' });
      return;
    }

    if (msg.type === 'ping') {
      this.sendWs(client.socket, { type: 'pong', timestamp: Date.now() });
      return;
    }

    if (msg.type === 'subscribe' && typeof msg.channel === 'string') {
      const ch = msg.channel.trim();
      if (ch === 'ops') {
        client.channels.add('ops');
        this.sendWs(client.socket, {
          type: 'snapshot',
          channel: 'ops',
          data: this.buildSnapshot(),
        });
        return;
      }
      if (ch.startsWith('order:')) {
        const orderId = ch.slice('order:'.length);
        const order = this.store.getOrder(orderId);
        if (!order) {
          this.sendWs(client.socket, {
            type: 'error',
            channel: ch,
            message: `Order '${orderId}' not found`,
          });
          return;
        }
        client.channels.add(ch);
        const rider = order.assignedRiderId ? this.store.getRider(order.assignedRiderId) : undefined;
        this.sendWs(client.socket, {
          type: 'snapshot',
          channel: ch,
          data: { order, rider: rider ?? null },
        });
        return;
      }
      this.sendWs(client.socket, {
        type: 'error',
        message: `Unsupported channel '${ch}'. Use 'ops' or 'order:<orderId>'.`,
      });
      return;
    }

    if (msg.type === 'unsubscribe' && typeof msg.channel === 'string') {
      client.channels.delete(msg.channel.trim());
      this.sendWs(client.socket, { type: 'unsubscribed', channel: msg.channel.trim() });
      return;
    }

    this.sendWs(client.socket, {
      type: 'error',
      message: 'Unsupported message type. Use subscribe, unsubscribe, or ping.',
    });
  }

  registerSseOps(res: Response): void {
    this.initSseHeaders(res);
    const id = `sse-${++this.clientSeq}`;
    const client: SseClient = { id, res, channel: 'ops' };
    this.sseClients.set(id, client);

    this.sendSse(res, 'snapshot', this.buildSnapshot());

    res.on('close', () => {
      this.sseClients.delete(id);
    });
  }

  registerSseOrder(orderId: string, res: Response): boolean {
    const order = this.store.getOrder(orderId);
    if (!order) return false;

    this.initSseHeaders(res);
    const id = `sse-${++this.clientSeq}`;
    const channel = `order:${orderId}`;
    const client: SseClient = { id, res, channel };
    this.sseClients.set(id, client);

    const rider = order.assignedRiderId ? this.store.getRider(order.assignedRiderId) : undefined;
    this.sendSse(res, 'snapshot', { order, rider: rider ?? null });

    res.on('close', () => {
      this.sseClients.delete(id);
    });
    return true;
  }

  broadcastSnapshot(reason = 'reset'): void {
    const snap = this.buildSnapshot();
    for (const client of this.sseClients.values()) {
      if (client.channel === 'ops') {
        this.sendSse(client.res, 'snapshot', snap);
      } else if (client.channel.startsWith('order:')) {
        const orderId = client.channel.slice('order:'.length);
        const order = this.store.getOrder(orderId);
        if (order) {
          const rider = order.assignedRiderId ? this.store.getRider(order.assignedRiderId) : undefined;
          this.sendSse(client.res, 'snapshot', { order, rider: rider ?? null });
        } else {
          this.sendSse(client.res, 'order.removed', { orderId, reason });
        }
      }
    }
    for (const client of this.wsClients.values()) {
      if (client.channels.has('ops')) {
        this.sendWs(client.socket, { type: 'snapshot', channel: 'ops', data: snap });
      }
    }
  }

  private broadcastEvent(event: DomainEvent, snapshotRef?: { order?: Order; rider?: Rider }): void {
    const opsEnvelope = {
      event,
      order: snapshotRef?.order ?? (event.orderId ? this.store.getOrder(event.orderId) : undefined),
      rider: snapshotRef?.rider ?? (event.riderId ? this.store.getRider(event.riderId) : undefined),
    };

    // Determine which order channels should receive this event
    const targetOrderIds = new Set<string>();
    if (event.orderId) targetOrderIds.add(event.orderId);
    if (event.type === 'rider.location' && opsEnvelope.rider) {
      for (const activeId of opsEnvelope.rider.activeOrderIds) {
        targetOrderIds.add(activeId);
      }
    }

    // Fan out to SSE clients
    for (const client of this.sseClients.values()) {
      if (client.channel === 'ops') {
        this.sendSse(client.res, event.type, opsEnvelope);
      } else if (client.channel.startsWith('order:')) {
        const ordId = client.channel.slice('order:'.length);
        if (targetOrderIds.has(ordId)) {
          const order = this.store.getOrder(ordId);
          this.sendSse(client.res, event.type, {
            event,
            order: order ?? opsEnvelope.order,
            rider: opsEnvelope.rider,
          });
        }
      }
    }

    // Fan out to WebSocket clients
    for (const client of this.wsClients.values()) {
      if (client.channels.has('ops')) {
        this.sendWs(client.socket, {
          type: event.type,
          channel: 'ops',
          data: opsEnvelope,
        });
      }
      for (const ordId of targetOrderIds) {
        const ch = `order:${ordId}`;
        if (client.channels.has(ch)) {
          const order = this.store.getOrder(ordId);
          this.sendWs(client.socket, {
            type: event.type,
            channel: ch,
            data: {
              event,
              order: order ?? opsEnvelope.order,
              rider: opsEnvelope.rider,
            },
          });
        }
      }
    }
  }

  private initSseHeaders(res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
  }

  private sendSse(res: Response, eventName: string, data: unknown): void {
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // client disconnected
    }
  }

  private sendWs(socket: WebSocket, payload: unknown): void {
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    }
  }

  private sendHeartbeats(): void {
    const pingPayload = `: heartbeat ${Date.now()}\n\n`;
    for (const client of this.sseClients.values()) {
      try {
        client.res.write(pingPayload);
      } catch {
        this.sseClients.delete(client.id);
      }
    }
    for (const client of this.wsClients.values()) {
      if (client.socket.readyState === WebSocket.OPEN) {
        try {
          client.socket.ping();
        } catch {
          this.wsClients.delete(client.id);
        }
      } else {
        this.wsClients.delete(client.id);
      }
    }
  }

  counts(): { sseClients: number; wsClients: number } {
    return {
      sseClients: this.sseClients.size,
      wsClients: this.wsClients.size,
    };
  }
}
