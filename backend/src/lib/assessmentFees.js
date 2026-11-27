import { pool } from '../db.js';
import { getSettings, logAudit, notify, notifyAdmins, SYSTEM } from './audit.js';
import { naira } from './escrow.js';
import { uid } from './ids.js';
import { paymentGateway, paymentReference } from './payments.js';

/**
 * Assessment fees: how an assessor is paid for assessing an artisan (defence panel feedback, November 2026).
 *
 *   1. When an assessor issues a credential, a fee is created at the amount set by the administrator (settings).
 *   2. If an active sponsor covers the artisan's trade and has budget left, the fee is reserved from that budget
 *      ("held") and the artisan pays nothing. Otherwise the artisan owes the fee.
 *   3. The artisan pays an owed fee before confirming the credential. The money is held, like job escrow.
 *   4. When the credential becomes valid, the fee is released to the assessor's payout account.
 *   5. If the credential is revoked before that, the artisan is refunded or the sponsor's budget is restored.
 *
 * Like escrow.js, the database changes happen inside the caller's transaction. Calls to the payment provider
 * happen afterwards in processFeePayouts(), which the server also runs every 30 seconds to catch any it missed.
 */

export const mapFee = (f) => f && ({
  id: f.id, credentialId: f.credential_id, amount: f.amount, payer: f.payer, sponsorId: f.sponsor_id ?? undefined,
  sponsorName: f.sponsor_name ?? undefined, status: f.status, reference: f.reference, payoutStatus: f.payout_status ?? undefined,
  skill: f.skill_name ?? undefined, apprentice: f.apprentice_name ?? undefined, trainer: f.trainer_name ?? undefined,
  createdAt: f.created_at?.toISOString(), paidAt: f.paid_at?.toISOString(), settledAt: f.settled_at?.toISOString(),
});

export async function loadFee(db, where, params, { lock = false } = {}) {
  const { rows } = await db.query(
    `SELECT f.*, s.name AS sponsor_name, sk.name AS skill_name, au.name AS apprentice_name, tu.name AS trainer_name,
            au.email AS apprentice_email
       FROM assessment_fees f
       LEFT JOIN sponsors s ON s.id = f.sponsor_id
       JOIN credentials c ON c.id = f.credential_id
       JOIN skills sk ON sk.id = c.skill_id
       JOIN users au ON au.id = f.apprentice_id
       JOIN users tu ON tu.id = f.trainer_id
      WHERE ${where} ${lock ? 'FOR UPDATE OF f' : ''}`,
    params,
  );
  return rows[0];
}

/** Called when a credential is issued. Picks a sponsor if one can pay, otherwise the artisan owes the fee. */
export async function createFee(db, { credentialId, apprenticeId, trainerId, tradeId }) {
  const { assessmentFee: amount } = await getSettings(db);
  const reference = paymentReference('fee');
  if (amount === 0) {
    await db.query(
      `INSERT INTO assessment_fees (id, credential_id, apprentice_id, trainer_id, amount, payer, status, reference, detail)
       VALUES ($1, $2, $3, $4, 0, 'artisan', 'waived', $5, 'No assessment fee is set')`,
      [uid('fee'), credentialId, apprenticeId, trainerId, reference]);
    return { payer: 'artisan', status: 'waived', amount };
  }
  // A sponsor for this trade first, then one that covers every trade. Locked so two credentials cannot spend the same budget.
  const sponsor = (await db.query(
    `SELECT id, name FROM sponsors
      WHERE active AND budget >= $1 AND (trade_id = $2 OR trade_id IS NULL)
      ORDER BY trade_id NULLS LAST, created_at LIMIT 1 FOR UPDATE`,
    [amount, tradeId])).rows[0];
  if (sponsor) {
    await db.query('UPDATE sponsors SET budget = budget - $2 WHERE id = $1', [sponsor.id, amount]);
    await db.query(
      `INSERT INTO assessment_fees (id, credential_id, apprentice_id, trainer_id, amount, payer, sponsor_id, status, reference, paid_at, detail)
       VALUES ($1, $2, $3, $4, $5, 'sponsor', $6, 'held', $7, now(), $8)`,
      [uid('fee'), credentialId, apprenticeId, trainerId, amount, sponsor.id, reference, `Paid by ${sponsor.name}`]);
    await logAudit(db, { actor: SYSTEM, action: 'fee.sponsored', target: credentialId, detail: `${naira(amount)} assessment fee reserved from ${sponsor.name}` });
    return { payer: 'sponsor', status: 'held', amount, sponsorName: sponsor.name };
  }
  await db.query(
    `INSERT INTO assessment_fees (id, credential_id, apprentice_id, trainer_id, amount, payer, status, reference, detail)
     VALUES ($1, $2, $3, $4, $5, 'artisan', 'owed', $6, 'No sponsor available: paid by the artisan')`,
    [uid('fee'), credentialId, apprenticeId, trainerId, amount, reference]);
  return { payer: 'artisan', status: 'owed', amount };
}

/** True when the artisan still has to pay before they can confirm this credential. */
export async function feeOwed(db, credentialId) {
  const f = (await db.query(`SELECT status FROM assessment_fees WHERE credential_id = $1`, [credentialId])).rows[0];
  return f?.status === 'owed';
}

/** The artisan's payment arrived. Safe to call twice. */
export async function recordFeePaid(db, reference, amount) {
  const f = await loadFee(db, 'f.reference = $1', [reference], { lock: true });
  if (!f) throw new Error('Payment not found.');
  if (f.status !== 'owed') return f;
  if (amount < f.amount) throw new Error(`Payment of ${naira(amount)} is less than the ${naira(f.amount)} fee.`);
  await db.query(`UPDATE assessment_fees SET status = 'held', paid_at = now(), provider = $2 WHERE id = $1`, [f.id, paymentGateway.name]);
  await logAudit(db, { actor: SYSTEM, action: 'fee.paid', target: f.credential_id, detail: `${naira(f.amount)} assessment fee paid by ${f.apprentice_name} and held` });
  return { ...f, status: 'held' };
}

/** The credential became valid: the held fee goes to the assessor. */
export async function releaseFee(db, credentialId) {
  const f = await loadFee(db, 'f.credential_id = $1', [credentialId], { lock: true });
  if (!f || f.status !== 'held') return null;
  await db.query(
    `UPDATE assessment_fees SET status = 'released', settled_at = now(), payout_status = 'pending' WHERE id = $1`, [f.id]);
  await logAudit(db, { actor: SYSTEM, action: 'fee.released', target: credentialId, detail: `${naira(f.amount)} assessment fee released to ${f.trainer_name}` });
  await notify(db, f.trainer_id, 'Assessment fee released',
    `${naira(f.amount)} for assessing ${f.apprentice_name} (“${f.skill_name}”) is on its way to your account.`,
    { link: '/trainer', channels: ['in_app', 'sms'] });
  return f.id;
}

/** The credential was revoked or rejected: refund the artisan, or give the money back to the sponsor's budget. */
export async function refundFee(db, credentialId, why) {
  const f = await loadFee(db, 'f.credential_id = $1', [credentialId], { lock: true });
  if (!f) return null;
  if (f.status === 'owed') {
    await db.query(`UPDATE assessment_fees SET status = 'waived', settled_at = now(), detail = $2 WHERE id = $1`, [f.id, `Not charged: ${why}`]);
    return null;
  }
  if (f.status !== 'held') return null; // already released or settled
  if (f.payer === 'sponsor') {
    await db.query('UPDATE sponsors SET budget = budget + $2 WHERE id = $1', [f.sponsor_id, f.amount]);
    await db.query(`UPDATE assessment_fees SET status = 'refunded', settled_at = now(), detail = $2 WHERE id = $1`, [f.id, `Returned to sponsor: ${why}`]);
  } else {
    await db.query(`UPDATE assessment_fees SET status = 'refunded', settled_at = now(), payout_status = 'pending', detail = $2 WHERE id = $1`, [f.id, `Refunded to the artisan: ${why}`]);
    await notify(db, f.apprentice_id, 'Assessment fee refunded', `Your ${naira(f.amount)} fee for “${f.skill_name}” is being refunded.`, { link: '/apprentice/confirm' });
  }
  await logAudit(db, { actor: SYSTEM, action: 'fee.refunded', target: credentialId, detail: `${naira(f.amount)} ${f.payer === 'sponsor' ? 'returned to the sponsor' : 'refunded to the artisan'} · ${why}` });
  return f.payer === 'artisan' ? f.id : null;
}

/** Send fee payouts and refunds to the payment provider. Runs after the database change has committed. */
export async function processFeePayouts(ids) {
  for (const id of ids.filter(Boolean)) {
    const f = (await pool.query(`SELECT * FROM assessment_fees WHERE id = $1 AND payout_status = 'pending'`, [id])).rows[0];
    if (!f) continue;
    try {
      let result;
      if (f.status === 'refunded') {
        result = await paymentGateway.refund({ depositReference: f.reference, amount: f.amount });
      } else {
        const acct = (await pool.query('SELECT * FROM payout_accounts WHERE user_id = $1', [f.trainer_id])).rows[0];
        if (!acct) continue; // stays pending; sent once the assessor adds a payout account
        result = await paymentGateway.payout({
          account: { bankCode: acct.bank_code, accountNumber: acct.account_number, accountName: acct.account_name, recipientCode: acct.recipient_code },
          amount: f.amount, reference: `${f.reference}-out`, reason: `SkillPass assessment fee ${f.credential_id}`,
        });
      }
      if (result.status === 'succeeded') await pool.query(`UPDATE assessment_fees SET payout_status = 'succeeded' WHERE id = $1`, [id]);
    } catch (e) {
      await pool.query(`UPDATE assessment_fees SET payout_status = 'failed', detail = detail || $2 WHERE id = $1`, [id, ` · failed: ${String(e.message).slice(0, 200)}`]);
      await notifyAdmins(pool, 'Fee payout failed', `An assessment fee of ${naira(f.amount)} for ${f.credential_id} could not be sent: ${e.message}`, '/admin/review');
    }
  }
}

/** Payouts still waiting (for example, the assessor had no payout account yet). Retried by the server every 30 s. */
export async function retryFeePayouts(db = pool) {
  const { rows } = await db.query(`SELECT id FROM assessment_fees WHERE payout_status = 'pending' ORDER BY settled_at LIMIT 50`);
  await processFeePayouts(rows.map((r) => r.id));
}
