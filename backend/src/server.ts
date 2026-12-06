import cors from 'cors';
import express, { Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createApiRouter, errorHandler } from './api/routes.js';
import { JunctionEngine } from './domain/JunctionEngine.js';
import { EngineConfig } from './domain/types.js';
import { ControllerAdapter } from './infrastructure/ControllerAdapter.js';
import { TrafficDatabase } from './infrastructure/db.js';
import { JunctionService } from './infrastructure/JunctionService.js';

export interface AppRuntime {
  app: Express;
  service: JunctionService;
  db: TrafficDatabase;
}

export async function createApp(options: {
  dbPath?: string;
  engineConfig?: Partial<EngineConfig>;
  ackTimeoutMs?: number;
  autoAckDelayMs?: number;
  schedulerIntervalMs?: number;
  serveFrontend?: boolean;
} = {}): Promise<AppRuntime> {
  const dbPath = options.dbPath ?? process.env.DB_PATH ?? path.resolve(process.cwd(), 'factory_traffic.db');
  const db = new TrafficDatabase(dbPath);
  const engine = new JunctionEngine(options.engineConfig);
  const controller = new ControllerAdapter(
    options.ackTimeoutMs ?? 3000,
    options.autoAckDelayMs ?? 60,
  );
  const service = new JunctionService({ db, engine, controller });

  await service.bootstrap();
  service.startSchedulerLoop(options.schedulerIntervalMs ?? 1000);

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '256kb' }));
  app.use('/api', createApiRouter(service));

  const frontendDist = path.resolve(import.meta.dirname, '../../frontend/dist');
  if (options.serveFrontend !== false && fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use(errorHandler);

  return { app, service, db };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(import.meta.filename).toLowerCase();

if (isEntrypoint) {
  const port = Number(process.env.PORT ?? 4000);
  const runtime = await createApp();
  const server = runtime.app.listen(port, () => {
    console.log(`Factory Traffic & Bay Interlock backend listening on http://localhost:${port}`);
  });

  const shutdown = () => {
    runtime.service.stop();
    runtime.db.close();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

