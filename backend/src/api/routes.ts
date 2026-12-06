import express, { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  DomainConflictError,
  DomainInvariantError,
  DomainValidationError,
} from '../domain/types.js';
import {
  DuplicateResourceError,
  JunctionService,
  NotFoundError,
} from '../infrastructure/JunctionService.js';

const SignalPhaseSchema = z.enum(['NORTH_SOUTH', 'EAST_WEST']);
const VehicleTypeSchema = z.enum(['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE']);
const DirectionLightSchema = z.enum(['GREEN', 'YELLOW', 'RED']);

const TelemetryEventSchema = z
  .object({
    event_id: z.string().trim().min(1).max(128),
    junction_id: z.string().trim().min(1).max(64),
    event_type: z.enum(['VEHICLE_ARRIVED', 'VEHICLE_CLEARED']),
    direction: SignalPhaseSchema,
    vehicle_id: z.string().trim().min(1).max(128),
    vehicle_type: VehicleTypeSchema,
    sequence_no: z.number().int().nonnegative(),
    timestamp: z.union([z.string().min(1), z.number().finite()]),
  })
  .strict();

// Strict intent-only schema: raw light colors or signal overrides are rejected with 400.
const OperatorCommandSchema = z.discriminatedUnion('command', [
  z
    .object({
      command: z.literal('MANUAL_GREEN_REQUEST'),
      direction: SignalPhaseSchema,
      operator_id: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      command: z.literal('RETURN_TO_AUTOMATIC'),
      operator_id: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
]);

const ControllerAckSchema = z
  .object({
    junction_id: z.string().trim().min(1).max(64),
    status: z.enum(['ACK', 'NACK', 'OFFLINE', 'DELAYED_ACK']),
    delay_ms: z.number().int().min(100).max(30000).optional(),
    actual_signals: z
      .object({
        NORTH_SOUTH: DirectionLightSchema,
        EAST_WEST: DirectionLightSchema,
      })
      .strict()
      .optional(),
    reason: z.string().trim().max(256).optional(),
  })
  .strict();

const CreateJunctionSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[A-Z0-9_-]+$/i, 'Junction ID must contain only letters, numbers, underscores, or hyphens.'),
    name: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

const HistoryQuerySchema = z.object({
  event_type: z.string().trim().min(1).optional(),
  direction: z.enum(['NORTH_SOUTH', 'EAST_WEST', 'BOTH']).optional(),
  mode: z.enum(['AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export function createApiRouter(service: JunctionService): Router {
  const router = express.Router();

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'OK', timestamp: Date.now() });
  });

  router.post('/telemetry/events', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = TelemetryEventSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Malformed telemetry event payload.',
          issues: parsed.error.issues,
        });
        return;
      }

      const outcome = await service.handleTelemetry(parsed.data);
      res.status(200).json(outcome);
    } catch (err) {
      next(err);
    }
  });

  router.get('/junctions', (_req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ junctions: service.listJunctions() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/junctions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreateJunctionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Invalid junction creation payload.',
          issues: parsed.error.issues,
        });
        return;
      }

      const junction = await service.createJunction(parsed.data.id.toUpperCase(), parsed.data.name);
      res.status(201).json({ junction });
    } catch (err) {
      next(err);
    }
  });

  router.get('/junctions/:id', (req: Request, res: Response, next: NextFunction) => {
    try {
      const junction = service.getJunction(String(req.params.id));
      res.json({ junction });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/junctions/:id/commands',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = OperatorCommandSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message:
              'Invalid command payload. Only intent-only commands (MANUAL_GREEN_REQUEST, RETURN_TO_AUTOMATIC) are accepted.',
            issues: parsed.error.issues,
          });
          return;
        }

        const junction = await service.handleCommand(String(req.params.id), parsed.data);
        res.status(200).json({ status: 'ACCEPTED', junction });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/junctions/:id/history', (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = HistoryQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Invalid history query parameters.',
          issues: parsed.error.issues,
        });
        return;
      }
      const logs = service.getHistory(String(req.params.id), parsed.data);
      res.json({ junction_id: req.params.id, history: logs });
    } catch (err) {
      next(err);
    }
  });

  router.post('/controller/ack', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ControllerAckSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Invalid controller ACK payload.',
          issues: parsed.error.issues,
        });
        return;
      }

      const junction = await service.handleControllerAck(parsed.data);
      res.status(200).json({ status: 'PROCESSED', junction });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'INVALID_JSON', message: 'Malformed JSON request body.' });
    return;
  }
  if (err instanceof NotFoundError) {
    res.status(404).json({ error: 'NOT_FOUND', message: err.message });
    return;
  }
  if (err instanceof DuplicateResourceError) {
    res.status(409).json({ error: 'CONFLICT', message: err.message });
    return;
  }
  if (err instanceof DomainConflictError) {
    res.status(409).json({ error: err.code, message: err.message });
    return;
  }
  if (err instanceof DomainInvariantError) {
    res.status(422).json({ error: err.code, message: err.message });
    return;
  }
  if (err instanceof DomainValidationError) {
    res.status(400).json({ error: err.code, message: err.message });
    return;
  }

  console.error('Unhandled API error:', err);
  res.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected internal error occurred.',
  });
}

