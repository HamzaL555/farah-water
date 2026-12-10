import { describe, expect, it } from 'vitest';
import { api, fx, auth, issueStock, stockIn } from './setup';

/**
 * Orders are the admin's request list: where water is wanted, with a location.
 * A worker sees pending orders, and one tap turns an order into a normal
 * delivery (and, when stock allows, confirms it in the same request).
 */
const admin = () => fx.admin!.token;
const worker = () => fx.worker!.token;
const worker2 = () => fx.worker2!.token;

describe('orders', () => {
  it('lets the admin create a located order and refuses workers creating one', async () => {
    const denied = await api
      .post('/api/v1/orders')
      .set(auth(worker()))
      .send({ customerName: 'No', address: 'Bakı, Test 1', bottleCount: 1 });
    expect(denied.statusCode).toBe(403);

    const created = await api
      .post('/api/v1/orders')
      .set(auth(admin()))
      .send({
        destinationType: 'HOME',
        customerName: 'Order Home Customer',
        contactPhone: '+994557778899',
        address: 'Bakı, Sifariş küçəsi 5',
        latitude: 40.409264,
        longitude: 49.867092,
        waterType: 'SPRING',
        bottleCount: 2,
        note: 'Zəng edib gəlmək',
      });
    expect(created.statusCode).toBe(201);
    const order = created.body.data;
    expect(order.status).toBe('PENDING');
    expect(order.address).toBe('Bakı, Sifariş küçəsi 5');
    expect(order.latitude).toBeCloseTo(40.409264, 5);
    expect(order.waterType).toBe('SPRING');

    // Every worker sees pending work, so the nearest one can take it.
    for (const token of [worker(), worker2()]) {
      const list = await api.get('/api/v1/orders?pageSize=100').set(auth(token));
      expect(list.statusCode).toBe(200);
      const row = list.body.data.items.find((o: { id: string }) => o.id === order.id);
      expect(row).toBeTruthy();
      expect(row.address).toBe('Bakı, Sifariş küçəsi 5');
      expect(row.latitude).toBeCloseTo(40.409264, 5);
    }

    // Cancel requires the admin and leaves a reason behind.
    const workerCancel = await api
      .post(`/api/v1/orders/${order.id}/cancel`)
      .set(auth(worker()))
      .send({ reason: 'test' });
    expect(workerCancel.statusCode).toBe(403);

    const cancelled = await api
      .post(`/api/v1/orders/${order.id}/cancel`)
      .set(auth(admin()))
      .send({ reason: 'Müştəri imtina etdi' });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.body.data.status).toBe('CANCELLED');
    expect(cancelled.body.data.cancelReason).toBe('Müştəri imtina etdi');

    const fulfilCancelled = await api
      .post(`/api/v1/orders/${order.id}/fulfill`)
      .set(auth(worker()))
      .send({});
    expect(fulfilCancelled.statusCode).toBe(400);
  });

  it('turns a delivered order into a worker delivery and confirms the stock', async () => {
    await stockIn(worker(), 20, 'orders test 2 stock');
    await issueStock(worker(), fx.worker!.id, 10, 'orders test 2 issue');

    const created = await api
      .post('/api/v1/orders')
      .set(auth(admin()))
      .send({
        destinationType: 'HOME',
        customerName: 'Order Fulfil Customer',
        address: 'Bakı, Çatdırılma küçəsi 9',
        waterType: 'FILTERED',
        bottleCount: 2,
      });
    const orderId = created.body.data.id as string;

    const fulfilled = await api
      .post(`/api/v1/orders/${orderId}/fulfill`)
      .set(auth(worker()))
      .send({});
    expect(fulfilled.statusCode).toBe(200);
    expect(fulfilled.body.data.order.status).toBe('DELIVERED');
    expect(fulfilled.body.data.duplicate).toBe(false);
    expect(fulfilled.body.data.confirmed).toBe(true);
    expect(fulfilled.body.data.confirmError).toBeNull();
    const delivery = fulfilled.body.data.delivery;
    expect(delivery.workerId).toBe(fx.worker!.id);
    expect(delivery.bottleCount).toBe(2);
    expect(delivery.address).toBe('Bakı, Çatdırılma küçəsi 9');
    expect(fulfilled.body.data.order.deliveryId).toBe(delivery.id);

    // The worker sees it in their own delivery list, already confirmed.
    const mine = await api.get('/api/v1/deliveries?pageSize=100').set(auth(worker()));
    const row = mine.body.data.items.find((d: { id: string }) => d.id === delivery.id);
    expect(row).toBeTruthy();
    expect(row.isConfirmed).toBe(true);

    // Admin sees the order as delivered, with who did it.
    const adminList = await api.get('/api/v1/orders?pageSize=100').set(auth(admin()));
    const seen = adminList.body.data.items.find((o: { id: string }) => o.id === orderId);
    expect(seen.status).toBe('DELIVERED');
    expect(seen.deliveredByName).toBe('Test Worker');
    expect(seen.deliveryId).toBe(delivery.id);
    expect(seen.deliveryConfirmedAt).toBeTruthy();

    // A second tap by the same worker is idempotent, not a second delivery.
    const again = await api
      .post(`/api/v1/orders/${orderId}/fulfill`)
      .set(auth(worker()))
      .send({});
    expect(again.statusCode).toBe(200);
    expect(again.body.data.duplicate).toBe(true);
    expect(again.body.data.delivery.id).toBe(delivery.id);

    // Once claimed, another worker cannot also deliver it.
    const stolen = await api
      .post(`/api/v1/orders/${orderId}/fulfill`)
      .set(auth(worker2()))
      .send({});
    expect(stolen.statusCode).toBe(400);
  });

  it('carries a company office location through the order into the delivery', async () => {
    const company = await api
      .post('/api/v1/companies')
      .set(auth(admin()))
      .send({ name: 'Order Co ' + Math.random().toString(16).slice(2) });
    const office = await api
      .post(`/api/v1/companies/${company.body.data.id}/offices`)
      .set(auth(admin()))
      .send({
        name: 'Baş ofis',
        address: 'Bakı, Ofis küçəsi 3',
        latitude: 40.4011,
        longitude: 49.9111,
      });

    const created = await api
      .post('/api/v1/orders')
      .set(auth(admin()))
      .send({
        destinationType: 'COMPANY',
        companyId: company.body.data.id,
        officeId: office.body.data.id,
        waterType: 'FILTERED',
        bottleCount: 1,
      });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.officeName).toBe('Baş ofis');
    expect(created.body.data.officeAddress).toBe('Bakı, Ofis küçəsi 3');

    const workerView = await api.get('/api/v1/orders?pageSize=100').set(auth(worker()));
    const row = workerView.body.data.items.find((o: { id: string }) => o.id === created.body.data.id);
    expect(row.officeLatitude).toBeCloseTo(40.4011, 5);

    await stockIn(worker(), 10, 'orders test 3 stock');
    await issueStock(worker(), fx.worker!.id, 5, 'orders test 3 issue');
    const fulfilled = await api
      .post(`/api/v1/orders/${created.body.data.id}/fulfill`)
      .set(auth(worker()))
      .send({});
    expect(fulfilled.statusCode).toBe(200);
    expect(fulfilled.body.data.confirmed).toBe(true);
    expect(fulfilled.body.data.delivery.destinationType).toBe('COMPANY');
    expect(fulfilled.body.data.delivery.officeName).toBe('Baş ofis');
    expect(fulfilled.body.data.delivery.officeAddress).toBe('Bakı, Ofis küçəsi 3');
  });

  it('keeps the delivery record even when the worker has no stock to confirm', async () => {
    const created = await api
      .post('/api/v1/orders')
      .set(auth(admin()))
      .send({
        destinationType: 'HOME',
        customerName: 'No Stock Customer',
        address: 'Bakı, Stoksuz küçəsi 1',
        waterType: 'FILTERED',
        bottleCount: 1,
      });

    const fulfilled = await api
      .post(`/api/v1/orders/${created.body.data.id}/fulfill`)
      .set(auth(worker2()))
      .send({});
    expect(fulfilled.statusCode).toBe(200);
    expect(fulfilled.body.data.confirmed).toBe(false);
    expect(fulfilled.body.data.confirmError).toBeTruthy();
    expect(fulfilled.body.data.order.status).toBe('DELIVERED');
    expect(fulfilled.body.data.delivery.id).toBeTruthy();

    const detail = await api
      .get(`/api/v1/deliveries/${fulfilled.body.data.delivery.id}`)
      .set(auth(worker2()));
    expect(detail.statusCode).toBe(200);
    expect(detail.body.data.isConfirmed).toBe(false);
  });
});
