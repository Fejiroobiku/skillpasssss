import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { getSettings, logAudit } from '../lib/audit.js';
import { loadFee, mapFee, recordFeePaid } from '../lib/assessmentFees.js';
import { config } from '../config.js';
import { uid } from '../lib/ids.js';
import { PaymentError, paymentGateway } from '../lib/payments.js';
import { authenticate, requireRole } from '../middleware/auth.js';

/**
 * Assessment fees (see lib/assessmentFees.js).
 *   GET  /api/fees                       the artisan's fees, or the assessor's earnings
 *   POST /api/fees/:reference/checkout   the artisan starts paying an owed fee
 *   POST /api/fees/:reference/simulate   test mode only: the artisan presses "Pay"
 *   POST /api/fees/:reference/confirm    after paying, check with the provider that the money arrived
 *   GET  /api/fees/sponsors              administrator: sponsors and their remaining budgets
 *   POST /api/fees/sponsors              administrator: add a sponsor
 *   PATCH /api/fees/sponsors/:id         administrator: top up a budget or switch a sponsor off
 */
const router = Router();
router.use(authenticate);

const SELECT = `SELECT f.*, s.name AS sponsor_name, sk.name AS skill_name, au.name AS apprentice_name, tu.name AS trainer_name
                  FROM assessment_fees f
                  LEFT JOIN sponsors s ON s.id = f.sponsor_id
                  JOIN credentials c ON c.id = f.credential_id
                  JOIN skills sk ON sk.id = c.skill_id
                  JOIN users au ON au.id = f.apprentice_id
                  JOIN users tu ON tu.id = f.trainer_id`;

router.get('/', requireRole('apprentice', 'trainer'), async (req, res) => {
  const column = req.user.role === 'trainer' ? 'f.trainer_id' : 'f.apprentice_id';
  const { rows } = await pool.query(`${SELECT} WHERE ${column} = $1 ORDER BY f.created_at DESC`, [req.user.id]);
  const total = (status) => rows.filter((f) => f.status === status).reduce((n, f) => n + f.amount, 0);
  res.json({
    fees: rows.map(mapFee),
    totals: { owed: total('owed'), held: total('held'), released: total('released'), refunded: total('refunded') },
    feeAmount: (await getSettings(pool)).assessmentFee,
    provider: paymentGateway.name, testMode: paymentGateway.isTestMode,
  });
});

async function ownFee(reference, user) {
  const f = await loadFee(pool, 'f.reference = $1 AND f.apprentice_id = $2', [reference, user.id]);
  if (!f) throw new HttpError(404, 'Fee not found.');
  return f;
}

router.post('/:reference/checkout', requireRole('apprentice'), async (req, res) => {
  const f = await ownFee(req.params.reference, req.user);
  if (f.status !== 'owed') throw new HttpError(409, 'This fee has already been paid or settled.');
  if (!f.apprentice_email && !paymentGateway.isSimulated) throw new HttpError(400, 'Add an email address to your profile so the payment provider can send your receipt.');
  try {
    const { checkoutUrl } = await paymentGateway.startCheckout({
      reference: f.reference, amount: f.amount, email: f.apprentice_email,
      callbackUrl: `${config.appUrl}/apprentice/confirm?fee=${encodeURIComponent(f.reference)}`,
      metadata: { credentialId: f.credential_id, kind: 'assessment_fee' },
    });
    res.json({ checkoutUrl: paymentGateway.isSimulated ? null : checkoutUrl, reference: f.reference, amount: f.amount, provider: paymentGateway.name, testMode: paymentGateway.isTestMode });
  } catch (e) {
    if (e instanceof PaymentError) throw new HttpError(502, e.message);
    throw e;
  }
});

async function settle(reference, amount) {
  return tx(async (db) => {
    try {
      return mapFee(await recordFeePaid(db, reference, amount));
    } catch (e) {
      throw new HttpError(400, e.message);
    }
  });
}

router.post('/:reference/simulate', requireRole('apprentice'), async (req, res) => {
  if (!paymentGateway.isSimulated) throw new HttpError(404, 'Not found.');
  const f = await ownFee(req.params.reference, req.user);
  paymentGateway.markPaid(f.reference, f.amount);
  res.json({ fee: await settle(f.reference, f.amount) });
});

router.post('/:reference/confirm', requireRole('apprentice'), async (req, res) => {
  const f = await ownFee(req.params.reference, req.user);
  let result;
  try {
    result = await paymentGateway.confirm(f.reference);
  } catch (e) {
    if (e instanceof PaymentError) throw new HttpError(502, e.message);
    throw e;
  }
  if (!result.paid) throw new HttpError(402, 'We have not received this payment yet. If you were charged, wait a minute and try again.');
  res.json({ fee: await settle(f.reference, result.amount) });
});

// ---- sponsors (administrator) ---------------------------------------------------------------------------------------

const mapSponsor = (s) => ({ id: s.id, name: s.name, kind: s.kind, tradeId: s.trade_id ?? undefined, budget: s.budget, active: s.active, feesPaid: s.fees_paid ?? 0 });

router.get('/sponsors', requireRole('admin'), async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.*, (SELECT count(*)::int FROM assessment_fees f WHERE f.sponsor_id = s.id AND f.status IN ('held', 'released')) AS fees_paid
       FROM sponsors s ORDER BY s.created_at`);
  res.json({ sponsors: rows.map(mapSponsor) });
});

const sponsorSchema = z.object({
  name: z.string().trim().min(3).max(120),
  kind: z.enum(['government', 'ngo', 'association', 'employer']),
  tradeId: z.string().trim().min(1).max(40).optional(),
  budget: z.number().int().min(0).max(100_000_000),
});

router.post('/sponsors', requireRole('admin'), async (req, res) => {
  const input = sponsorSchema.parse(req.body);
  const sponsor = await tx(async (db) => {
    if (input.tradeId && !(await db.query('SELECT 1 FROM trades WHERE id = $1', [input.tradeId])).rowCount) throw new HttpError(400, 'Unknown trade.');
    const { rows } = await db.query(
      'INSERT INTO sponsors (id, name, kind, trade_id, budget) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [uid('spn'), input.name, input.kind, input.tradeId ?? null, input.budget]);
    await logAudit(db, { actor: req.user, action: 'sponsor.added', target: input.name, detail: `Budget ₦${input.budget.toLocaleString('en-NG')}` });
    return rows[0];
  });
  res.status(201).json({ sponsor: mapSponsor(sponsor) });
});

router.patch('/sponsors/:id', requireRole('admin'), async (req, res) => {
  const patch = z.object({ addBudget: z.number().int().min(1).max(100_000_000).optional(), active: z.boolean().optional() })
    .refine((o) => o.addBudget !== undefined || o.active !== undefined, { message: 'Nothing to update.' }).parse(req.body);
  const sponsor = await tx(async (db) => {
    const { rows } = await db.query(
      `UPDATE sponsors SET budget = budget + $2, active = coalesce($3, active) WHERE id = $1 RETURNING *`,
      [req.params.id, patch.addBudget ?? 0, patch.active ?? null]);
    if (!rows[0]) throw new HttpError(404, 'Sponsor not found.');
    await logAudit(db, { actor: req.user, action: 'sponsor.updated', target: rows[0].name,
      detail: [patch.addBudget ? `+₦${patch.addBudget.toLocaleString('en-NG')}` : '', patch.active === undefined ? '' : patch.active ? 'switched on' : 'switched off'].filter(Boolean).join(' · ') });
    return rows[0];
  });
  res.json({ sponsor: mapSponsor(sponsor) });
});

export default router;
