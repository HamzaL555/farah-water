import { describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { api, prisma, fx, auth, key, makeCustomer } from './setup';

const admin = () => fx.admin!.token;
const worker = () => fx.worker!.token;

const uniqueName = (prefix: string) =>
  `${prefix}${Math.random().toString(36).slice(2, 8)}`;

async function createWorkerViaAdmin(initialPassword: string) {
  const username = uniqueName('pw');
  const res = await api
    .post('/api/v1/users')
    .set(auth(admin()))
    .send({
      fullName: 'Password Test Worker',
      username,
      password: initialPassword,
      workerType: 'REGULAR',
    });
  expect(res.statusCode).toBe(201);
  return { id: res.body.data.user.id as string, username };
}

describe('worker password management', () => {
  it('lets a worker confirm the current password and set a bcrypt-hashed new one', async () => {
    const created = await createWorkerViaAdmin('StartPass1!');
    const login = await api
      .post('/api/v1/auth/login')
      .send({ identifier: created.username, password: 'StartPass1!' });
    expect(login.statusCode).toBe(200);
    const token = login.body.data.tokens.accessToken as string;
    const refresh = login.body.data.tokens.refreshToken as string;

    const wrongCurrent = await api
      .post('/api/v1/auth/change-password')
      .set(auth(token))
      .send({ currentPassword: 'WrongPass1!', newPassword: 'NewPass2!' });
    expect(wrongCurrent.statusCode).toBe(400);

    const changed = await api
      .post('/api/v1/auth/change-password')
      .set(auth(token))
      .send({ currentPassword: 'StartPass1!', newPassword: 'NewPass2!' });
    expect(changed.statusCode).toBe(200);

    expect((await api.post('/api/v1/auth/refresh').send({ refreshToken: refresh })).statusCode).toBe(401);
    expect(
      (await api.post('/api/v1/auth/login').send({ identifier: created.username, password: 'StartPass1!' }))
        .statusCode,
    ).toBe(401);
    expect(
      (await api.post('/api/v1/auth/login').send({ identifier: created.username, password: 'NewPass2!' }))
        .statusCode,
    ).toBe(200);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.passwordHash).not.toContain('NewPass2!');
    expect(row.passwordHash.startsWith('$2')).toBe(true);
    expect(await bcrypt.compare('NewPass2!', row.passwordHash)).toBe(true);
  });

  it('lets an admin set a chosen new password for a worker and revokes old sessions', async () => {
    const created = await createWorkerViaAdmin('OldPass1!');
    const login = await api
      .post('/api/v1/auth/login')
      .send({ identifier: created.username, password: 'OldPass1!' });
    const oldToken = login.body.data.tokens.accessToken as string;
    const oldRefresh = login.body.data.tokens.refreshToken as string;

    const workerTry = await api
      .post(`/api/v1/users/${created.id}/reset-password`)
      .set(auth(oldToken))
      .send({ newPassword: 'NopePass1!' });
    expect(workerTry.statusCode).toBe(403);

    const weak = await api
      .post(`/api/v1/users/${created.id}/reset-password`)
      .set(auth(admin()))
      .send({ newPassword: 'weak' });
    expect(weak.statusCode).toBe(422);

    const reset = await api
      .post(`/api/v1/users/${created.id}/reset-password`)
      .set(auth(admin()))
      .send({ newPassword: 'AdminSet3!' });
    expect(reset.statusCode).toBe(200);
    expect(reset.body.data.temporaryPassword).toBeUndefined();
    expect(reset.body.data.mustChangePassword).toBe(false);

    expect((await api.post('/api/v1/auth/refresh').send({ refreshToken: oldRefresh })).statusCode).toBe(401);
    expect(
      (await api.post('/api/v1/auth/login').send({ identifier: created.username, password: 'OldPass1!' }))
        .statusCode,
    ).toBe(401);
    const newLogin = await api
      .post('/api/v1/auth/login')
      .send({ identifier: created.username, password: 'AdminSet3!' });
    expect(newLogin.statusCode).toBe(200);
    expect(newLogin.body.data.user.mustChangePassword).toBe(false);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.passwordHash).not.toContain('AdminSet3!');
    expect(await bcrypt.compare('AdminSet3!', row.passwordHash)).toBe(true);
  });

  it('generates a temporary password when the admin leaves the field empty', async () => {
    const created = await createWorkerViaAdmin('OldPass1!');
    const reset = await api
      .post(`/api/v1/users/${created.id}/reset-password`)
      .set(auth(admin()))
      .send({});
    expect(reset.statusCode).toBe(200);
    expect(reset.body.data.temporaryPassword).toEqual(expect.any(String));
    expect(reset.body.data.mustChangePassword).toBe(true);

    const login = await api
      .post('/api/v1/auth/login')
      .send({ identifier: created.username, password: reset.body.data.temporaryPassword });
    expect(login.statusCode).toBe(200);
    expect(login.body.data.user.mustChangePassword).toBe(true);
  });
});

describe('deposit reason, history and worker read-only access', () => {
  const addDeposit = (body: Record<string, unknown>) =>
    api
      .post('/api/v1/deposits')
      .set(auth(admin()))
      .send({ idempotencyKey: key(), ...body });

  it('requires a reason and keeps amount, time and reason in history', async () => {
    const customer = await makeCustomer(worker(), 'Depozit Tarix Müştəri', 'Bakı, Tarix küçəsi 1');

    const missing = await addDeposit({
      customerId: customer.id,
      type: 'DEPOSIT_IN',
      amount: '25.00',
      bottleCount: 2,
    });
    expect(missing.statusCode).toBe(422);

    const short = await addDeposit({
      customerId: customer.id,
      type: 'DEPOSIT_IN',
      amount: '25.00',
      bottleCount: 2,
      note: 'ab',
    });
    expect(short.statusCode).toBe(422);

    const created = await addDeposit({
      customerId: customer.id,
      type: 'DEPOSIT_IN',
      amount: '25.00',
      bottleCount: 2,
      note: 'Müştəri ilkin depozit verdi',
    });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.deposit.note).toBe('Müştəri ilkin depozit verdi');
    expect(created.body.data.deposit.amount).toBe(25);
    expect(created.body.data.deposit.occurredAt).toEqual(expect.any(String));

    const refund = await addDeposit({
      customerId: customer.id,
      type: 'DEPOSIT_OUT',
      amount: '10.00',
      bottleCount: 1,
      note: 'Bir bidon geri qaytarıldı',
    });
    expect(refund.statusCode).toBe(201);
    expect(refund.body.data.balance).toBe(15);

    const history = await api.get(`/api/v1/deposits?customerId=${customer.id}&pageSize=50`).set(auth(admin()));
    expect(history.statusCode).toBe(200);
    expect(history.body.data.items).toHaveLength(2);
    for (const row of history.body.data.items) {
      expect(row.note.length).toBeGreaterThanOrEqual(3);
      expect(row.occurredAt).toEqual(expect.any(String));
      expect(typeof row.amount).toBe('number');
    }
    expect(history.body.data.items.map((r: { note: string }) => r.note)).toEqual(
      expect.arrayContaining(['Müştəri ilkin depozit verdi', 'Bir bidon geri qaytarıldı']),
    );
  });

  it('lets a worker view deposit amounts and history but never change them', async () => {
    const customer = await makeCustomer(worker(), 'Depozit Oxuyan Müştəri', 'Bakı, Oxu küçəsi 2');
    const created = await addDeposit({
      customerId: customer.id,
      type: 'DEPOSIT_IN',
      amount: '20.00',
      bottleCount: 2,
      note: 'Admin tərəfindən qəbul edildi',
    });
    expect(created.statusCode).toBe(201);

    const list = await api.get(`/api/v1/deposits?customerId=${customer.id}&pageSize=50`).set(auth(worker()));
    expect(list.statusCode).toBe(200);
    expect(list.body.data.items[0].note).toBe('Admin tərəfindən qəbul edildi');
    expect(list.body.data.totals.amount).toBe(20);

    const summary = await api.get(`/api/v1/deposits/summary/${customer.id}`).set(auth(worker()));
    expect(summary.statusCode).toBe(200);
    expect(summary.body.data.balance).toBe(20);

    const detail = await api.get(`/api/v1/customers/${customer.id}`).set(auth(worker()));
    expect(detail.statusCode).toBe(200);
    expect(detail.body.data.depositBalance).toBe(20);
    expect(detail.body.data.depositByType.FILTERED.balance).toBe(20);
    expect(detail.body.data.deposits).toHaveLength(1);
    expect(detail.body.data.deposits[0].note).toBe('Admin tərəfindən qəbul edildi');

    const customers = await api.get('/api/v1/customers?search=Depozit Oxuyan').set(auth(worker()));
    expect(customers.statusCode).toBe(200);
    expect(customers.body.data.items[0].depositBalance).toBe(20);

    const workerCreate = await api
      .post('/api/v1/deposits')
      .set(auth(worker()))
      .send({
        idempotencyKey: key(),
        customerId: customer.id,
        type: 'DEPOSIT_OUT',
        amount: '5.00',
        bottleCount: 0,
        note: 'İşçi azaltmağa çalışır',
      });
    expect(workerCreate.statusCode).toBe(403);

    const workerPrice = await api
      .put('/api/v1/deposits/settings')
      .set(auth(worker()))
      .send({ FILTERED: '5', SPRING: '5' });
    expect(workerPrice.statusCode).toBe(403);

    const workerSettings = await api.get('/api/v1/deposits/settings').set(auth(worker()));
    expect(workerSettings.statusCode).toBe(403);

    const after = await api.get(`/api/v1/deposits/summary/${customer.id}`).set(auth(worker()));
    expect(after.body.data.balance).toBe(20);
  });
});
