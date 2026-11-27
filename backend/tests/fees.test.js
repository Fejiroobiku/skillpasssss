// Assessment fees and sponsors: how assessors are paid (defence panel feedback, November 2026).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { api, login, mp4, pool, start, stop, upload } from './helpers.js';

const { retryFeePayouts } = await import('../src/lib/assessmentFees.js');
const t = {};

before(async () => {
  await start();
  t.admin = await login('admin@skillpass.ng');
  t.t1 = await login('babatunde@skillpass.ng');
  t.a3 = await login('kelechi@skillpass.ng');
  t.a2 = await login('emeka@skillpass.ng');
});
after(stop);

async function issue(apprenticeId, skillId) {
  const ch = await api('POST', '/api/evidence/challenges', { token: t.t1 });
  const up = await upload(t.t1, mp4(), { challengeCode: ch.body.code, durationSec: 20, caption: 'Live video', locationLabel: 'Agungi, Lekki' });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const rubric = (await api('GET', '/api/skills')).body.skills.find((s) => s.id === skillId).rubric;
  const r = await api('POST', '/api/credentials', { token: t.t1, body: { apprenticeId, skillId, evidenceIds: [up.body.evidence.id], criteriaMet: rubric, note: '' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.credential;
}
const fee = async (credentialId) => (await pool.query('SELECT * FROM assessment_fees WHERE credential_id = $1', [credentialId])).rows[0];
const budget = async () => (await pool.query(`SELECT budget FROM sponsors WHERE id = 'sp-demo-fund'`)).rows[0].budget;

describe('assessment fees: sponsor pays', () => {
  it('reserves the fee from the sponsor, pays the assessor when the credential is valid', async () => {
    const before = await budget();
    const c = await issue('a3', 'el-01');
    let f = await fee(c.id);
    assert.equal(f.payer, 'sponsor');
    assert.equal(f.status, 'held');
    assert.equal(f.amount, 3000);
    assert.equal(await budget(), before - 3000);

    const confirm = await api('POST', `/api/credentials/${c.id}/confirm`, { token: t.a3 });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
    assert.equal(confirm.body.credential.status, 'valid');
    f = await fee(c.id);
    assert.equal(f.status, 'released');
    assert.equal(f.payout_status, 'pending', 'waits until the assessor has a payout account');

    await pool.query(`INSERT INTO payout_accounts (user_id, bank_code, bank_name, account_number, account_name) VALUES ('t1', '058', 'GTBank', '0123456789', 'Babatunde Adeyemi') ON CONFLICT (user_id) DO NOTHING`);
    await retryFeePayouts();
    assert.equal((await fee(c.id)).payout_status, 'succeeded');

    const earnings = await api('GET', '/api/fees', { token: t.t1 });
    assert.equal(earnings.status, 200);
    assert.ok(earnings.body.totals.released >= 3000);
  });
});

describe('assessment fees: artisan pays', () => {
  before(async () => {
    const r = await api('PATCH', '/api/fees/sponsors/sp-demo-fund', { token: t.admin, body: { active: false } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  it('asks the artisan to pay before confirming, holds the money, then releases it to the assessor', async () => {
    const c = await issue('a3', 'el-03');
    let f = await fee(c.id);
    assert.equal(f.payer, 'artisan');
    assert.equal(f.status, 'owed');

    const blocked = await api('POST', `/api/credentials/${c.id}/confirm`, { token: t.a3 });
    assert.equal(blocked.status, 402);
    assert.match(blocked.body.error, /assessment fee/);

    const mine = await api('GET', '/api/fees', { token: t.a3 });
    assert.equal(mine.body.fees.find((x) => x.credentialId === c.id).status, 'owed');

    assert.equal((await api('POST', `/api/fees/${f.reference}/simulate`, { token: t.a2 })).status, 404, 'cannot pay someone else\'s fee');
    const checkout = await api('POST', `/api/fees/${f.reference}/checkout`, { token: t.a3 });
    assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
    assert.equal(checkout.body.amount, 3000);
    const notYet = await api('POST', `/api/fees/${f.reference}/confirm`, { token: t.a3 });
    assert.equal(notYet.status, 402, 'nothing is marked paid until the provider says so');

    const paid = await api('POST', `/api/fees/${f.reference}/simulate`, { token: t.a3 });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal(paid.body.fee.status, 'held');
    assert.equal((await api('POST', `/api/fees/${f.reference}/simulate`, { token: t.a3 })).body.fee.status, 'held', 'paying twice changes nothing');

    const ok = await api('POST', `/api/credentials/${c.id}/confirm`, { token: t.a3 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    f = await fee(c.id);
    assert.equal(f.status, 'released');
  });

  it('refunds a paid fee when the credential is revoked, and waives an unpaid one', async () => {
    const paidCred = await issue('a3', 'el-05');
    const f = await fee(paidCred.id);
    await api('POST', `/api/fees/${f.reference}/simulate`, { token: t.a3 });
    const rev = await api('POST', `/api/credentials/${paidCred.id}/revoke`, { token: t.admin, body: { reason: 'Evidence did not show the task' } });
    assert.equal(rev.status, 200, JSON.stringify(rev.body));
    const refunded = await fee(paidCred.id);
    assert.equal(refunded.status, 'refunded');
    assert.equal(refunded.payout_status, 'succeeded', 'the refund is sent to the artisan');

    const unpaid = await issue('a2', 'el-02');
    await api('POST', `/api/credentials/${unpaid.id}/revoke`, { token: t.admin, body: { reason: 'Issued to the wrong artisan' } });
    assert.equal((await fee(unpaid.id)).status, 'waived');
  });
});

describe('assessment fees: sponsor budget and settings', () => {
  it('gives the budget back to the sponsor when a sponsored credential is revoked', async () => {
    await api('PATCH', '/api/fees/sponsors/sp-demo-fund', { token: t.admin, body: { active: true } });
    const before = await budget();
    const c = await issue('a2', 'el-03');
    assert.equal(await budget(), before - 3000);
    await api('POST', `/api/credentials/${c.id}/revoke`, { token: t.admin, body: { reason: 'Co-worker did the task' } });
    assert.equal(await budget(), before);
    assert.equal((await fee(c.id)).status, 'refunded');
  });

  it('moves to the artisan when the sponsor has run out of budget', async () => {
    await pool.query(`UPDATE sponsors SET budget = 2999 WHERE id = 'sp-demo-fund'`);
    const c = await issue('a2', 'el-03');
    assert.equal((await fee(c.id)).payer, 'artisan');
  });

  it('lets only the administrator manage sponsors, with checked input', async () => {
    assert.equal((await api('GET', '/api/fees/sponsors', { token: t.t1 })).status, 403);
    assert.equal((await api('POST', '/api/fees/sponsors', { token: t.admin, body: { name: 'X', kind: 'ngo', budget: -1 } })).status, 400);
    assert.equal((await api('POST', '/api/fees/sponsors', { token: t.admin, body: { name: 'Lagos trade fund', kind: 'bank', budget: 1000 } })).status, 400);
    const ok = await api('POST', '/api/fees/sponsors', { token: t.admin, body: { name: 'Tailoring guild fund', kind: 'association', tradeId: 'tailoring', budget: 60000 } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const list = await api('GET', '/api/fees/sponsors', { token: t.admin });
    assert.ok(list.body.sponsors.some((s) => s.name === 'Tailoring guild fund' && s.tradeId === 'tailoring'));
  });

  it('charges nothing when the administrator sets the fee to 0', async () => {
    const r = await api('PATCH', '/api/admin/settings', { token: t.admin, body: { assessmentFee: 0 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.settings.assessmentFee, 0);
    const c = await issue('a1', 'el-04');
    assert.equal((await fee(c.id)).status, 'waived');
    assert.equal((await api('PATCH', '/api/admin/settings', { token: t.admin, body: { assessmentFee: -5 } })).status, 400);
  });
});
