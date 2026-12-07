import { describe, expect, it } from 'vitest';
import { api, fx, auth } from './setup';

/**
 * Company branches carry their own address and optional pin. The pin is what
 * the Google Maps button follows, so it must be validated, returned as a
 * number, and editable only by an administrator.
 */
const admin = () => fx.admin!.token;
const worker = () => fx.worker!.token;

async function createCompany(name: string) {
  const res = await api.post('/api/v1/companies').set(auth(admin())).send({ name });
  expect(res.statusCode).toBe(201);
  return res.body.data.id as string;
}

describe('company branch maps', () => {
  it('stores an address and pin and returns them as numbers', async () => {
    const companyId = await createCompany('Evrascon Test');
    const created = await api
      .post(`/api/v1/companies/${companyId}/offices`)
      .set(auth(admin()))
      .send({
        name: 'Qurd Qapısı',
        address: 'Bakı, Qurd Qapısı qəsəbəsi',
        latitude: 40.404321,
        longitude: 49.930123,
      });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.latitude).toBeCloseTo(40.404321, 5);
    expect(created.body.data.longitude).toBeCloseTo(49.930123, 5);
    expect(created.body.data.address).toBe('Bakı, Qurd Qapısı qəsəbəsi');

    const list = await api.get('/api/v1/companies?all=1').set(auth(admin()));
    const company = list.body.data.find((c: { id: string }) => c.id === companyId);
    expect(company.offices[0].name).toBe('Qurd Qapısı');
    expect(company.offices[0].latitude).toBeCloseTo(40.404321, 5);
  });

  it('lets an admin move the pin but refuses a worker', async () => {
    const companyId = await createCompany('Evrascon Pin');
    const created = await api
      .post(`/api/v1/companies/${companyId}/offices`)
      .set(auth(admin()))
      .send({ name: 'Şıxov' });
    const officeId = created.body.data.id as string;
    expect(created.body.data.latitude).toBeNull();

    const workerTry = await api
      .patch(`/api/v1/companies/${companyId}/offices/${officeId}`)
      .set(auth(worker()))
      .send({ latitude: 40.5, longitude: 49.9 });
    expect(workerTry.statusCode).toBe(403);

    const adminTry = await api
      .patch(`/api/v1/companies/${companyId}/offices/${officeId}`)
      .set(auth(admin()))
      .send({ latitude: 40.512345, longitude: 49.912345 });
    expect(adminTry.statusCode).toBe(200);
    expect(adminTry.body.data.latitude).toBeCloseTo(40.512345, 5);
  });

  it('refuses an impossible pin and an unknown office', async () => {
    const companyId = await createCompany('Evrascon Səhv');
    const bad = await api
      .post(`/api/v1/companies/${companyId}/offices`)
      .set(auth(admin()))
      .send({ name: 'Yanlış pin', latitude: 999, longitude: 49 });
    expect(bad.statusCode).toBe(422);

    const missing = await api
      .patch(`/api/v1/companies/${companyId}/offices/00000000-0000-4000-8000-000000000000`)
      .set(auth(admin()))
      .send({ address: 'Bakı' });
    expect(missing.statusCode).toBe(404);
  });
});
