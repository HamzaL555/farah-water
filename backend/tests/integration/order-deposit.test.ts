import { describe, expect, it } from 'vitest';
import { api, fx, auth, key, stockIn, issueStock, makeCustomer } from './setup';

/**
 * "Sifariş zamanı depozitdən istifadə": the admin ticks useDeposit when
 * creating a home order for a saved customer. When the order is delivered and
 * its stock confirmed, the deposit settles as much of the delivery as it can
 * (same water type only), the remainder stays normal debt, and the deposit
 * ledger records DEPOSIT_USE. Everything is idempotent and never negative.
 */
const admin = () => fx.admin!.token;
const worker = () => fx.worker!.token;

const setPrice = (waterType: 'FILTERED' | 'SPRING', price: string) =>
  api.put(`/api/v1/prices/${waterType}`).set(auth(admin())).send({ price });

const addDeposit = (customerId: string, body: Record<string, unknown>) =>
  api
    .post('/api/v1/deposits')
    .set(auth(admin()))
    .send({ note: 'Test depozit səbəbi', idempotencyKey: key('dep'), customerId, type: 'DEPOSIT_IN', waterType: 'FILTERED', ...body });

const depositSummary = (customerId: string) =>
  api.get(`/api/v1/deposits/summary/${customerId}`).set(auth(admin()));

const createOrder = (body: Record<string, unknown>) =>
  api
    .post('/api/v1/orders')
    .set(auth(admin()))
    .send({
      destinationType: 'HOME',
      customerName: 'Depozitli Müştəri',
      address: 'Bakı, Depozit küçəsi 7',
      waterType: 'FILTERED',
      bottleCount: 4,
      ...body,
    });

const fulfil = (orderId: string) =>
  api.post(`/api/v1/orders/${orderId}/fulfill`).set(auth(worker())).send({});

describe('order paid from customer deposit', () => {
  it('applies the deposit to the delivery, records DEPOSIT_USE and never double-applies', async () => {
    await setPrice('FILTERED', '2.00');
    const customer = await makeCustomer(worker(), 'Depozit Müştəri A', 'Bakı, Depozit küçəsi 1');
    const deposit = await addDeposit(customer.id, { amount: '12.00', bottleCount: 2 });
    expect(deposit.statusCode).toBe(201);

    await stockIn(worker(), 20, 'order deposit stock');
    await issueStock(worker(), fx.worker!.id, 10, 'order deposit issue');

    const created = await createOrder({
      customerId: customer.id,
      customerName: customer.name,
      address: customer.address,
      bottleCount: 4,
      useDeposit: true,
    });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.useDeposit).toBe(true);
    expect(created.body.data.depositApplied).toBe(0);

    const done = await fulfil(created.body.data.id);
    expect(done.statusCode).toBe(200);
    expect(done.body.data.confirmed).toBe(true);
    expect(done.body.data.depositApplied).toBe(8);
    expect(done.body.data.order.useDeposit).toBe(true);
    expect(done.body.data.order.depositApplied).toBe(8);

    const deliveryId = done.body.data.delivery.id as string;
    const delivery = await api.get(`/api/v1/deliveries/${deliveryId}`).set(auth(admin()));
    expect(delivery.body.data.totalAmount).toBe(8);
    expect(delivery.body.data.paidAmount).toBe(8);
    expect(delivery.body.data.debtAmount).toBe(0);
    expect(delivery.body.data.status).toBe('PAID');
    expect(delivery.body.data.payments).toHaveLength(1);
    expect(delivery.body.data.payments[0].method).toBe('DEPOSIT');
    expect(delivery.body.data.payments[0].amount).toBe(8);

    // 12 - 8 = 4 AZN left; bottles untouched.
    const summary = await depositSummary(customer.id);
    expect(summary.body.data.balance).toBe(4);
    expect(summary.body.data.bottleBalance).toBe(2);

    const ledger = await api
      .get(`/api/v1/deposits?customerId=${customer.id}&pageSize=100`)
      .set(auth(admin()));
    const useRow = ledger.body.data.items.find((d: { type: string }) => d.type === 'DEPOSIT_USE');
    expect(useRow).toBeTruthy();
    expect(useRow.amount).toBe(-8);
    expect(useRow.bottleCount).toBe(0);
    expect(useRow.balanceAfter).toBe(4);
    expect(useRow.waterType).toBe('FILTERED');

    // Replaying "Çatdırdım" must not take another 8 AZN.
    const again = await fulfil(created.body.data.id);
    expect(again.statusCode).toBe(200);
    expect(again.body.data.duplicate).toBe(true);
    const summary2 = await depositSummary(customer.id);
    expect(summary2.body.data.balance).toBe(4);
    const ledger2 = await api
      .get(`/api/v1/deposits?customerId=${customer.id}&pageSize=100`)
      .set(auth(admin()));
    expect(ledger2.body.data.items.filter((d: { type: string }) => d.type === 'DEPOSIT_USE')).toHaveLength(1);

    // Voiding the deposit payment puts the 8 AZN back into the deposit and the
    // debt back onto the delivery.
    const paymentId = delivery.body.data.payments[0].id as string;
    const voided = await api
      .post(`/api/v1/payments/${paymentId}/void`)
      .set(auth(admin()))
      .send({ reason: 'Test ləğvi' });
    expect(voided.statusCode).toBe(200);
    expect(voided.body.data.id).toBe(paymentId);
    const afterVoid = await api.get(`/api/v1/deliveries/${deliveryId}`).set(auth(admin()));
    expect(afterVoid.body.data.paidAmount).toBe(0);
    expect(afterVoid.body.data.debtAmount).toBe(8);
    expect(afterVoid.body.data.status).toBe('UNPAID');

    const summary3 = await depositSummary(customer.id);
    expect(summary3.body.data.balance).toBe(12);
    const ledger3 = await api
      .get(`/api/v1/deposits?customerId=${customer.id}&pageSize=100`)
      .set(auth(admin()));
    const restore = ledger3.body.data.items.find((d: { type: string }) => d.type === 'ADJUSTMENT');
    expect(restore).toBeTruthy();
    expect(restore.amount).toBe(8);
    expect(restore.note).toMatch(/Ödəniş ləğv edildi/);
  });

  it('leaves the unpaid remainder as normal debt when the deposit is not enough', async () => {
    await setPrice('FILTERED', '2.00');
    const customer = await makeCustomer(worker(), 'Depozit Müştəri B', 'Bakı, Depozit küçəsi 2');
    await addDeposit(customer.id, { amount: '6.00', bottleCount: 0 });
    await stockIn(worker(), 10, 'partial deposit stock');
    await issueStock(worker(), fx.worker!.id, 5, 'partial deposit issue');

    const created = await createOrder({
      customerId: customer.id,
      customerName: customer.name,
      address: customer.address,
      bottleCount: 5,
      useDeposit: true,
    });
    const done = await fulfil(created.body.data.id);
    expect(done.statusCode).toBe(200);
    expect(done.body.data.depositApplied).toBe(6);

    const delivery = await api.get(`/api/v1/deliveries/${done.body.data.delivery.id}`).set(auth(admin()));
    expect(delivery.body.data.totalAmount).toBe(10);
    expect(delivery.body.data.paidAmount).toBe(6);
    expect(delivery.body.data.debtAmount).toBe(4);
    expect(delivery.body.data.status).toBe('PARTIAL');

    const summary = await depositSummary(customer.id);
    expect(summary.body.data.balance).toBe(0);

    // Admin records the remaining cash; the zero deposit is never touched again.
    const pay = await api
      .post('/api/v1/payments')
      .set(auth(admin()))
      .send({
        idempotencyKey: key('pay'),
        deliveryId: done.body.data.delivery.id,
        amount: '4.00',
        method: 'CASH',
      });
    expect(pay.statusCode).toBe(201);
    const paid = await api.get(`/api/v1/deliveries/${done.body.data.delivery.id}`).set(auth(admin()));
    expect(paid.body.data.status).toBe('PAID');
    expect(paid.body.data.debtAmount).toBe(0);
    const summary2 = await depositSummary(customer.id);
    expect(summary2.body.data.balance).toBe(0);
  });

  it('uses only the same water type deposit and validates useDeposit', async () => {
    await setPrice('SPRING', '2.00');
    const customer = await makeCustomer(worker(), 'Depozit Müştəri C', 'Bakı, Depozit küçəsi 3');
    await addDeposit(customer.id, { amount: '10.00', bottleCount: 1, waterType: 'FILTERED' });
    await stockIn(worker(), 10, 'water split stock');
    await issueStock(worker(), fx.worker!.id, 5, 'water split issue');

    // No SPRING deposit -> nothing is applied; FILTERED money stays untouched.
    const created = await createOrder({
      customerId: customer.id,
      customerName: customer.name,
      address: customer.address,
      waterType: 'SPRING',
      bottleCount: 2,
      useDeposit: true,
    });
    const done = await fulfil(created.body.data.id);
    expect(done.statusCode).toBe(200);
    expect(done.body.data.depositApplied).toBe(0);
    const delivery = await api.get(`/api/v1/deliveries/${done.body.data.delivery.id}`).set(auth(admin()));
    expect(delivery.body.data.paidAmount).toBe(0);
    expect(delivery.body.data.debtAmount).toBe(4);
    expect(delivery.body.data.payments).toHaveLength(0);

    const summary = await depositSummary(customer.id);
    expect(summary.body.data.balance).toBe(10);
    expect(summary.body.data.byType.FILTERED.balance).toBe(10);

    // A company order or a free-typed customer has no deposit to use.
    const noCustomer = await createOrder({
      customerId: undefined,
      customerName: 'Depozitsiz Müştəri',
      useDeposit: true,
    });
    expect(noCustomer.statusCode).toBe(400);

    const company = await api
      .post('/api/v1/companies')
      .set(auth(admin()))
      .send({ name: 'Depozit Co ' + Math.random().toString(16).slice(2) });
    const office = await api
      .post(`/api/v1/companies/${company.body.data.id}/offices`)
      .set(auth(admin()))
      .send({ name: 'Baş ofis', address: 'Bakı, Ofis 1' });
    const companyOrder = await createOrder({
      destinationType: 'COMPANY',
      companyId: company.body.data.id,
      officeId: office.body.data.id,
      customerId: undefined,
      address: undefined,
      useDeposit: true,
    });
    expect(companyOrder.statusCode).toBe(400);
  });

  it('waits for stock confirmation and applies the deposit when the delivery is later confirmed', async () => {
    await setPrice('FILTERED', '2.00');
    const customer = await makeCustomer(worker(), 'Depozit Müştəri D', 'Bakı, Depozit küçəsi 4');
    await addDeposit(customer.id, { amount: '10.00', bottleCount: 0 });

    // No stock issued yet: fulfilment succeeds but cannot confirm.
    const created = await createOrder({
      customerId: customer.id,
      customerName: customer.name,
      address: customer.address,
      bottleCount: 2,
      useDeposit: true,
    });
    const done = await fulfil(created.body.data.id);
    expect(done.statusCode).toBe(200);
    expect(done.body.data.confirmed).toBe(false);
    expect(done.body.data.depositApplied).toBe(0);

    // Deposit is not touched while the delivery's stock is unconfirmed.
    const summary = await depositSummary(customer.id);
    expect(summary.body.data.balance).toBe(10);
    const deliveryId = done.body.data.delivery.id as string;
    const pending = await api.get(`/api/v1/deliveries/${deliveryId}`).set(auth(admin()));
    expect(pending.body.data.payments).toHaveLength(0);
    expect(pending.body.data.debtAmount).toBe(4);

    // Stock arrives and the delivery is confirmed -> deposit is applied now.
    await stockIn(worker(), 10, 'late stock inbound');
    await issueStock(worker(), fx.worker!.id, 4, 'late stock issue');
    const confirmed = await api
      .post(`/api/v1/deliveries/${deliveryId}/confirm`)
      .set(auth(worker()))
      .send({ note: 'stok gəldi' });
    expect(confirmed.statusCode).toBe(200);

    const after = await api.get(`/api/v1/deliveries/${deliveryId}`).set(auth(admin()));
    expect(after.body.data.paidAmount).toBe(4);
    expect(after.body.data.debtAmount).toBe(0);
    expect(after.body.data.status).toBe('PAID');
    expect(after.body.data.payments).toHaveLength(1);
    expect(after.body.data.payments[0].method).toBe('DEPOSIT');

    const summary2 = await depositSummary(customer.id);
    expect(summary2.body.data.balance).toBe(6);

    const orders = await api.get('/api/v1/orders?pageSize=100').set(auth(admin()));
    const row = orders.body.data.items.find((o: { id: string }) => o.id === created.body.data.id);
    expect(row.depositApplied).toBe(4);

    // Confirming again must not apply a second time.
    await api.post(`/api/v1/deliveries/${deliveryId}/confirm`).set(auth(worker())).send({});
    const summary3 = await depositSummary(customer.id);
    expect(summary3.body.data.balance).toBe(6);
  });

  it('does not apply anything when the admin did not ask to use the deposit', async () => {
    await setPrice('FILTERED', '2.00');
    const customer = await makeCustomer(worker(), 'Depozit Müştəri E', 'Bakı, Depozit küçəsi 5');
    await addDeposit(customer.id, { amount: '10.00', bottleCount: 0 });
    await stockIn(worker(), 10, 'no-use stock');
    await issueStock(worker(), fx.worker!.id, 5, 'no-use issue');

    const created = await createOrder({
      customerId: customer.id,
      customerName: customer.name,
      address: customer.address,
      bottleCount: 2,
    });
    expect(created.body.data.useDeposit).toBe(false);
    const done = await fulfil(created.body.data.id);
    expect(done.body.data.depositApplied).toBe(0);

    const delivery = await api.get(`/api/v1/deliveries/${done.body.data.delivery.id}`).set(auth(admin()));
    expect(delivery.body.data.paidAmount).toBe(0);
    expect(delivery.body.data.debtAmount).toBe(4);
    const summary = await depositSummary(customer.id);
    expect(summary.body.data.balance).toBe(10);
  });
});
