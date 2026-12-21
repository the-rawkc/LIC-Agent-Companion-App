import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { db } from '@/db/database';
import { customerRepository } from '@/db/repositories/customerRepository';
import { PoliciesPage } from '@/pages/PoliciesPage';
import { MonthlyDuePage } from '@/pages/MonthlyDuePage';
import { ProfilePage } from '@/pages/ProfilePage';
import { profileRepository } from '@/db/repositories/profileRepository';
import { monthlyDueRepository, isPolicyDueInMonth } from '@/db/repositories/monthlyDueRepository';
import { d1SyncService } from '@/services/cloud/d1SyncService';
import type { Policy, Customer } from '@/types';

describe('New Features & Fixes Verification', () => {
  beforeEach(async () => {
    await db.policies.clear();
    await db.customers.clear();
    await db.reminders.clear();
    await db.monthlyDues.clear();
    await db.auditLogs.clear();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('removes the Paid tag from the policies box on PoliciesPage', async () => {
    const cust: Customer = {
      id: 'c1',
      displayName: 'Amit Verma',
      normalizedName: 'amit verma',
      mobileNumber: '9876543210',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const policy: Policy = {
      id: 'p1',
      policyNumber: '123456789',
      customerId: 'c1',
      customerName: 'Amit Verma',
      planCode: '914',
      sumAssured: 500000,
      commencementDate: '2022-01-15',
      premiumMode: 'Yearly',
      firstUnpaidPremiumDate: '2026-12-15',
      premiumAmount: 24000,
      maturityDate: '2042-01-15',
      recordStatus: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await db.customers.add(cust);
    await db.policies.add(policy);

    render(
      <BrowserRouter>
        <PoliciesPage />
      </BrowserRouter>
    );

    expect(await screen.findByText('123456789')).toBeInTheDocument();
    expect(screen.queryByTitle('Mark premium paid and advance next F.U.P.')).not.toBeInTheDocument();
  });

  it('keeps two people with the same name distinct when mobile number or address differs', async () => {
    const now = new Date().toISOString();
    const c1: Customer = {
      id: 'c-del',
      displayName: 'Ramesh Kumar',
      normalizedName: 'ramesh kumar',
      mobileNumber: '9876543210',
      address: 'Delhi',
      createdAt: now,
      updatedAt: now,
    };
    const c2: Customer = {
      id: 'c-mum',
      displayName: 'Ramesh Kumar',
      normalizedName: 'ramesh kumar',
      mobileNumber: '9123456789',
      address: 'Mumbai',
      createdAt: now,
      updatedAt: now,
    };
    const p1: Policy = {
      id: 'pol-1',
      policyNumber: '111111111',
      customerId: 'c-del',
      customerName: 'Ramesh Kumar',
      planCode: '914',
      sumAssured: 200000,
      commencementDate: '2020-05-01',
      premiumMode: 'Yearly',
      firstUnpaidPremiumDate: '2026-05-01',
      premiumAmount: 10000,
      maturityDate: '2040-05-01',
      recordStatus: 'active',
      createdAt: now,
      updatedAt: now,
    };
    const p2: Policy = {
      id: 'pol-2',
      policyNumber: '222222222',
      customerId: 'c-mum',
      customerName: 'Ramesh Kumar',
      planCode: '915',
      sumAssured: 300000,
      commencementDate: '2021-06-01',
      premiumMode: 'Half-Yearly',
      firstUnpaidPremiumDate: '2026-06-01',
      premiumAmount: 15000,
      maturityDate: '2041-06-01',
      recordStatus: 'active',
      createdAt: now,
      updatedAt: now,
    };

    await db.customers.bulkAdd([c1, c2]);
    await db.policies.bulkAdd([p1, p2]);

    const summary = await customerRepository.getAllWithSummary();
    expect(summary).toHaveLength(2);
    expect(summary.map((c) => c.mobileNumber).sort()).toEqual(['9123456789', '9876543210']);
  });

  it('fetches monthly due, tracks all 3 phases with confirmation popups, and leaves main policy listing untouched', async () => {
    const now = new Date().toISOString();
    const policy: Policy = {
      id: 'p-due-1',
      policyNumber: '998877665',
      customerId: 'c-due-1',
      customerName: 'Suresh Nair',
      mobileNumber: '9800011223',
      planCode: '936',
      sumAssured: 1000000,
      commencementDate: '2022-12-10',
      premiumMode: 'Yearly',
      firstUnpaidPremiumDate: '2026-12-10',
      premiumAmount: 45000,
      maturityDate: '2042-12-10',
      recordStatus: 'active',
      createdAt: now,
      updatedAt: now,
    };
    await db.policies.add(policy);

    render(
      <BrowserRouter>
        <MonthlyDuePage />
      </BrowserRouter>
    );

    const monthInput = screen.getByLabelText('Select Month');
    fireEvent.change(monthInput, { target: { value: '2026-12' } });

    const fetchBtn = screen.getAllByRole('button', { name: /Fetch Monthly Due/i })[0];
    fireEvent.click(fetchBtn);

    expect(await screen.findByText('998877665')).toBeInTheDocument();
    expect(screen.getByText('Suresh Nair')).toBeInTheDocument();

    const todayDate = new Date();
    const todayIso = `${todayDate.getFullYear()}-${String(todayDate.getMonth() + 1).padStart(2, '0')}-${String(todayDate.getDate()).padStart(2, '0')}`;

    // Phase 1: Mark Payment Received -> Confirmation Popup with editable date defaulted to today
    const phase1Btn = screen.getByRole('button', { name: /Mark Payment Received/i });
    expect(phase1Btn.className).toContain('bg-blue-600');
    fireEvent.click(phase1Btn);
    expect(await screen.findByText(/Confirm: Mark as Payment Received/i)).toBeInTheDocument();
    const phase1DateInput = screen.getByLabelText('Payment Received Date') as HTMLInputElement;
    expect(phase1DateInput.value).toBe(todayIso);
    fireEvent.change(phase1DateInput, { target: { value: '2026-12-11' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm Payment Received/i }));

    // Phase 2: Mark Paid -> Confirmation Popup with editable date defaulted to today
    const markPaidBtn = await screen.findByRole('button', { name: /^Mark Paid$/i });
    expect(markPaidBtn.className).toContain('bg-emerald-600');
    fireEvent.click(markPaidBtn);
    expect(await screen.findByText(/Confirm: Mark as Paid/i)).toBeInTheDocument();
    const phase2DateInput = screen.getByLabelText('Paid Date') as HTMLInputElement;
    expect(phase2DateInput.value).toBe(todayIso);
    fireEvent.click(screen.getByRole('button', { name: /Confirm Paid/i }));

    // Phase 3: Mark Receipt Given -> Confirmation Popup with editable date defaulted to today
    const markReceiptBtn = await screen.findByRole('button', { name: /Mark Receipt Given/i });
    expect(markReceiptBtn.className).toContain('bg-purple-600');
    fireEvent.click(markReceiptBtn);
    expect(await screen.findByText(/Confirm: Mark Receipt Given/i)).toBeInTheDocument();
    const phase3DateInput = screen.getByLabelText('Receipt Given Date') as HTMLInputElement;
    expect(phase3DateInput.value).toBe(todayIso);
    fireEvent.click(screen.getByRole('button', { name: /Confirm Receipt Given/i }));

    await waitFor(async () => {
      const savedDue = await db.monthlyDues.get('2026-12_p-due-1');
      expect(savedDue?.status).toBe('receipt_given');
      expect(savedDue?.paymentReceivedAt).toBe('2026-12-11');
      expect(savedDue?.paidAt).toBe(todayIso);
      expect(savedDue?.receiptGivenAt).toBe(todayIso);
    });

    // Edit Details -> Confirmation Popup
    fireEvent.click(screen.getByRole('button', { name: /Edit Details/i }));
    const receiptInput = await screen.findByPlaceholderText('Receipt Number');
    fireEvent.change(receiptInput, { target: { value: 'RCPT-2026-01' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
    expect(await screen.findByText(/Confirm Phase Details Update/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Save Details/i }));

    await waitFor(async () => {
      const savedDue = await db.monthlyDues.get('2026-12_p-due-1');
      expect(savedDue?.receiptNumber).toBe('RCPT-2026-01');
    });

    // Main policy listing MUST remain 100% untouched!
    const actualPolicy = await db.policies.get('p-due-1');
    expect(actualPolicy?.firstUnpaidPremiumDate).toBe('2026-12-10');
    expect(actualPolicy?.recordStatus).toBe('active');
  }, 15000);

  it('preserves richest local device dataset during pullFromCloud when local has more policies than cloud', async () => {
    const now = new Date().toISOString();
    localStorage.setItem('lic_active_agency_code', 'AGENT99');
    localStorage.setItem('lic_session_pin', '1234');

    const localPolicies: Policy[] = [
      {
        id: 'lp-1',
        policyNumber: '100001',
        customerId: 'lc-1',
        customerName: 'Local One',
        planCode: '914',
        sumAssured: 100000,
        commencementDate: '2020-01-01',
        premiumMode: 'Yearly',
        firstUnpaidPremiumDate: '2026-01-01',
        premiumAmount: 5000,
        maturityDate: '2040-01-01',
        recordStatus: 'active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'lp-2',
        policyNumber: '100002',
        customerId: 'lc-2',
        customerName: 'Local Two',
        planCode: '915',
        sumAssured: 200000,
        commencementDate: '2021-01-01',
        premiumMode: 'Yearly',
        firstUnpaidPremiumDate: '2026-01-01',
        premiumAmount: 10000,
        maturityDate: '2041-01-01',
        recordStatus: 'active',
        createdAt: now,
        updatedAt: now,
      },
    ];

    const { getDatabase } = await import('@/db/database');
    const agentDb = getDatabase('AGENT99');
    await agentDb.policies.bulkPut(localPolicies);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          policies: [localPolicies[0]],
          customers: [],
          reminders: [],
          monthlyDues: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await d1SyncService.pullFromCloud('AGENT99', '1234');
    const countAfterPull = await agentDb.policies.count();
    expect(countAfterPull).toBe(2);

    fetchSpy.mockRestore();
  });

  it('opens ProfilePage cleanly and clears all agent data apart from agencyCode', async () => {
    localStorage.setItem('lic_active_agency_code', '08345678');
    sessionStorage.setItem('lic_active_agency_code', '08345678');

    await profileRepository.saveProfile({
      agencyCode: '08345678',
      fullName: 'Old Agent Name',
      branchName: 'Old Branch',
      mobileNumber: '9876543210',
      avatarUrl: 'data:image/jpeg;base64,fakeavatar',
    });

    const cleared = await profileRepository.clearProfileKeepAgencyCode('08345678');
    expect(cleared.agencyCode).toBe('08345678');
    expect(cleared.fullName).toBe('');
    expect(cleared.branchName).toBe('');
    expect(cleared.mobileNumber).toBe('');
    expect(cleared.avatarUrl).toBeUndefined();

    render(
      <BrowserRouter>
        <ProfilePage />
      </BrowserRouter>
    );

    expect(await screen.findByText(/Agent Profile & Identity/i)).toBeInTheDocument();
    expect(screen.getByText(/Active Personal Account: 08345678/i)).toBeInTheDocument();
  });

  it('produces identical due policy lists between PoliciesPage Due This Month filter and MonthlyDueRepository', async () => {
    const now = new Date();
    const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const prevDate = new Date(now.getFullYear(), now.getMonth() - 6, 15);
    const prevFup = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}-15`;
    const createdNow = now.toISOString();

    const pDirectDue: Policy = {
      id: 'p-sync-due-1',
      policyNumber: '111111111',
      customerId: 'c1',
      customerName: 'Direct Month Due',
      planCode: '914',
      sumAssured: 200000,
      commencementDate: '2022-01-01',
      premiumMode: 'Yearly',
      firstUnpaidPremiumDate: `${monthKey}-10`,
      premiumAmount: 10000,
      maturityDate: '2042-01-01',
      recordStatus: 'active',
      createdAt: createdNow,
      updatedAt: createdNow,
    };

    const pScheduledHalfYearly: Policy = {
      id: 'p-sync-due-2',
      policyNumber: '222222222',
      customerId: 'c2',
      customerName: 'Scheduled HalfYearly Due',
      planCode: '815',
      sumAssured: 300000,
      commencementDate: '2021-01-15',
      premiumMode: 'Half-Yearly',
      firstUnpaidPremiumDate: prevFup,
      premiumAmount: 8000,
      maturityDate: '2041-01-15',
      recordStatus: 'due',
      createdAt: createdNow,
      updatedAt: createdNow,
    };

    const pClaimedExcluded: Policy = {
      id: 'p-sync-due-3',
      policyNumber: '333333333',
      customerId: 'c3',
      customerName: 'Claimed Policy',
      planCode: '815',
      sumAssured: 300000,
      commencementDate: '2021-01-15',
      premiumMode: 'Yearly',
      firstUnpaidPremiumDate: `${monthKey}-20`,
      premiumAmount: 8000,
      maturityDate: '2041-01-15',
      recordStatus: 'claimed',
      createdAt: createdNow,
      updatedAt: createdNow,
    };

    await db.policies.bulkPut([pDirectDue, pScheduledHalfYearly, pClaimedExcluded]);

    const monthlyDueRecords = await monthlyDueRepository.fetchMonthlyDues(monthKey, 'scheduled');
    const monthlyDuePolicyIds = monthlyDueRecords.map((r) => r.policyId).sort();

    const policiesFilteredByDueThisMonth = (await db.policies.toArray())
      .filter((p) => isPolicyDueInMonth(p, monthKey, 'scheduled'))
      .map((p) => p.id)
      .sort();

    expect(policiesFilteredByDueThisMonth).toEqual(['p-sync-due-1', 'p-sync-due-2']);
    expect(monthlyDuePolicyIds).toEqual(policiesFilteredByDueThisMonth);
  });
});
