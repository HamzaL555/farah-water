import { describe, expect, it } from 'vitest';
import { api, fx, auth } from './setup';

/**
 * Admin-recorded deliveries are assigned to a worker, and only that worker
 * sees them. This is what makes "where do I take this?" answerable from the
 * worker's own panel instead of a phone call.
 */
const admin = () => fx.admin!.token;
const worker = () => fx.worker!.token;
const worker2 = () => fx.worker2!.token;
const key = (p: string) => `${p}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

async function createCompanyWithOffice() {
  const company = await api
    .post('/api/v1/companies')
    .set(auth(admin()))
    .send({ name: 'Assign Co ' + Math.random().toString(16).slice(2) });
  expect(company.statusCode).toBe(201);
  const office = await api
    .post(`/api/v1/companies/${company.body.data.id}/offices`)
    .set(auth(admin()))
    .send({
      name: 'Baş ofis',
      address: 'Bakı, Nizami küçəsi 100',
      latitude: 40.377112,
      longitude: 49.844321,
    });
  expect(office.statusCode).toBe(201);
  return {
    companyId: company.body.data.id as string,
    officeId: office.body.data.id as string,
  };
}

describe('admin assigns a delivery to a worker', () => {
  it('puts the delivery in the chosen worker list and detail, and nobody else', async () => {
    const created = await api
      .post('/api/v1/deliveries')
      .set(auth(admin()))
      .send({
        idempotencyKey: key('assign-home'),
        destinationType: 'HOME',
        customerName: 'Assignment Test',
        address: 'Bakı, Test küçəsi 7',
        contactPhone: '+994501112233',
        waterType: 'FILTERED',
        bottleCount: 2,
        workerId: fx.worker!.id,
      });
    expect(created.statusCode).toBe(201);
    const id = created.body.data.id as string;
    expect(created.body.data.workerId).toBe(fx.worker!.id);

    const mine = await api.get('/api/v1/deliveries?pageSize=100').set(auth(worker()));
    const found = mine.body.data.items.find((d: { id: string }) => d.id === id);
    expect(found).toBeTruthy();
    // The worker can read the address that tells them where to go.
    expect(found.address).toBe('Bakı, Test küçəsi 7');
    expect(found.contactPhone).toBe('+994501112233');

    const detail = await api.get(`/api/v1/deliveries/${id}`).set(auth(worker()));
    expect(detail.statusCode).toBe(200);
    expect(detail.body.data.address).toBe('Bakı, Test küçəsi 7');

    const otherDetail = await api.get(`/api/v1/deliveries/${id}`).set(auth(worker2()));
    expect(otherDetail.statusCode).toBe(403);

    const otherList = await api.get('/api/v1/deliveries?pageSize=100').set(auth(worker2()));
    expect(otherList.body.data.items.find((d: { id: string }) => d.id === id)).toBeFalsy();
  });

  it('never lets a worker assign a delivery to somebody else', async () => {
    const created = await api
      .post('/api/v1/deliveries')
      .set(auth(worker()))
      .send({
        idempotencyKey: key('assign-self'),
        destinationType: 'HOME',
        customerName: 'Self Assign Test',
        address: 'Bakı, Öz küçəsi 3',
        waterType: 'SPRING',
        bottleCount: 1,
        workerId: fx.worker2!.id,
      });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.workerId).toBe(fx.worker!.id);
    expect(created.body.data.workerId).not.toBe(fx.worker2!.id);
  });

  it('carries the branch address and pin into the worker view', async () => {
    const { companyId, officeId } = await createCompanyWithOffice();
    const created = await api
      .post('/api/v1/deliveries')
      .set(auth(admin()))
      .send({
        idempotencyKey: key('assign-company'),
        destinationType: 'COMPANY',
        companyId,
        officeId,
        waterType: 'FILTERED',
        bottleCount: 3,
        workerId: fx.worker!.id,
      });
    expect(created.statusCode).toBe(201);
    const id = created.body.data.id as string;

    const detail = await api.get(`/api/v1/deliveries/${id}`).set(auth(worker()));
    expect(detail.statusCode).toBe(200);
    expect(detail.body.data.officeName).toBe('Baş ofis');
    expect(detail.body.data.officeAddress).toBe('Bakı, Nizami küçəsi 100');
    expect(detail.body.data.officeLatitude).toBeCloseTo(40.377112, 5);
    expect(detail.body.data.officeLongitude).toBeCloseTo(49.844321, 5);
  });
});
