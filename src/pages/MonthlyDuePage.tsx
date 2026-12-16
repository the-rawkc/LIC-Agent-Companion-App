import React, { useState, useEffect, useMemo } from 'react';
import {
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Search,
  RefreshCw,
  CheckCircle2,
  CreditCard,
  Receipt,
  Clock,
  Edit3,
  ShieldAlert,
  Phone
} from 'lucide-react';
import { Button } from '@/components/shared/Button';
import { Badge } from '@/components/shared/Badge';
import { Modal } from '@/components/shared/Modal';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { EmptyState } from '@/components/shared/EmptyState';
import { monthlyDueRepository } from '@/db/repositories/monthlyDueRepository';
import { formatCurrency, formatDate } from '@/utils/formatters';
import type { MonthlyDueRecord, MonthlyDueStatus } from '@/types';

function getCurrentMonthKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [yStr, mStr] = monthKey.split('-');
  const d = new Date(parseInt(yStr, 10), parseInt(mStr, 10) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const d = new Date(parseInt(yStr, 10), parseInt(mStr, 10) - 1, 1);
  if (isNaN(d.getTime())) return monthKey;
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

const STATUS_META: Record<
  MonthlyDueStatus,
  { label: string; variant: 'warning' | 'info' | 'success' | 'purple' }
> = {
  due: { label: 'Due', variant: 'warning' },
  payment_received: { label: 'Payment Received', variant: 'info' },
  paid: { label: 'Paid', variant: 'success' },
  receipt_given: { label: 'Receipt Given', variant: 'purple' },
};

export function MonthlyDuePage() {
  const [selectedMonth, setSelectedMonth] = useState<string>(getCurrentMonthKey);
  const [matchMode, setMatchMode] = useState<'scheduled' | 'fup_only'>('scheduled');
  const [records, setRecords] = useState<MonthlyDueRecord[]>([]);
  const [isFetching, setIsFetching] = useState(false);
  const [hasFetchedMonth, setHasFetchedMonth] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | MonthlyDueStatus>('all');

  // Edit Details Modal state
  const [editingRecord, setEditingRecord] = useState<MonthlyDueRecord | null>(null);

  // Confirmation Popup state for saving edited details
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    nextRecord: MonthlyDueRecord;
  } | null>(null);

  // Quick Phase Transition Confirmation Popup state (with editable date defaulted to today)
  const [phaseConfirm, setPhaseConfirm] = useState<{
    record: MonthlyDueRecord;
    nextStatus: MonthlyDueStatus;
    title: string;
    dateLabel: string;
    selectedDate: string;
    confirmLabel: string;
    buttonClass: string;
  } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const loadStoredForMonth = async (monthKey: string) => {
    const existing = await monthlyDueRepository.getByMonth(monthKey);
    setRecords(existing);
    setHasFetchedMonth(existing.length > 0);
  };

  useEffect(() => {
    loadStoredForMonth(selectedMonth);
  }, [selectedMonth]);

  useEffect(() => {
    const onSync = () => loadStoredForMonth(selectedMonth);
    window.addEventListener('lic_cloud_synced', onSync);
    return () => window.removeEventListener('lic_cloud_synced', onSync);
  }, [selectedMonth]);

  const handleFetchMonthlyDue = async () => {
    setIsFetching(true);
    try {
      const list = await monthlyDueRepository.fetchMonthlyDues(selectedMonth, matchMode);
      setRecords(list);
      setHasFetchedMonth(true);
    } finally {
      setIsFetching(false);
    }
  };

  const getLocalTodayIso = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const requestPhaseTransition = (record: MonthlyDueRecord, nextStatus: MonthlyDueStatus) => {
    const today = getLocalTodayIso();

    if (nextStatus === 'payment_received') {
      setPhaseConfirm({
        record,
        nextStatus,
        title: 'Confirm: Mark as Payment Received',
        dateLabel: 'Payment Received Date',
        selectedDate: today,
        confirmLabel: 'Confirm Payment Received',
        buttonClass: '!bg-blue-600 hover:!bg-blue-700 !text-white !border-blue-600',
      });
    } else if (nextStatus === 'paid') {
      setPhaseConfirm({
        record,
        nextStatus,
        title: 'Confirm: Mark as Paid',
        dateLabel: 'Paid Date',
        selectedDate: today,
        confirmLabel: 'Confirm Paid',
        buttonClass: '!bg-emerald-600 hover:!bg-emerald-700 !text-white !border-emerald-600',
      });
    } else if (nextStatus === 'receipt_given') {
      setPhaseConfirm({
        record,
        nextStatus,
        title: 'Confirm: Mark Receipt Given',
        dateLabel: 'Receipt Given Date',
        selectedDate: today,
        confirmLabel: 'Confirm Receipt Given',
        buttonClass: '!bg-purple-600 hover:!bg-purple-700 !text-white !border-purple-600',
      });
    }
  };

  const handleConfirmPhaseTransition = async () => {
    if (!phaseConfirm) return;
    const { record, nextStatus, selectedDate } = phaseConfirm;
    const chosenDate = selectedDate || getLocalTodayIso();
    const updated: MonthlyDueRecord = { ...record, status: nextStatus };

    if (nextStatus === 'payment_received') {
      updated.paymentReceivedAt = chosenDate;
      updated.receivedAmount = updated.receivedAmount ?? record.dueAmount;
      updated.paymentMode = updated.paymentMode || 'Cash';
    } else if (nextStatus === 'paid') {
      updated.paymentReceivedAt = updated.paymentReceivedAt || chosenDate;
      updated.paidAt = chosenDate;
      updated.paidAmount = updated.paidAmount ?? updated.receivedAmount ?? record.dueAmount;
    } else if (nextStatus === 'receipt_given') {
      updated.paymentReceivedAt = updated.paymentReceivedAt || chosenDate;
      updated.paidAt = updated.paidAt || chosenDate;
      updated.receiptGivenAt = chosenDate;
      updated.receiptMode = updated.receiptMode || 'WhatsApp';
    }

    setIsSaving(true);
    try {
      await monthlyDueRepository.updateRecord(updated);
      await loadStoredForMonth(selectedMonth);
      setPhaseConfirm(null);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveEditedDetailsClick = () => {
    if (!editingRecord) return;
    setPendingConfirm({
      title: 'Confirm Phase Details Update',
      message: `Save edited phase details for Policy ${editingRecord.policyNumber} (${editingRecord.customerName}) for ${formatMonthLabel(selectedMonth)}?\n\nStatus: ${STATUS_META[editingRecord.status].label}\nPayment Received: ${editingRecord.paymentReceivedAt || '—'} (${editingRecord.paymentMode || '—'})\nPaid Date: ${editingRecord.paidAt || '—'}\nReceipt Given: ${editingRecord.receiptGivenAt || '—'} (${editingRecord.receiptNumber || 'No Ref'})\n\nNote: This will not alter your main Policy Listing.`,
      confirmLabel: 'Confirm & Save Details',
      nextRecord: editingRecord,
    });
  };

  const handleConfirmSave = async () => {
    if (!pendingConfirm) return;
    setIsSaving(true);
    try {
      await monthlyDueRepository.updateRecord(pendingConfirm.nextRecord);
      await loadStoredForMonth(selectedMonth);
      setPendingConfirm(null);
      setEditingRecord(null);
    } finally {
      setIsSaving(false);
    }
  };

  const stats = useMemo(() => {
    const summary = {
      due: { count: 0, amount: 0 },
      payment_received: { count: 0, amount: 0 },
      paid: { count: 0, amount: 0 },
      receipt_given: { count: 0, amount: 0 },
    };
    for (const r of records) {
      summary[r.status].count += 1;
      summary[r.status].amount += r.dueAmount || 0;
    }
    return summary;
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.policyNumber.toLowerCase().includes(q) ||
        r.customerName.toLowerCase().includes(q) ||
        (r.mobileNumber || '').toLowerCase().includes(q)
      );
    });
  }, [records, statusFilter, searchQuery]);

  return (
    <div className="flex-1 p-3.5 sm:p-6 lg:p-8 space-y-5 max-w-6xl mx-auto w-full">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300 text-xs font-semibold mb-1 border border-blue-500/20">
            <CalendarCheck className="w-3.5 h-3.5" />
            <span>Monthly Collection Tracker</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Monthly Due &amp; Receipts
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Fetch policies due for any month and track Payment Received, Paid, and Receipt Given independently without altering your main Policy Listing.
          </p>
        </div>
      </div>

      {/* Month Selection & Fetch Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedMonth((m) => shiftMonthKey(m, -1))}
              aria-label="Previous Month"
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => e.target.value && setSelectedMonth(e.target.value)}
              aria-label="Select Month"
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-semibold text-slate-900 dark:text-white"
            />
            <button
              type="button"
              onClick={() => setSelectedMonth((m) => shiftMonthKey(m, 1))}
              aria-label="Next Month"
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSelectedMonth(getCurrentMonthKey())}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              This Month
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={matchMode}
              onChange={(e) => setMatchMode(e.target.value as 'scheduled' | 'fup_only')}
              aria-label="Due Match Mode"
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <option value="scheduled">FUP + Scheduled Recurring</option>
              <option value="fup_only">FUP Month Only</option>
            </select>

            <Button
              variant="primary"
              size="sm"
              onClick={handleFetchMonthlyDue}
              isLoading={isFetching}
              leftIcon={<RefreshCw className="w-4 h-4" />}
            >
              Fetch Monthly Due
            </Button>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl px-3 py-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>
            Isolated Monthly Tracker for <strong>{formatMonthLabel(selectedMonth)}</strong>: changes here are saved for this month only and will never modify your actual Policy Listing.
          </span>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {(
          [
            { key: 'due', label: 'Due / Pending', icon: Clock, color: 'text-amber-600 dark:text-amber-400' },
            { key: 'payment_received', label: 'Payment Received', icon: CreditCard, color: 'text-blue-600 dark:text-blue-400' },
            { key: 'paid', label: 'Paid', icon: CheckCircle2, color: 'text-emerald-600 dark:text-emerald-400' },
            { key: 'receipt_given', label: 'Receipt Given', icon: Receipt, color: 'text-purple-600 dark:text-purple-400' },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const s = stats[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setStatusFilter((prev) => (prev === item.key ? 'all' : item.key))}
              className={`p-3.5 rounded-2xl border text-left transition bg-white dark:bg-slate-900 ${
                statusFilter === item.key
                  ? 'border-blue-500 ring-1 ring-blue-500'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
                <span>{item.label}</span>
                <Icon className={`w-4 h-4 ${item.color}`} />
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="text-lg font-bold text-slate-900 dark:text-white">{s.count}</span>
                <span className="text-xs font-mono font-semibold text-slate-600 dark:text-slate-300">
                  {formatCurrency(s.amount)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'due', 'payment_received', 'paid', 'receipt_given'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold transition ${
                statusFilter === st
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {st === 'all' ? `All (${records.length})` : `${STATUS_META[st].label} (${stats[st].count})`}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search policy or customer..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none"
          />
        </div>
      </div>

      {/* Policy Due List */}
      {filteredRecords.length === 0 ? (
        <EmptyState
          icon={<CalendarCheck className="w-8 h-8" />}
          title={hasFetchedMonth ? 'No matching monthly dues' : `No dues loaded for ${formatMonthLabel(selectedMonth)}`}
          description={
            hasFetchedMonth
              ? 'Try clearing your search or status filter.'
              : 'Click "Fetch Monthly Due" above to load policies due in this month.'
          }
          actionLabel={!hasFetchedMonth ? 'Fetch Monthly Due' : undefined}
          onAction={!hasFetchedMonth ? handleFetchMonthlyDue : undefined}
        />
      ) : (
        <div className="space-y-3">
          {filteredRecords.map((rec) => {
            const meta = STATUS_META[rec.status];
            return (
              <div
                key={rec.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-sm text-slate-900 dark:text-white">
                        {rec.policyNumber}
                      </span>
                      <Badge variant={meta.variant} size="sm">
                        {meta.label}
                      </Badge>
                      <Badge variant="default" size="sm">
                        Plan {rec.planCode} • {rec.premiumMode}
                      </Badge>
                    </div>
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                      {rec.customerName}
                      {rec.mobileNumber && (
                        <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                          <Phone className="w-3 h-3" />
                          {rec.mobileNumber}
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="text-left sm:text-right">
                    <div className="text-base font-bold font-mono text-slate-900 dark:text-white">
                      {formatCurrency(rec.dueAmount)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Due: {formatDate(rec.dueDate)}
                    </div>
                  </div>
                </div>

                {/* Phase Details Strip */}
                {(rec.paymentReceivedAt || rec.paidAt || rec.receiptGivenAt) && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                    <div>
                      <span className="font-semibold text-blue-600 dark:text-blue-400 block">1. Payment Received</span>
                      <span>
                        {rec.paymentReceivedAt ? formatDate(rec.paymentReceivedAt) : '—'}
                        {rec.paymentMode ? ` • ${rec.paymentMode}` : ''}
                        {rec.paymentReference ? ` (${rec.paymentReference})` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400 block">2. Paid for Month</span>
                      <span>
                        {rec.paidAt ? formatDate(rec.paidAt) : '—'}
                        {rec.paidReference ? ` • Ref: ${rec.paidReference}` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="font-semibold text-purple-600 dark:text-purple-400 block">3. Receipt Given</span>
                      <span>
                        {rec.receiptGivenAt ? formatDate(rec.receiptGivenAt) : '—'}
                        {rec.receiptNumber ? ` • #${rec.receiptNumber}` : ''}
                        {rec.receiptMode ? ` (${rec.receiptMode})` : ''}
                      </span>
                    </div>
                  </div>
                )}

                {/* Phase Action Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-2">
                    {rec.status === 'due' && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => requestPhaseTransition(rec, 'payment_received')}
                        leftIcon={<CreditCard className="w-3.5 h-3.5" />}
                        className="!bg-blue-600 hover:!bg-blue-700 !text-white !border-blue-600 shadow-xs"
                      >
                        Mark Payment Received
                      </Button>
                    )}
                    {rec.status === 'payment_received' && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => requestPhaseTransition(rec, 'paid')}
                        leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                        className="!bg-emerald-600 hover:!bg-emerald-700 !text-white !border-emerald-600 shadow-xs"
                      >
                        Mark Paid
                      </Button>
                    )}
                    {rec.status === 'paid' && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => requestPhaseTransition(rec, 'receipt_given')}
                        leftIcon={<Receipt className="w-3.5 h-3.5" />}
                        className="!bg-purple-600 hover:!bg-purple-700 !text-white !border-purple-600 shadow-xs"
                      >
                        Mark Receipt Given
                      </Button>
                    )}
                  </div>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditingRecord({ ...rec })}
                    leftIcon={<Edit3 className="w-3.5 h-3.5" />}
                  >
                    Edit Details
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Edit All Phase Details Modal */}
      <Modal
        isOpen={Boolean(editingRecord)}
        onClose={() => setEditingRecord(null)}
        title={editingRecord ? `Edit Phase Details — ${editingRecord.policyNumber}` : 'Edit Phase Details'}
        maxWidth="lg"
      >
        {editingRecord && (
          <div className="space-y-4">
            <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 p-3 rounded-xl flex items-center justify-between">
              <div>
                <div className="font-bold text-slate-900 dark:text-white">{editingRecord.customerName}</div>
                <div>Month: {formatMonthLabel(editingRecord.monthKey)}</div>
              </div>
              <div className="font-mono font-bold text-sm text-slate-900 dark:text-white">
                {formatCurrency(editingRecord.dueAmount)}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Current Phase Status
              </label>
              <select
                value={editingRecord.status}
                onChange={(e) =>
                  setEditingRecord({ ...editingRecord, status: e.target.value as MonthlyDueStatus })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="due">Due</option>
                <option value="payment_received">Payment Received</option>
                <option value="paid">Paid for Month</option>
                <option value="receipt_given">Receipt Given</option>
              </select>
            </div>

            {/* Phase 1: Payment Received */}
            <div className="p-3 rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 space-y-2">
              <div className="text-xs font-bold text-blue-700 dark:text-blue-300">Phase 1: Payment Received Details</div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={editingRecord.paymentReceivedAt || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, paymentReceivedAt: e.target.value })}
                  aria-label="Payment Received Date"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
                <select
                  value={editingRecord.paymentMode || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, paymentMode: e.target.value })}
                  aria-label="Payment Mode"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  <option value="">Mode...</option>
                  <option value="Cash">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="Cheque">Cheque</option>
                  <option value="Online">Online</option>
                  <option value="NACH">NACH</option>
                </select>
                <input
                  type="number"
                  value={editingRecord.receivedAmount ?? ''}
                  onChange={(e) =>
                    setEditingRecord({ ...editingRecord, receivedAmount: parseFloat(e.target.value) || 0 })
                  }
                  placeholder="Received Amount"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
                <input
                  type="text"
                  value={editingRecord.paymentReference || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, paymentReference: e.target.value })}
                  placeholder="Ref / UTR / Cheque No."
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>
              <input
                type="text"
                value={editingRecord.paymentNotes || ''}
                onChange={(e) => setEditingRecord({ ...editingRecord, paymentNotes: e.target.value })}
                placeholder="Payment received notes..."
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
              />
            </div>

            {/* Phase 2: Paid for that month */}
            <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-2">
              <div className="text-xs font-bold text-emerald-700 dark:text-emerald-300">Phase 2: Paid for Month Details</div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={editingRecord.paidAt || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, paidAt: e.target.value })}
                  aria-label="Paid Date"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
                <input
                  type="number"
                  value={editingRecord.paidAmount ?? ''}
                  onChange={(e) =>
                    setEditingRecord({ ...editingRecord, paidAmount: parseFloat(e.target.value) || 0 })
                  }
                  placeholder="Paid Amount"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={editingRecord.paidReference || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, paidReference: e.target.value })}
                  placeholder="LIC Payment Ref / Txn ID"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
                <input
                  type="text"
                  value={editingRecord.paidNotes || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, paidNotes: e.target.value })}
                  placeholder="Paid notes..."
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>
            </div>

            {/* Phase 3: Receipt Given */}
            <div className="p-3 rounded-xl border border-purple-200 dark:border-purple-900/60 bg-purple-50/40 dark:bg-purple-950/20 space-y-2">
              <div className="text-xs font-bold text-purple-700 dark:text-purple-300">Phase 3: Receipt Given Details</div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={editingRecord.receiptGivenAt || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, receiptGivenAt: e.target.value })}
                  aria-label="Receipt Given Date"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
                <input
                  type="text"
                  value={editingRecord.receiptNumber || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, receiptNumber: e.target.value })}
                  placeholder="Receipt Number"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={editingRecord.receiptMode || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, receiptMode: e.target.value })}
                  aria-label="Receipt Delivery Mode"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  <option value="">Delivery Mode...</option>
                  <option value="WhatsApp">WhatsApp</option>
                  <option value="Hand-delivered">Hand-delivered</option>
                  <option value="Print">Print</option>
                  <option value="Email">Email</option>
                </select>
                <input
                  type="text"
                  value={editingRecord.receiptNotes || ''}
                  onChange={(e) => setEditingRecord({ ...editingRecord, receiptNotes: e.target.value })}
                  placeholder="Receipt notes..."
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={() => setEditingRecord(null)}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" onClick={handleSaveEditedDetailsClick}>
                Save Changes
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Quick Phase Transition Confirmation Popup (with editable date) */}
      <Modal
        isOpen={Boolean(phaseConfirm)}
        onClose={() => !isSaving && setPhaseConfirm(null)}
        title={phaseConfirm?.title || 'Confirm Phase Update'}
        maxWidth="sm"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPhaseConfirm(null)}
              disabled={isSaving}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleConfirmPhaseTransition}
              disabled={isSaving}
              className={phaseConfirm?.buttonClass || ''}
            >
              {isSaving ? 'Saving...' : phaseConfirm?.confirmLabel || 'Confirm'}
            </Button>
          </div>
        }
      >
        {phaseConfirm && (
          <div className="space-y-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {phaseConfirm.record.policyNumber}
                </span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {formatCurrency(phaseConfirm.record.dueAmount)}
                </span>
              </div>
              <div className="text-slate-600 dark:text-slate-300 font-medium">
                {phaseConfirm.record.customerName}
              </div>
              <div className="text-slate-500 dark:text-slate-400">
                Month: {formatMonthLabel(selectedMonth)}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {phaseConfirm.dateLabel}
              </label>
              <input
                type="date"
                value={phaseConfirm.selectedDate}
                onChange={(e) =>
                  setPhaseConfirm({ ...phaseConfirm, selectedDate: e.target.value })
                }
                aria-label={phaseConfirm.dateLabel}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Defaulted to today&apos;s date. You can edit it if needed.
              </p>
            </div>
          </div>
        )}
      </Modal>

      {/* Confirmation Popup for Edit Details */}
      <ConfirmDialog
        isOpen={Boolean(pendingConfirm)}
        onClose={() => setPendingConfirm(null)}
        onConfirm={handleConfirmSave}
        title={pendingConfirm?.title || 'Confirm Action'}
        message={pendingConfirm?.message || ''}
        confirmLabel={isSaving ? 'Saving...' : pendingConfirm?.confirmLabel || 'Confirm'}
      />
    </div>
  );
}

export default MonthlyDuePage;
