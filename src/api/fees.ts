import { api } from './client';

/** Assessment fees: what the artisan pays (or a sponsor covers) and the assessor earns. See backend/src/lib/assessmentFees.js. */
export type FeeStatus = 'owed' | 'held' | 'released' | 'refunded' | 'waived';

export interface AssessmentFee {
  id: string;
  credentialId: string;
  amount: number;
  payer: 'artisan' | 'sponsor';
  sponsorName?: string;
  status: FeeStatus;
  reference: string;
  payoutStatus?: 'pending' | 'succeeded' | 'failed';
  skill?: string;
  apprentice?: string;
  createdAt?: string;
}

export interface FeeSummary {
  fees: AssessmentFee[];
  totals: Record<'owed' | 'held' | 'released' | 'refunded', number>;
  feeAmount: number;
  provider: string;
  testMode: boolean;
}

export interface Sponsor {
  id: string;
  name: string;
  kind: 'government' | 'ngo' | 'association' | 'employer';
  tradeId?: string;
  budget: number;
  active: boolean;
  feesPaid: number;
}

export const naira = (n: number) => `₦${n.toLocaleString('en-NG')}`;

export const feesApi = {
  mine: () => api.get<FeeSummary>('/api/fees'),
  checkout: (reference: string) =>
    api.post<{ checkoutUrl: string | null; reference: string; amount: number; testMode: boolean }>(`/api/fees/${encodeURIComponent(reference)}/checkout`),
  simulate: (reference: string) => api.post<{ fee: AssessmentFee }>(`/api/fees/${encodeURIComponent(reference)}/simulate`),
  confirm: (reference: string) => api.post<{ fee: AssessmentFee }>(`/api/fees/${encodeURIComponent(reference)}/confirm`),
  sponsors: () => api.get<{ sponsors: Sponsor[] }>('/api/fees/sponsors'),
  addSponsor: (body: { name: string; kind: Sponsor['kind']; tradeId?: string; budget: number }) => api.post<{ sponsor: Sponsor }>('/api/fees/sponsors', body),
  updateSponsor: (id: string, body: { addBudget?: number; active?: boolean }) => api.patch<{ sponsor: Sponsor }>(`/api/fees/sponsors/${encodeURIComponent(id)}`, body),
};
