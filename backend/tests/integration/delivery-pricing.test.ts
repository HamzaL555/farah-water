import { describe, expect, it } from 'vitest';
import {
  api,
  prisma,
  fx,
  auth,
  key,
  stockIn,
  issueStock,
  makeDelivery,
  makePayment,
} from './setup';

async function recordDelivery(token: string, bottleCount = 10) {
  const res = await api
    .post('/api/v1/deliveries')
    .set(auth(token))
    .send({
      idempotencyKey: key(),
      customerName: 'Price History Customer',
      address: 'Price Street 1',
      bottleCount,
    });
  expect(res.statusCode).toBe(201);
  return res.body.data as { id: string; unitPrice: number; totalAmount: number; bottleCount: number };
}

async function confirmDelivery(token: string, id: string) {
  const res = await api.post(`/api/v1/deliveries/${id}/confirm`).set(auth(token)).send({});
  expect(res.statusCode).toBe(200);
  return res.body.data;
}

function changePrice(token: string, id: string, body: Record<string, unknown>) {
  return api.patch(`/api/v1/deliveries/${id}/price`).set(auth(token)).send(body);
}

describe('delivery price editing and append-only history', () => {
  it('lets the owning worker change their delivery price with a mandatory reason and records the full history', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await recordDelivery(fx.worker!.token);
    await confirmDelivery(fx.worker!.token, delivery.id);

    const reason = 'Müştəri ilə razılaşdırılmış yeni qiymət';
    const res = await changePrice(fx.worker!.token, delivery.id, {
      unitPrice: '3.50',
      reason,
      idempotencyKey: key(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.meta.duplicate).toBe(false);
    expect(res.body.data.unitPrice).toBe(3.5);
    expect(res.body.data.totalAmount).toBe(35);
    expect(res.body.data.paidAmount).toBe(0);
    expect(res.body.data.debtAmount).toBe(35);
    expect(res.body.data.status).toBe('UNPAID');

    const recorded = res.body.meta.priceChange;
    expect(recorded.deliveryId).toBe(delivery.id);
    expect(recorded.oldPrice).toBe(0);
    expect(recorded.newPrice).toBe(3.5);
    expect(recorded.reason).toBe(reason);
    expect(recorded.changedById).toBe(fx.worker!.id);
    expect(recorded.changedByName).toBe('Test Worker');
    expect(recorded.changedByUsername).toBe('worker');
    expect(recorded.changedByRole).toBe('WORKER');
    expect(Number.isNaN(Date.parse(recorded.changedAt))).toBe(false);

    // Detail shows the same history to the delivery owner.
    const detail = await api.get(`/api/v1/deliveries/${delivery.id}`).set(auth(fx.worker!.token));
    expect(detail.statusCode).toBe(200);
    expect(detail.body.data.priceHistory).toHaveLength(1);
    expect(detail.body.data.priceHistory[0]).toMatchObject({
      id: recorded.id,
      deliveryId: delivery.id,
      oldPrice: 0,
      newPrice: 3.5,
      reason,
      changedById: fx.worker!.id,
      changedByName: 'Test Worker',
      changedByRole: 'WORKER',
      changedAt: recorded.changedAt,
    });

    const rows = await prisma.deliveryPriceHistory.findMany({ where: { deliveryId: delivery.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].oldPrice.toFixed(2)).toBe('0.00');
    expect(rows[0].newPrice.toFixed(2)).toBe('3.50');
    expect(rows[0].reason).toBe(reason);
    expect(rows[0].changedById).toBe(fx.worker!.id);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'delivery.price_changed', entityId: delivery.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorId).toBe(fx.worker!.id);
    expect(audit!.meta).toMatchObject({
      priceChangeId: recorded.id,
      oldPrice: '0.00',
      newPrice: '3.50',
      reason,
    });

    const notification = await prisma.notification.findFirst({
      where: { action: 'DELIVERY_PRICE_CHANGED', relatedId: delivery.id },
    });
    expect(notification).not.toBeNull();
    expect(notification!.kind).toBe('DELIVERY');
    expect(notification!.note).toBe(reason);
    expect(notification!.message).toContain('3.50');
  });

  it('requires a reason for every price change and rejects an unchanged price', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await recordDelivery(fx.worker!.token);
    await confirmDelivery(fx.worker!.token, delivery.id);

    const missing = await changePrice(fx.worker!.token, delivery.id, { unitPrice: '3.00', idempotencyKey: key() });
    expect(missing.statusCode).toBe(422);

    const blank = await changePrice(fx.worker!.token, delivery.id, {
      unitPrice: '3.00',
      reason: '   ',
      idempotencyKey: key(),
    });
    expect(blank.statusCode).toBe(422);

    const short = await changePrice(fx.worker!.token, delivery.id, {
      unitPrice: '3.00',
      reason: 'ab',
      idempotencyKey: key(),
    });
    expect(short.statusCode).toBe(422);

    const same = await changePrice(fx.worker!.token, delivery.id, {
      unitPrice: '0.00',
      reason: 'Eyni qiymət',
      idempotencyKey: key(),
    });
    expect(same.statusCode).toBe(400);
    expect(same.body.error.message).toMatch(/eynidir/i);

    const negative = await changePrice(fx.worker!.token, delivery.id, {
      unitPrice: '-1.00',
      reason: 'Mənfi qiymət',
      idempotencyKey: key(),
    });
    expect(negative.statusCode).toBe(422);

    expect(await prisma.deliveryPriceHistory.count()).toBe(0);
    const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(stored.unitPrice.toFixed(2)).toBe('0.00');
  });

  it('forbids another worker from changing the price or using the admin edit route', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await recordDelivery(fx.worker!.token);
    await confirmDelivery(fx.worker!.token, delivery.id);

    const other = await changePrice(fx.worker2!.token, delivery.id, {
      unitPrice: '9.99',
      reason: 'Başqa işçi cəhdi',
      idempotencyKey: key(),
    });
    expect(other.statusCode).toBe(403);
    expect(other.body.error.code).toBe('FORBIDDEN');

    const adminRoute = await api
      .patch(`/api/v1/deliveries/${delivery.id}`)
      .set(auth(fx.worker!.token))
      .send({ unitPrice: '9.99', reason: 'İşçi redaktə cəhdi' });
    expect(adminRoute.statusCode).toBe(403);

    const detail = await api.get(`/api/v1/deliveries/${delivery.id}`).set(auth(fx.worker2!.token));
    expect(detail.statusCode).toBe(403);

    expect(await prisma.deliveryPriceHistory.count()).toBe(0);
  });

  it('lets an admin see all price changes with filters and blocks workers from that list', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await makeDelivery(fx.worker!.token, { bottleCount: 10, unitPrice: '2.00' });
    expect(delivery.statusCode).toBe(201);

    const workerChange = await changePrice(fx.worker!.token, delivery.body.data.id, {
      unitPrice: '2.50',
      reason: 'Yol xərci əlavə edildi',
      idempotencyKey: key(),
    });
    expect(workerChange.statusCode).toBe(200);

    const adminChange = await api
      .patch(`/api/v1/deliveries/${delivery.body.data.id}`)
      .set(auth(fx.admin!.token))
      .send({ unitPrice: '2.25', reason: 'Anbar qiyməti dəqiqləşdirildi' });
    expect(adminChange.statusCode).toBe(200);
    expect(adminChange.body.data.unitPrice).toBe(2.25);
    expect(adminChange.body.data.totalAmount).toBe(22.5);

    const detail = await api.get(`/api/v1/deliveries/${delivery.body.data.id}`).set(auth(fx.admin!.token));
    expect(detail.statusCode).toBe(200);
    expect(detail.body.data.priceHistory).toHaveLength(3);
    expect(detail.body.data.priceHistory.map((h: { newPrice: number }) => h.newPrice)).toEqual([2.25, 2.5, 2]);

    const all = await api.get('/api/v1/deliveries/price-history?pageSize=50').set(auth(fx.admin!.token));
    expect(all.statusCode).toBe(200);
    expect(all.body.data.total).toBe(3);
    expect(all.body.data.items[0].newPrice).toBe(2.25);
    expect(all.body.data.items[0].changedByName).toBe('Test Admin');
    expect(all.body.data.items[0].changedByRole).toBe('ADMIN');
    expect(all.body.data.items[0].delivery).toMatchObject({
      id: delivery.body.data.id,
      customerName: 'Test Customer',
      workerId: fx.worker!.id,
      workerName: 'Test Worker',
    });

    const byDelivery = await api
      .get(`/api/v1/deliveries/price-history?deliveryId=${delivery.body.data.id}`)
      .set(auth(fx.admin!.token));
    expect(byDelivery.statusCode).toBe(200);
    expect(byDelivery.body.data.items).toHaveLength(3);

    const byWorkerActor = await api
      .get(`/api/v1/deliveries/price-history?changedById=${fx.worker!.id}`)
      .set(auth(fx.admin!.token));
    expect(byWorkerActor.statusCode).toBe(200);
    expect(byWorkerActor.body.data.total).toBe(1);
    expect(byWorkerActor.body.data.items.every((h: { changedById: string }) => h.changedById === fx.worker!.id)).toBe(true);

    const byDeliveryWorker = await api
      .get(`/api/v1/deliveries/price-history?workerId=${fx.worker!.id}`)
      .set(auth(fx.admin!.token));
    expect(byDeliveryWorker.body.data.total).toBe(3);

    const bySearch = await api
      .get('/api/v1/deliveries/price-history?search=' + encodeURIComponent('Yol xərci'))
      .set(auth(fx.admin!.token));
    expect(bySearch.body.data.total).toBe(1);
    expect(bySearch.body.data.items[0].reason).toBe('Yol xərci əlavə edildi');

    const paged = await api.get('/api/v1/deliveries/price-history?page=1&pageSize=2').set(auth(fx.admin!.token));
    expect(paged.body.data.items).toHaveLength(2);
    expect(paged.body.data.total).toBe(3);

    const workerList = await api.get('/api/v1/deliveries/price-history').set(auth(fx.worker!.token));
    expect(workerList.statusCode).toBe(403);
    const anonymous = await api.get('/api/v1/deliveries/price-history');
    expect(anonymous.statusCode).toBe(401);
  });

  it('returns the already recorded result for an idempotent retry without writing twice', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await recordDelivery(fx.worker!.token);
    await confirmDelivery(fx.worker!.token, delivery.id);

    const idempotencyKey = key();
    const payload = { unitPrice: '4.00', reason: 'Təkrar yoxlama', idempotencyKey };
    const first = await changePrice(fx.worker!.token, delivery.id, payload);
    expect(first.statusCode).toBe(200);
    expect(first.body.meta.duplicate).toBe(false);

    const second = await changePrice(fx.worker!.token, delivery.id, payload);
    expect(second.statusCode).toBe(200);
    expect(second.body.meta.duplicate).toBe(true);
    expect(second.body.meta.priceChange.id).toBe(first.body.meta.priceChange.id);
    expect(second.body.data.totalAmount).toBe(40);
    expect(await prisma.deliveryPriceHistory.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'delivery.price_changed' } })).toBe(1);
    expect(await prisma.notification.count({ where: { action: 'DELIVERY_PRICE_CHANGED' } })).toBe(1);

    // Reusing the key for another delivery is a conflict, never a silent no-op.
    const secondDelivery = await recordDelivery(fx.worker!.token, 2);
    await confirmDelivery(fx.worker!.token, secondDelivery.id);
    const wrongTarget = await changePrice(fx.worker!.token, secondDelivery.id, {
      unitPrice: '4.00',
      reason: 'Başqa çatdırılma',
      idempotencyKey,
    });
    expect(wrongTarget.statusCode).toBe(409);
  });

  it('recomputes total, debt and status from the payment ledger without cutting below paid', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await makeDelivery(fx.worker!.token, { bottleCount: 10, unitPrice: '2.00' });
    expect(delivery.statusCode).toBe(201);
    const id = delivery.body.data.id as string;

    const paid = await makePayment(fx.worker!.token, id, '12.00');
    expect(paid.statusCode).toBe(201);
    let detail = await api.get(`/api/v1/deliveries/${id}`).set(auth(fx.admin!.token));
    expect(detail.body.data.paidAmount).toBe(12);
    expect(detail.body.data.debtAmount).toBe(8);
    expect(detail.body.data.status).toBe('PARTIAL');

    // New total 10.00 is below the 12.00 already collected: reject atomically.
    const tooLow = await changePrice(fx.worker!.token, id, {
      unitPrice: '1.00',
      reason: 'Çox aşağı qiymət',
      idempotencyKey: key(),
    });
    expect(tooLow.statusCode).toBe(400);
    expect(tooLow.body.error.message).toMatch(/ödənilmiş/i);
    const still = await prisma.delivery.findUniqueOrThrow({ where: { id } });
    expect(still.unitPrice.toFixed(2)).toBe('2.00');
    expect(still.totalAmount.toFixed(2)).toBe('20.00');
    expect(still.debtAmount.toFixed(2)).toBe('8.00');
    expect(still.status).toBe('PARTIAL');

    // 10 x 1.50 = 15.00 >= 12.00: allowed, debt recalculated.
    const lower = await changePrice(fx.worker!.token, id, {
      unitPrice: '1.50',
      reason: 'Güzəştli qiymət',
      idempotencyKey: key(),
    });
    expect(lower.statusCode).toBe(200);
    expect(lower.body.data).toMatchObject({
      unitPrice: 1.5,
      totalAmount: 15,
      paidAmount: 12,
      debtAmount: 3,
      status: 'PARTIAL',
    });

    // Pay the remaining 3.00, then a price raise moves status PAID -> PARTIAL.
    const settled = await makePayment(fx.worker!.token, id, '3.00');
    expect(settled.statusCode).toBe(201);
    detail = await api.get(`/api/v1/deliveries/${id}`).set(auth(fx.admin!.token));
    expect(detail.body.data.paidAmount).toBe(15);
    expect(detail.body.data.debtAmount).toBe(0);
    expect(detail.body.data.status).toBe('PAID');

    const raised = await changePrice(fx.worker!.token, id, {
      unitPrice: '2.00',
      reason: 'Qiymət artırıldı',
      idempotencyKey: key(),
    });
    expect(raised.statusCode).toBe(200);
    expect(raised.body.data).toMatchObject({
      unitPrice: 2,
      totalAmount: 20,
      paidAmount: 15,
      debtAmount: 5,
      status: 'PARTIAL',
    });

    // Now 5.00 total is below the 15.00 paid: rejected again.
    const tooLowAgain = await changePrice(fx.worker!.token, id, {
      unitPrice: '0.50',
      reason: 'Yenə aşağı',
      idempotencyKey: key(),
    });
    expect(tooLowAgain.statusCode).toBe(400);
    expect(await prisma.deliveryPriceHistory.count({ where: { deliveryId: id } })).toBe(3);
  });

  it('rejects price changes on a cancelled delivery and records none', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await recordDelivery(fx.worker!.token);
    await confirmDelivery(fx.worker!.token, delivery.id);
    const cancel = await api
      .post(`/api/v1/deliveries/${delivery.id}/cancel`)
      .set(auth(fx.admin!.token))
      .send({ reason: 'Səhv yazılmış çatdırılma' });
    expect(cancel.statusCode).toBe(200);

    const res = await changePrice(fx.worker!.token, delivery.id, {
      unitPrice: '5.00',
      reason: 'Ləğvdən sonra',
      idempotencyKey: key(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toMatch(/ləğv/i);
    expect(await prisma.deliveryPriceHistory.count()).toBe(0);
  });

  it('admin price edits require a reason too and admins can change any delivery price', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await recordDelivery(fx.worker!.token);
    await confirmDelivery(fx.worker!.token, delivery.id);

    const noReason = await api
      .patch(`/api/v1/deliveries/${delivery.id}`)
      .set(auth(fx.admin!.token))
      .send({ unitPrice: '6.00' });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.body.error.message).toMatch(/səbəbi/i);
    expect(await prisma.deliveryPriceHistory.count()).toBe(0);

    const adminDirect = await changePrice(fx.admin!.token, delivery.id, {
      unitPrice: '6.00',
      reason: 'Administrator qiyməti',
      idempotencyKey: key(),
    });
    expect(adminDirect.statusCode).toBe(200);
    expect(adminDirect.body.data.totalAmount).toBe(60);
    expect(adminDirect.body.meta.priceChange.changedById).toBe(fx.admin!.id);
    expect(adminDirect.body.meta.priceChange.changedByRole).toBe('ADMIN');

    const legacyPatch = await api
      .patch(`/api/v1/deliveries/${delivery.id}`)
      .set(auth(fx.admin!.token))
      .send({ unitPrice: '5.50', reason: 'Köhnə formadan düzəliş' });
    expect(legacyPatch.statusCode).toBe(200);
    expect(legacyPatch.body.data.totalAmount).toBe(55);

    const rows = await prisma.deliveryPriceHistory.findMany({
      where: { deliveryId: delivery.id },
      orderBy: { changedAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.oldPrice.toFixed(2), r.newPrice.toFixed(2), r.changedById])).toEqual([
      ['0.00', '6.00', fx.admin!.id],
      ['6.00', '5.50', fx.admin!.id],
    ]);
  });

  it('keeps delivery_price_history append-only at the database level', async () => {
    await stockIn(fx.admin!.token, 100);
    await issueStock(fx.admin!.token, fx.worker!.id, 50);
    const delivery = await recordDelivery(fx.worker!.token);
    await confirmDelivery(fx.worker!.token, delivery.id);
    const res = await changePrice(fx.worker!.token, delivery.id, {
      unitPrice: '3.00',
      reason: 'Trigger yoxlaması',
      idempotencyKey: key(),
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.deliveryPriceHistory.findFirstOrThrow({ where: { deliveryId: delivery.id } });

    await expect(
      prisma.deliveryPriceHistory.update({ where: { id: row.id }, data: { reason: 'Dəyişdirilmiş səbəb' } }),
    ).rejects.toThrow();
    await expect(prisma.deliveryPriceHistory.delete({ where: { id: row.id } })).rejects.toThrow();

    await expect(
      prisma.$executeRawUnsafe(`UPDATE delivery_price_history SET "newPrice" = 9.99 WHERE id = '${row.id}'`),
    ).rejects.toThrow();
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM delivery_price_history WHERE id = '${row.id}'`),
    ).rejects.toThrow();

    // Invalid rows are rejected by the check constraints as well.
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO delivery_price_history (id, "deliveryId", "oldPrice", "newPrice", reason, "changedById", "idempotencyKey")
         VALUES ('${key()}', '${delivery.id}', 3.00, 3.00, 'Eyni qiymət', '${fx.worker!.id}', '${key()}')`,
      ),
    ).rejects.toThrow();
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO delivery_price_history (id, "deliveryId", "oldPrice", "newPrice", reason, "changedById", "idempotencyKey")
         VALUES ('${key()}', '${delivery.id}', 3.00, 4.00, 'ab', '${fx.worker!.id}', '${key()}')`,
      ),
    ).rejects.toThrow();

    const stored = await prisma.deliveryPriceHistory.findUniqueOrThrow({ where: { id: row.id } });
    expect(stored.reason).toBe('Trigger yoxlaması');
    expect(stored.newPrice.toFixed(2)).toBe('3.00');
  });
});
