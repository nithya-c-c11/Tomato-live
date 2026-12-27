import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { DispatchStore } from './server/store';
import { DispatchQueue } from './server/queue';
import { DispatchWorker } from './server/worker';
import { RealtimeGateway } from './server/realtime';
import { TrafficSimulator } from './server/simulator';
import { buildSnapshot, createApiRouter } from './server/routes';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

async function bootstrap() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Core Tomato Live backend modules
  const store = new DispatchStore(true);
  const queue = new DispatchQueue({ maxAttempts: 6, baseBackoffMs: 700, maxBackoffMs: 8000 });
  const simulator = new TrafficSimulator(store, queue);

  const realtime = new RealtimeGateway(store, () =>
    buildSnapshot(store, queue, realtime, simulator)
  );

  const worker = new DispatchWorker(store, queue, {
    pollIntervalMs: 250,
    maxBatchPerTick: 30,
  });

  // Mount REST API
  app.use(
    '/api',
    createApiRouter({
      store,
      queue,
      realtime,
      simulator,
    })
  );

  // Attach Vite middleware in development or static dist in production
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path === '/ws') return next();
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const server = http.createServer(app);
  realtime.attach(server);
  worker.start();

  const shutdown = () => {
    simulator.shutdown();
    worker.stop();
    realtime.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Tomato Live backend listening on http://localhost:${PORT} (REST + SSE + WS /ws)`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Tomato Live server:', err);
  process.exit(1);
});
