import { useEffect, useState } from 'react';
import { btnPrimary, inputCls } from './jobs/JobParts';
import { useSkillPass } from '../contexts/SkillPassContext';
import { loadBanks } from '../api/jobs';
import { useT } from '../i18n';

/** Save the bank account payouts go to. Only the last four digits are shown again. */
export function PayoutForm({ defaultName, onSaved, missingText }: {defaultName: string;onSaved: () => void;missingText?: string;}) {
  const sp = useSkillPass();
  const { t } = useT();
  const [banks, setBanks] = useState<{code: string;name: string;}[]>([]);
  const [bankCode, setBankCode] = useState('');
  const [number, setNumber] = useState('');
  const [name, setName] = useState(defaultName);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadBanks().then(setBanks).catch(() => setBanks([]));
  }, []);
  const save = async () => {
    const bank = banks.find((b) => b.code === bankCode);
    const err = await sp.savePayoutAccount({ bankCode, bankName: bank?.name ?? bankCode, accountNumber: number, accountName: name.trim() });
    if (err) return setError(err);
    onSaved();
  };
  return (
    <div className="space-y-3">
      {!sp.payoutAccount && <p className="text-sm text-warn-700">{missingText ?? t('payout.missing')}</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="po-bank" className="block text-sm font-semibold text-ink">{t('payout.bank')}</label>
          <select id="po-bank" value={bankCode} onChange={(e) => setBankCode(e.target.value)} className={inputCls}>
            <option value="">{t('payout.chooseBank')}</option>
            {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="po-number" className="block text-sm font-semibold text-ink">{t('payout.number')}</label>
          <input id="po-number" inputMode="numeric" maxLength={10} value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))} className={`${inputCls} font-mono`} />
        </div>
        <div>
          <label htmlFor="po-name" className="block text-sm font-semibold text-ink">{t('payout.name')}</label>
          <input id="po-name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-bad-700">{error}</p>}
      <button type="button" disabled={!bankCode || number.length !== 10 || name.trim().length < 2} onClick={save} className={btnPrimary}>{t('payout.save')}</button>
    </div>);

}
