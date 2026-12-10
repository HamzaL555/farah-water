import { Router } from 'express';
import { Role } from '@prisma/client';
import { asyncHandler } from '../common/middleware/error';
import { requireAuth, requireRole } from '../common/middleware/auth';
import { validate } from '../common/middleware/validate';
import { actorOf, param } from '../common/utils/actor';
import { uuidParam, createOrderSchema, listOrdersSchema, fulfillOrderSchema, cancelOrderSchema } from '../common/schemas';
import { cancelOrder, createOrder, fulfillOrder, listOrders } from './orders.service';

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

/**
 * The admin's "where is water wanted" list and the worker's to-do list. A
 * worker sees only pending orders plus their own history; the service enforces
 * that so the API cannot be read around.
 */
ordersRouter.get(
  '/',
  validate(listOrdersSchema, 'query'),
  asyncHandler(async (req, res) => {
    res.json({ data: await listOrders(req.query as never, actorOf(req)) });
  }),
);

ordersRouter.post(
  '/',
  requireRole(Role.ADMIN),
  validate(createOrderSchema),
  asyncHandler(async (req, res) => {
    res.status(201).json({ data: await createOrder(req.body, actorOf(req), req as never) });
  }),
);

/**
 * "I have delivered it." Creates the delivery row and marks the order done.
 * Available to workers and to an admin who happens to deliver themselves.
 */
ordersRouter.post(
  '/:id/fulfill',
  requireRole(Role.WORKER, Role.ADMIN),
  validate(uuidParam, 'params'),
  validate(fulfillOrderSchema),
  asyncHandler(async (req, res) => {
    res.json({ data: await fulfillOrder(param(req, 'id'), req.body, actorOf(req), req as never) });
  }),
);

ordersRouter.post(
  '/:id/cancel',
  requireRole(Role.ADMIN),
  validate(uuidParam, 'params'),
  validate(cancelOrderSchema),
  asyncHandler(async (req, res) => {
    res.json({ data: await cancelOrder(param(req, 'id'), req.body.reason, actorOf(req), req as never) });
  }),
);
