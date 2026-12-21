import { db } from '../database';
import { parseDateToISO, getPolicyMaturityDate } from '@/utils/formatters';
import { d1SyncService } from '@/services/cloud/d1SyncService';
import type { MonthlyDueRecord, Policy } from '@/types';

function getModeStepMonths(mode: string): number {
  const m = (mode || '').toLowerCase();
  if (m.startsWith('m') || m.includes('month')) return 1;
  if (m.startsWith('q') || m.includes('quart')) return 3;
  if (m.startsWith('h') || m.includes('half')) return 6;
  if (m.startsWith('y') || m.includes('ann')) return 12;
  return 0; // Single / Unknown
}

function getYearMonthParts(isoDate: string): { year: number; month: number; day: string } | null {
  if (!isoDate || isoDate.length < 7) return null;
  const parts = isoDate.split('-');
  if (parts.length < 2) return null;
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10);
  if (isNaN(year) || isNaN(month)) return null;
  return { year, month, day: parts[2] || '01' };
}

export function isPolicyDueInMonth(
  policy: Policy,
  monthKey: string,
  matchMode: 'scheduled' | 'fup_only' = 'scheduled'
): boolean {
  const rs = (policy.recordStatus || '').toLowerCase();
  if (rs === 'claimed' || rs === 'surrendered' || rs === 'surendered' || rs === 'matured' || rs === 'lapsed') {
    return false;
  }

  // Check maturity boundary if available
  const trueDom = getPolicyMaturityDate(policy);
  const domIso = parseDateToISO(trueDom || '');
  if (domIso && monthKey > domIso.slice(0, 7)) {
    return false;
  }

  const fupIso = parseDateToISO(policy.firstUnpaidPremiumDate) || policy.firstUnpaidPremiumDate || '';
  if (fupIso.startsWith(monthKey)) {
    return true;
  }

  if (matchMode === 'fup_only') {
    return false;
  }

  const step = getModeStepMonths(policy.premiumMode);
  if (step === 0) return false;

  const target = getYearMonthParts(monthKey);
  const anchorIso = fupIso || parseDateToISO(policy.commencementDate) || '';
  const anchor = getYearMonthParts(anchorIso);
  if (!target || !anchor) return false;

  const targetTotalMonths = target.year * 12 + (target.month - 1);
  const anchorTotalMonths = anchor.year * 12 + (anchor.month - 1);
  const diff = targetTotalMonths - anchorTotalMonths;

  return diff >= 0 && diff % step === 0;
}

export const monthlyDueRepository = {
  async getByMonth(monthKey: string): Promise<MonthlyDueRecord[]> {
    const records = await db.monthlyDues.where('monthKey').equals(monthKey).toArray();
    return records.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '') || a.customerName.localeCompare(b.customerName));
  },

  async fetchMonthlyDues(
    monthKey: string,
    matchMode: 'scheduled' | 'fup_only' = 'scheduled'
  ): Promise<MonthlyDueRecord[]> {
    const [policies, existingRecords] = await Promise.all([
      db.policies.toArray(),
      db.monthlyDues.where('monthKey').equals(monthKey).toArray(),
    ]);

    const existingByPolicyId = new Map(existingRecords.map((r) => [r.policyId, r]));
    const now = new Date().toISOString();
    const toPut: MonthlyDueRecord[] = [];

    for (const p of policies) {
      if (!isPolicyDueInMonth(p, monthKey, matchMode)) continue;

      const existing = existingByPolicyId.get(p.id);
      const fupIso = parseDateToISO(p.firstUnpaidPremiumDate) || p.firstUnpaidPremiumDate || '';
      const dueDay = fupIso.split('-')[2] || '01';
      const computedDueDate = fupIso.startsWith(monthKey) ? fupIso : `${monthKey}-${dueDay}`;

      if (existing) {
        toPut.push({
          ...existing,
          policyNumber: p.policyNumber,
          customerName: p.customerName,
          mobileNumber: p.mobileNumber || existing.mobileNumber,
          planCode: p.originalPlanString || p.planCode,
          premiumMode: p.premiumMode,
          dueAmount: p.premiumAmount,
        });
      } else {
        toPut.push({
          id: `${monthKey}_${p.id}`,
          monthKey,
          policyId: p.id,
          policyNumber: p.policyNumber,
          customerName: p.customerName,
          mobileNumber: p.mobileNumber || undefined,
          planCode: p.originalPlanString || p.planCode,
          premiumMode: p.premiumMode,
          dueDate: computedDueDate,
          dueAmount: p.premiumAmount,
          status: 'due',
          updatedAt: now,
        });
      }
    }

    if (toPut.length > 0) {
      await db.monthlyDues.bulkPut(toPut);
      d1SyncService.triggerAutoSync();
    }

    return this.getByMonth(monthKey);
  },

  async updateRecord(record: MonthlyDueRecord): Promise<MonthlyDueRecord> {
    const updated: MonthlyDueRecord = {
      ...record,
      updatedAt: new Date().toISOString(),
    };
    await db.monthlyDues.put(updated);
    d1SyncService.triggerAutoSync();
    return updated;
  },
};
