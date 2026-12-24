import { Router } from 'express';
import { Role } from '@prisma/client';
import { asyncHandler } from '../common/middleware/error';
import { requireAuth, requireRole } from '../common/middleware/auth';
import { validate } from '../common/middleware/validate';
import { actorOf, param } from '../common/utils/actor';
import {
  uuidParam,
  cancelDeliverySchema,
  changeDeliveryPriceSchema,
  confirmDeliverySchema,
  createDeliverySchema,
  listDeliveriesSchema,
  listDeliveryPriceHistorySchema,
  updateDeliverySchema,
} from '../common/schemas';
import {
  cancelDelivery,
  changeDeliveryPrice,
  confirmDelivery,
  createDelivery,
  getDeliveryDetail,
  listDeliveries,
  listDeliveryPriceHistory,
  updateDelivery,
} from './delivery.service';
import { prisma } from '../prisma';
import { OrderStatus } from '@prisma/client';
import { applyOrderDeposit } from '../orders/order-deposit.service';

export const deliveriesRouter = Router();
deliveriesRouter.use(requireAuth);

deliveriesRouter.get(
  '/',
  validate(listDeliveriesSchema, 'query'),
  asyncHandler(async (req, res) => {
    res.json({ data: await listDeliveries(req.query as never, actorOf(req)) });
  }),
);

deliveriesRouter.post(
  '/',
  validate(createDeliverySchema),
  asyncHandler(async (req, res) => {
    const result = await createDelivery(req.body, actorOf(req));
    res.status(result.duplicate ? 200 : 201).json({
      data: result.delivery,
      meta: { duplicate: result.duplicate },
    });
  }),
);

// Admin sees every delivery price change with old/new price, reason, actor
// and timestamp. Declared before /:id so "price-history" is not read as an id.
deliveriesRouter.get(
  '/price-history',
  requireRole(Role.ADMIN),
  validate(listDeliveryPriceHistorySchema, 'query'),
  asyncHandler(async (req, res) => {
    res.json({ data: await listDeliveryPriceHistory(req.query as never, actorOf(req)) });
  }),
);

deliveriesRouter.get(
  '/:id',
  validate(uuidParam, 'params'),
  asyncHandler(async (req, res) => {
    res.json({ data: await getDeliveryDetail(param(req, 'id'), actorOf(req)) });
  }),
);

// A worker changes the price of their own delivery; an admin may change any.
// The reason is mandatory and every change is appended to the price history.
deliveriesRouter.patch(
  '/:id/price',
  validate(uuidParam, 'params'),
  validate(changeDeliveryPriceSchema),
  asyncHandler(async (req, res) => {
    const result = await changeDeliveryPrice(param(req, 'id'), req.body, actorOf(req), req as never);
    res.json({
      data: result.delivery,
      meta: { duplicate: result.duplicate, priceChange: result.priceChange },
    });
  }),
);

deliveriesRouter.patch(
  '/:id',
  requireRole(Role.ADMIN),
  validate(uuidParam, 'params'),
  validate(updateDeliverySchema),
  asyncHandler(async (req, res) => {
    res.json({ data: await updateDelivery(param(req, 'id'), req.body, actorOf(req), req as never) });
  }),
);

// Ayrica tesdiq: stok yalniz bu addimdan sonra balansdan cixir. Admin ve ya
// catdirilmanin oz iscisi cagira biler; tekrar cagiris ikinci defe stok
// cixmir (idempotent).
deliveriesRouter.post(
  '/:id/confirm',
  validate(uuidParam, 'params'),
  validate(confirmDeliverySchema),
  asyncHandler(async (req, res) => {
    const actor = actorOf(req);
    const deliveryId = param(req, 'id');
    const result = await confirmDelivery(deliveryId, actor, req.body, req as never);

    // A delivery that came from an order with "use deposit" may have been
    // waiting for stock. Now that it is confirmed, settle the deposit the
    // admin asked for (idempotent; no-op for ordinary deliveries).
    const order = await prisma.order.findUnique({
      where: { deliveryId },
      select: { id: true, useDeposit: true, status: true, depositApplied: true },
    });
    if (
      order &&
      order.useDeposit &&
      order.status === OrderStatus.DELIVERED &&
      Number(order.depositApplied) === 0
    ) {
      await applyOrderDeposit(order.id, actor);
    }

    res.status(200).json({
      data: result.delivery,
      meta: { duplicate: result.duplicate },
    });
  }),
);

deliveriesRouter.post(
  '/:id/cancel',
  requireRole(Role.ADMIN),
  validate(uuidParam, 'params'),
  validate(cancelDeliverySchema),
  asyncHandler(async (req, res) => {
    res.json({ data: await cancelDelivery(param(req, 'id'), req.body.reason, actorOf(req), req as never) });
  }),
);
