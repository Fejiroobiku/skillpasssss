import { useCallback, useEffect, useState } from 'react';
import { Panel } from './Panel';
import { feesApi, naira, type Sponsor } from '../api/fees';
import { messageOf } from '../api/client';

const kinds: Sponsor['kind'][] = ['government', 'ngo', 'association', 'employer'];
const inputCls = 'mt-1 w-full rounded-xl border border-line px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30';

/** Administrator: organisations that pay assessment fees for artisans, and how much budget each has left. */
export function SponsorsPanel() {
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Sponsor['kind']>('ngo');
  const [budget, setBudget] = useState(30000);
  const load = useCallback(() => feesApi.sponsors().then((r) => setSponsors(r.sponsors)).catch((e) => setError(messageOf(e))), []);
  useEffect(() => {void load();}, [load]);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {await fn();await load();} catch (e) {setError(messageOf(e));}
  };

  return (
    <Panel title="Assessment fee sponsors" description="Sponsors pay the assessment fee so artisans do not have to. When no sponsor has budget left, the artisan pays.">
      <ul className="divide-y divide-line">
        {sponsors.map((s) =>
        <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="text-sm font-medium text-ink">{s.name}</p>
              <p className="text-xs text-ink-muted">{s.kind} · {s.tradeId ?? 'all trades'} · {naira(s.budget)} left · {s.feesPaid} {s.feesPaid === 1 ? "fee" : "fees"} paid{s.active ? '' : ' · switched off'}</p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => void run(() => feesApi.updateSponsor(s.id, { addBudget: 30000 }))} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas">+ {naira(30000)}</button>
              <button type="button" onClick={() => void run(() => feesApi.updateSponsor(s.id, { active: !s.active }))} className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas">{s.active ? 'Switch off' : 'Switch on'}</button>
            </div>
          </li>
        )}
        {sponsors.length === 0 && <li className="py-3 text-sm text-ink-muted">No sponsors yet. Artisans pay their own fees.</li>}
      </ul>
      <form className="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-3" onSubmit={(e) => {e.preventDefault();void run(() => feesApi.addSponsor({ name: name.trim(), kind, budget })).then(() => setName(''));}}>
        <label className="text-sm font-semibold text-ink sm:col-span-3">Sponsor name<input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} /></label>
        <label className="text-sm font-semibold text-ink">Type<select value={kind} onChange={(e) => setKind(e.target.value as Sponsor['kind'])} className={inputCls}>{kinds.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
        <label className="text-sm font-semibold text-ink">Budget (₦)<input type="number" min={0} value={budget} onChange={(e) => setBudget(Math.max(0, Number(e.target.value)))} className={inputCls} /></label>
        <button type="submit" disabled={name.trim().length < 3} className="self-end rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-night hover:bg-brand-700 disabled:opacity-40">Add sponsor</button>
      </form>
      {error && <p role="alert" className="mt-3 text-sm text-bad-700">{error}</p>}
    </Panel>);

}
