-- Assessor incentive (defence panel feedback, November 2026).
-- An assessor is paid a fixed assessment fee for each credential that becomes valid. The fee is paid either by the
-- artisan (held in escrow until the credential is valid) or by a sponsor such as a state skills programme, an NGO,
-- a trade association or an employer, from a budget the administrator records. If the credential is revoked or
-- rejected, the artisan is refunded or the sponsor's budget is restored.

ALTER TABLE settings ADD COLUMN IF NOT EXISTS assessment_fee integer NOT NULL DEFAULT 3000;
DO $$ BEGIN
  ALTER TABLE settings ADD CONSTRAINT settings_assessment_fee_check CHECK (assessment_fee BETWEEN 0 AND 100000);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- An organisation that pays assessment fees for artisans in one trade (trade_id) or in every trade (trade_id NULL).
CREATE TABLE IF NOT EXISTS sponsors (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('government', 'ngo', 'association', 'employer')),
  trade_id   text REFERENCES trades (id),
  budget     integer NOT NULL CHECK (budget >= 0),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One fee per credential.
--   owed      the artisan has not paid yet (they pay before confirming the credential)
--   held      paid by the artisan or reserved from a sponsor's budget, held until the credential is valid
--   released  the credential became valid and the fee was sent to the assessor
--   refunded  the credential was revoked or rejected: the artisan was refunded or the sponsor's budget restored
--   waived    nothing to pay (fee set to 0, or the credential was revoked before the artisan paid)
CREATE TABLE IF NOT EXISTS assessment_fees (
  id            text PRIMARY KEY,
  credential_id text NOT NULL UNIQUE REFERENCES credentials (id),
  apprentice_id text NOT NULL REFERENCES users (id),
  trainer_id    text NOT NULL REFERENCES users (id),
  amount        integer NOT NULL CHECK (amount >= 0),
  payer         text NOT NULL CHECK (payer IN ('artisan', 'sponsor')),
  sponsor_id    text REFERENCES sponsors (id),
  status        text NOT NULL DEFAULT 'owed' CHECK (status IN ('owed', 'held', 'released', 'refunded', 'waived')),
  reference     text NOT NULL UNIQUE,
  provider      text,
  payout_status text CHECK (payout_status IN ('pending', 'succeeded', 'failed')),
  detail        text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  paid_at       timestamptz,
  settled_at    timestamptz,
  CHECK (payer = 'artisan' OR sponsor_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS assessment_fees_trainer_idx ON assessment_fees (trainer_id);
CREATE INDEX IF NOT EXISTS assessment_fees_apprentice_idx ON assessment_fees (apprentice_id);
