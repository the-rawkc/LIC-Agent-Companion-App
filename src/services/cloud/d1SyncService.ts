import { getDatabase, getLegacyDatabase, purgeOrphanCustomersFromDb } from '@/db/database';
import { settingsRepository } from '@/db/repositories/settingsRepository';
import { parseDateToISO } from '@/utils/formatters';
import type { Policy, Customer, Reminder, MonthlyDueRecord } from '@/types';

export interface SyncStatus {
  d1Ready: boolean;
  timestamp?: string;
  error?: string;
}

export interface SyncConfig {
  agencyCode: string;
  agentName: string;
  lastSyncAt: string | null;
  apiUrl: string;
}

let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;

async function compressAvatarDataUrl(dataUrl: string, maxDim = 256, quality = 0.75): Promise<string> {
  return new Promise((resolve) => {
    try {
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        return resolve(dataUrl);
      }
      const img = new Image();
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', quality));
        } else {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    } catch {
      resolve(dataUrl);
    }
  });
}

async function safeJson(res: Response): Promise<any> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!res.ok) {
      throw new Error(`Sync server returned HTTP ${res.status}: ${res.statusText || 'Service unavailable'}`);
    }
    throw new Error('Sync server returned non-JSON response. Check your server URL in Settings.');
  }
  return await res.json();
}

export const d1SyncService = {
  /**
   * Get API Base URL (env -> localStorage -> settings -> origin)
   */
  async getApiBaseUrl(): Promise<string> {
    // 1. Vite Environment Variable
    if (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_D1_API_URL) {
      return ((import.meta as any).env.VITE_D1_API_URL as string).trim().replace(/\/+$/, '');
    }
    // 2. Local device storage (persisted across sessions & reloads)
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('lic_d1_api_url');
      if (stored && stored.trim()) {
        return stored.trim().replace(/\/+$/, '');
      }
    }
    // 3. Settings repository
    try {
      const customUrl = await settingsRepository.get<string>('d1_api_url', '');
      if (customUrl && customUrl.trim()) {
        return customUrl.trim().replace(/\/+$/, '');
      }
    } catch {
      // ignore
    }
    // 4. Default to same-origin in browser
    if (typeof window !== 'undefined' && window.location.origin) {
      return window.location.origin;
    }
    return '';
  },

  /**
   * Update API Base URL
   */
  async setApiBaseUrl(url: string): Promise<void> {
    const cleaned = url.trim().replace(/\/+$/, '');
    if (typeof window !== 'undefined') {
      if (cleaned) {
        localStorage.setItem('lic_d1_api_url', cleaned);
      } else {
        localStorage.removeItem('lic_d1_api_url');
      }
    }
    try {
      await settingsRepository.set('d1_api_url', cleaned);
    } catch {
      // ignore
    }
  },

  /**
   * Check connection to Cloudflare D1
   */
  async checkConnection(): Promise<SyncStatus> {
    try {
      const base = await this.getApiBaseUrl();
      const res = await fetch(`${base}/api/sync/status`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        return { d1Ready: false, error: `HTTP ${res.status}: ${res.statusText}` };
      }
      const data = await safeJson(res);
      return { d1Ready: Boolean(data.d1Ready), timestamp: data.timestamp };
    } catch (err: any) {
      return { d1Ready: false, error: err.message || 'Cannot reach Cloudflare sync server.' };
    }
  },

  /**
   * Authenticate or register an Agency Code with PIN
   */
  async authenticate(
    agencyCode: string,
    pin: string,
    agentName?: string
  ): Promise<{ isNew: boolean; message: string; agentName?: string }> {
    const sanitized = agencyCode.trim().toUpperCase();
    const base = await this.getApiBaseUrl();
    const res = await fetch(`${base}/api/sync/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agencyCode: sanitized, pin: pin.trim(), agentName: agentName?.trim() }),
    });

    const data = await safeJson(res);
    if (!res.ok) {
      throw new Error(data.error || 'Authentication failed.');
    }

    try {
      await settingsRepository.set('agency_code', agencyCode.trim());
      if (data.agentName) {
        await settingsRepository.set('agent_name', data.agentName);
      }
    } catch {
      // ignore
    }

    return { isNew: Boolean(data.isNew), message: data.message, agentName: data.agentName };
  },

  /**
   * Push all local policies, customers, reminders, and profile to Cloudflare D1
   */
  async pushToCloud(
    agencyCode: string,
    pin: string
  ): Promise<{ syncedAt: string; counts: { policies: number; customers: number; reminders: number } }> {
    const sanitized = agencyCode.trim().toUpperCase();
    const base = await this.getApiBaseUrl();
    const targetDb = getDatabase(sanitized);

    // Load local records from the agent's database
    const policies = await targetDb.policies.toArray();
    const customers = await targetDb.customers.toArray();
    const reminders = await targetDb.reminders.toArray();
    const monthlyDues = await targetDb.monthlyDues.toArray().catch(() => []);
    const profileItem = await targetDb.appSettings.get('agent_profile');
    let profile: any = profileItem?.value || null;
    if (!profile) {
      try {
        const legacyDb = getLegacyDatabase();
        const legacyItem = await legacyDb.appSettings.get('agent_profile');
        if (legacyItem?.value) profile = legacyItem.value;
      } catch {}
    }

    // Ensure avatar is compact thumbnail (~15-20KB) so it never breaches D1 payload size limits
    if (profile?.avatarUrl && profile.avatarUrl.length > 40000) {
      try {
        const compressed = await compressAvatarDataUrl(profile.avatarUrl);
        if (compressed) profile.avatarUrl = compressed;
      } catch {}
    }

    const lastAddedItem = await targetDb.appSettings.get('last_added_batch');
    const lastAddedBatch = lastAddedItem?.value || null;

    // Track deleted policies & customers so cloud replica stays in sync
    const deletedLogs = await targetDb.auditLogs.where({ entityType: 'policy', action: 'delete' }).toArray();
    const deletedPolicyIds = Array.from(new Set(deletedLogs.map((l) => l.entityId)));

    const deletedCustomerLogs = await targetDb.auditLogs.where({ entityType: 'customer', action: 'delete' }).toArray();
    const deletedCustomerIds = Array.from(new Set(deletedCustomerLogs.map((l) => l.entityId)));

    // Clean up orphan customers before pushing: only push customers with active policies
    const activeCustomerIds = new Set(policies.map((p) => p.customerId).filter(Boolean));
    const validCustomers = customers.filter(
      (c) => activeCustomerIds.has(c.id) && !deletedCustomerIds.includes(c.id)
    );

    // Strip bulky raw extraction caches to keep payload lightweight and avoid D1 SQL size limits
    const sanitizedPolicies = policies.map((p) => {
      const { rawExtractedValues, extractionWarnings, ...rest } = p;
      return rest;
    });

    const creds = this.getCredentials();
    const pinVal = (pin || creds.pin || '').trim();
    const pinHashVal = creds.pinHash || '';

    const res = await fetch(`${base}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agencyCode: sanitized,
        pin: pinVal,
        pinHash: pinHashVal,
        policies: sanitizedPolicies,
        customers: validCustomers,
        reminders,
        monthlyDues,
        profile,
        lastAddedBatch,
        deletedPolicyIds,
        deletedCustomerIds,
      }),
    });

    const data = await safeJson(res);
    if (!res.ok) {
      throw new Error(data.error || 'Failed to push data to Cloudflare D1.');
    }

    try {
      await targetDb.appSettings.put({
        key: 'last_cloud_sync',
        value: data.syncedAt,
        updatedAt: new Date().toISOString(),
      });
      const legacyDb = getLegacyDatabase();
      if (legacyDb.name !== targetDb.name) {
        await legacyDb.appSettings.put({
          key: 'last_cloud_sync',
          value: data.syncedAt,
          updatedAt: new Date().toISOString(),
        });
      }
    } catch {
      // ignore
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('lic_cloud_synced', {
          detail: { agencyCode: sanitized, syncedAt: data.syncedAt, counts: data.counts },
        })
      );
    }

    return {
      syncedAt: data.syncedAt,
      counts: data.counts,
    };
  },

  /**
   * Permanently clears all records for this agencyCode from Cloudflare D1
   */
  async resetCloudData(agencyCode: string, pin?: string): Promise<boolean> {
    const sanitized = agencyCode.trim().toUpperCase();
    const base = await this.getApiBaseUrl();
    const creds = this.getCredentials();
    const pinVal = (pin || creds.pin || '').trim();
    const pinHashVal = creds.pinHash || '';

    try {
      const res = await fetch(`${base}/api/sync/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agencyCode: sanitized,
          pin: pinVal,
          pinHash: pinHashVal,
        }),
      });

      const data = await safeJson(res);
      return Boolean(data.success);
    } catch (err) {
      console.warn('Cloud reset notice:', err);
      return false;
    }
  },

  /**
   * Pull all cloud policies, customers, and reminders for Agency Code and merge into local IndexedDB
   */
  async pullFromCloud(
    agencyCode: string,
    pin: string
  ): Promise<{
    policiesCount: number;
    customersCount: number;
    remindersCount: number;
    lastSyncAt?: string;
    agentName?: string;
    profile?: any;
  }> {
    const sanitized = agencyCode.trim().toUpperCase();
    const base = await this.getApiBaseUrl();
    const targetDb = getDatabase(sanitized);

    const creds = this.getCredentials();
    const pinVal = (pin || creds.pin || '').trim();
    const pinHashVal = creds.pinHash || '';

    const res = await fetch(`${base}/api/sync/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agencyCode: sanitized,
        pin: pinVal,
        pinHash: pinHashVal,
      }),
    });

    const data = await safeJson(res);
    if (!res.ok) {
      throw new Error(data.error || 'Failed to retrieve data from Cloudflare D1.');
    }

    const cloudPolicies: Policy[] = Array.isArray(data.policies) ? data.policies : [];
    const cloudCustomers: Customer[] = Array.isArray(data.customers) ? data.customers : [];
    const cloudReminders: Reminder[] = Array.isArray(data.reminders) ? data.reminders : [];
    const cloudMonthlyDues: MonthlyDueRecord[] = Array.isArray(data.monthlyDues) ? data.monthlyDues : [];
    const cloudProfile = data.profile || null;

    // Save cloud profile if available
    if (cloudProfile) {
      await targetDb.appSettings.put({
        key: 'agent_profile',
        value: cloudProfile,
        updatedAt: new Date().toISOString(),
      });
      if (cloudProfile.fullName) {
        await targetDb.appSettings.put({
          key: 'agent_name',
          value: cloudProfile.fullName,
          updatedAt: new Date().toISOString(),
        });
      }
      try {
        const legacyDb = getLegacyDatabase();
        if (legacyDb.name !== targetDb.name) {
          await legacyDb.appSettings.put({
            key: 'agent_profile',
            value: cloudProfile,
            updatedAt: new Date().toISOString(),
          });
        }
      } catch {}

      try {
        const stored = localStorage.getItem('lic_companion_current_agent');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed.agencyCode === sanitized) {
            if (cloudProfile.fullName) parsed.agentName = cloudProfile.fullName;
            if (cloudProfile.mobileNumber) parsed.mobileNumber = cloudProfile.mobileNumber;
            localStorage.setItem('lic_companion_current_agent', JSON.stringify(parsed));
          }
        }
        const regStored = localStorage.getItem('lic_companion_registered_agents');
        if (regStored) {
          const regList = JSON.parse(regStored);
          if (Array.isArray(regList)) {
            const ag = regList.find((a: any) => a.agencyCode === sanitized);
            if (ag) {
              if (cloudProfile.fullName) ag.agentName = cloudProfile.fullName;
              if (cloudProfile.mobileNumber) ag.mobileNumber = cloudProfile.mobileNumber;
              localStorage.setItem('lic_companion_registered_agents', JSON.stringify(regList));
            }
          }
        }
      } catch {}
    }

    // 1. If cloud is empty and this was an explicit reset from server, mirror 0 state locally
    const localPolicies = await targetDb.policies.toArray();
    if (cloudPolicies.length === 0) {
      if (data.isReset === true || localPolicies.length === 0) {
        await targetDb.transaction('rw', [targetDb.policies, targetDb.customers, targetDb.reminders, targetDb.appSettings], async () => {
          await targetDb.policies.clear();
          await targetDb.customers.clear();
          await targetDb.reminders.clear();
          await targetDb.appSettings.delete('last_added_batch');
          if (data.lastSyncAt) {
            await targetDb.appSettings.put({
              key: 'last_cloud_sync',
              value: data.lastSyncAt,
              updatedAt: new Date().toISOString(),
            });
          }
        });

        try {
          const legacyDb = getLegacyDatabase();
          if (legacyDb.name !== targetDb.name) {
            await legacyDb.policies.clear();
            await legacyDb.customers.clear();
            await legacyDb.reminders.clear();
          }
        } catch {}
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('lic_cloud_synced', {
            detail: {
              agencyCode: sanitized,
              syncedAt: data.lastSyncAt,
              counts: { policies: localPolicies.length, customers: cloudCustomers.length, reminders: cloudReminders.length },
              profile: cloudProfile,
            },
          })
        );
      }

      return {
        policiesCount: localPolicies.length,
        customersCount: cloudCustomers.length,
        remindersCount: cloudReminders.length,
        lastSyncAt: data.lastSyncAt,
      };
    }

    // 2. Reconcile existing local policies by policyNumber so FUP updates and new policies merge cleanly across devices
    const localPolicyByNumber = new Map<string, Policy>();
    for (const lp of localPolicies) {
      const cleanNum = lp.policyNumber.replace(/[^0-9]/g, '').trim();
      if (cleanNum) {
        localPolicyByNumber.set(cleanNum, lp);
        localPolicyByNumber.set(cleanNum.replace(/^0+/, ''), lp);
      }
    }

    const newlyPulledPolicies: Policy[] = [];
    const policiesToPut: Policy[] = [];
    for (const cp of cloudPolicies) {
      const cleanCpNum = cp.policyNumber.replace(/[^0-9]/g, '').trim();
      const existing = cleanCpNum
        ? localPolicyByNumber.get(cleanCpNum) || localPolicyByNumber.get(cleanCpNum.replace(/^0+/, ''))
        : null;

      if (existing) {
        // Parse dates to ISO to prevent string comparison bugs between 'DD/MM/YYYY' and 'YYYY-MM-DD'
        const existingFupIso = parseDateToISO(existing.firstUnpaidPremiumDate || existing.commencementDate) || '';
        const cloudFupIso = parseDateToISO(cp.firstUnpaidPremiumDate || cp.commencementDate) || '';
        const isCloudNewer = Boolean(cp.updatedAt && (!existing.updatedAt || cp.updatedAt >= existing.updatedAt));

        let chosenFup = cp.firstUnpaidPremiumDate || existing.firstUnpaidPremiumDate;
        if (existingFupIso && cloudFupIso) {
          chosenFup = (cloudFupIso >= existingFupIso || isCloudNewer)
            ? cp.firstUnpaidPremiumDate
            : existing.firstUnpaidPremiumDate;
        }

        policiesToPut.push({
          ...existing,
          ...cp,
          id: existing.id,
          customerId: existing.customerId || cp.customerId,
          firstUnpaidPremiumDate: chosenFup,
          premiumMode: cp.premiumMode || existing.premiumMode,
          updatedAt: isCloudNewer ? (cp.updatedAt || new Date().toISOString()) : existing.updatedAt,
        });
      } else {
        policiesToPut.push(cp);
        newlyPulledPolicies.push(cp);
      }
    }

    // Reconcile and clean local orphan records ONLY when cloud has at least as many policies as local
    // (preserves richest device's data so it can be pushed up rather than truncated)
    const cloudPolicyIds = new Set(cloudPolicies.map((p) => p.id));
    const cloudPolicyNums = new Set(
      cloudPolicies.map((p) => p.policyNumber.replace(/[^0-9]/g, '').trim()).filter(Boolean)
    );
    const shouldPruneLocalOrphans = cloudPolicies.length >= localPolicies.length;
    const orphanPolicyIds = shouldPruneLocalOrphans
      ? localPolicies
          .filter((lp) => {
            const cleanNum = lp.policyNumber.replace(/[^0-9]/g, '').trim();
            return !cloudPolicyIds.has(lp.id) && !cloudPolicyNums.has(cleanNum);
          })
          .map((lp) => lp.id)
      : [];

    // Atomically merge records into local IndexedDB
    await targetDb.transaction('rw', [targetDb.policies, targetDb.customers, targetDb.reminders, targetDb.monthlyDues, targetDb.appSettings], async () => {
      if (cloudCustomers.length > 0) {
        await targetDb.customers.bulkPut(cloudCustomers);
      }
      if (policiesToPut.length > 0) {
        await targetDb.policies.bulkPut(policiesToPut);
      }
      if (orphanPolicyIds.length > 0) {
        await targetDb.policies.bulkDelete(orphanPolicyIds);
      }
      if (cloudReminders.length > 0) {
        await targetDb.reminders.bulkPut(cloudReminders);
      }
      if (cloudMonthlyDues.length > 0) {
        await targetDb.monthlyDues.bulkPut(cloudMonthlyDues);
      }
      if (data.lastAddedBatch) {
        await targetDb.appSettings.put({
          key: 'last_added_batch',
          value: data.lastAddedBatch,
          updatedAt: new Date().toISOString(),
        });
      } else if (newlyPulledPolicies.length > 0) {
        await targetDb.appSettings.put({
          key: 'last_added_batch',
          value: {
            timestamp: new Date().toISOString(),
            count: newlyPulledPolicies.length,
            policyNumbers: newlyPulledPolicies.map((p) => p.policyNumber),
            policies: newlyPulledPolicies.map((p) => ({
              id: p.id,
              policyNumber: p.policyNumber,
              customerName: p.customerName,
              premiumMode: p.premiumMode,
              firstUnpaidPremiumDate: p.firstUnpaidPremiumDate,
              commencementDate: p.commencementDate,
              createdAt: p.createdAt,
            })),
          },
          updatedAt: new Date().toISOString(),
        });
      }
      if (cloudProfile) {
        await targetDb.appSettings.put({
          key: 'agent_profile',
          value: cloudProfile,
          updatedAt: new Date().toISOString(),
        });
        if (cloudProfile.fullName) {
          await targetDb.appSettings.put({
            key: 'agent_name',
            value: cloudProfile.fullName,
            updatedAt: new Date().toISOString(),
          });
        }
      }
      if (data.lastSyncAt) {
        await targetDb.appSettings.put({
          key: 'last_cloud_sync',
          value: data.lastSyncAt,
          updatedAt: new Date().toISOString(),
        });
      }
    });

    // Clean up any orphan or duplicate customers who have 0 remaining policies
    await purgeOrphanCustomersFromDb(targetDb);
    try {
      const legacyDb = getLegacyDatabase();
      if (legacyDb.name !== targetDb.name) {
        await purgeOrphanCustomersFromDb(legacyDb);
      }
    } catch {}

    // Mirror to legacyDb so all databases on the device stay in 100% sync
    try {
      const legacyDb = getLegacyDatabase();
      if (legacyDb.name !== targetDb.name) {
        await legacyDb.transaction('rw', [legacyDb.policies, legacyDb.customers, legacyDb.reminders, legacyDb.appSettings], async () => {
          if (cloudCustomers.length > 0) await legacyDb.customers.bulkPut(cloudCustomers);
          if (policiesToPut.length > 0) await legacyDb.policies.bulkPut(policiesToPut);
          if (orphanPolicyIds.length > 0) await legacyDb.policies.bulkDelete(orphanPolicyIds);
          if (cloudReminders.length > 0) await legacyDb.reminders.bulkPut(cloudReminders);
          if (data.lastAddedBatch) {
            await legacyDb.appSettings.put({
              key: 'last_added_batch',
              value: data.lastAddedBatch,
              updatedAt: new Date().toISOString(),
            });
          }
        });
      }
    } catch {}

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('lic_cloud_synced', {
          detail: {
            agencyCode: sanitized,
            syncedAt: data.lastSyncAt,
            counts: {
              policies: cloudPolicies.length,
              customers: cloudCustomers.length,
              reminders: cloudReminders.length,
            },
          },
        })
      );
    }

    return {
      policiesCount: cloudPolicies.length,
      customersCount: cloudCustomers.length,
      remindersCount: cloudReminders.length,
      lastSyncAt: data.lastSyncAt,
      agentName: data.agentName,
      profile: cloudProfile,
    };
  },

  /**
   * Complete two-way sync:
   * 1. Authenticate with Cloudflare D1
   * 2. Pull all cloud records and merge into local IndexedDB
   * 3. Push local state up to Cloudflare D1
   */
  async fullTwoWaySync(
    agencyCode: string,
    pin: string,
    agentName?: string
  ): Promise<{
    pulledCount: number;
    pushedCount: number;
    syncedAt: string;
  }> {
    const sanitized = agencyCode.trim().toUpperCase();

    // 1. Authenticate / Register
    await this.authenticate(sanitized, pin, agentName);

    // 2. Pull from cloud and merge into local IndexedDB
    const pullResult = await this.pullFromCloud(sanitized, pin);

    // 3. Push local records up to Cloudflare D1
    const pushResult = await this.pushToCloud(sanitized, pin);

    return {
      pulledCount: pullResult.policiesCount,
      pushedCount: pushResult.counts.policies,
      syncedAt: pushResult.syncedAt,
    };
  },

  /**
   * Helper to retrieve currently authenticated agencyCode and pin/pinHash from any storage layer
   */
  getCredentials(): { agencyCode: string | null; pin: string | null; pinHash: string | null } {
    if (typeof window === 'undefined') return { agencyCode: null, pin: null, pinHash: null };
    const agencyCode =
      sessionStorage.getItem('lic_active_agency_code') ||
      localStorage.getItem('lic_active_agency_code') ||
      localStorage.getItem('lic_last_agency_code') ||
      null;
    const pin =
      sessionStorage.getItem('lic_session_pin') ||
      localStorage.getItem('lic_session_pin') ||
      null;

    let pinHash: string | null = null;
    try {
      const raw = localStorage.getItem('lic_agent_accounts_registry');
      if (raw && agencyCode) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const acc = parsed.find((a) => a.agencyCode.toUpperCase() === agencyCode.toUpperCase());
          if (acc?.pinHash) {
            pinHash = acc.pinHash;
          }
        }
      }
    } catch {}

    return { agencyCode, pin, pinHash };
  },

  /**
   * Automatically synchronize current agent data with Cloudflare D1 in background.
   * Debounced to batch rapid consecutive updates.
   */
  triggerAutoSync(delayMs = 1200): void {
    if (typeof window === 'undefined') return;
    const { agencyCode, pin, pinHash } = this.getCredentials();
    if (!agencyCode || (!pin && !pinHash)) return;

    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
    }

    autoSyncTimer = setTimeout(async () => {
      try {
        await this.pushToCloud(agencyCode, pin || '');
        console.log(`[CloudSync] Background sync successfully uploaded records for Agent ${agencyCode}`);
      } catch (err: any) {
        console.warn('[CloudSync] Background sync notice:', err?.message || err);
      }
    }, delayMs);
  },

  /**
   * Automatically pull from cloud on startup/online, and if local device has more records
   * than cloud (the richest device), push them up so all devices stay 100% uniform.
   */
  async autoSyncWithCloud(): Promise<void> {
    if (typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const { agencyCode, pin, pinHash } = this.getCredentials();
    if (!agencyCode || (!pin && !pinHash)) return;

    try {
      const sanitized = agencyCode.trim().toUpperCase();
      const targetDb = getDatabase(sanitized);
      const pullResult = await this.pullFromCloud(sanitized, pin || '');
      const localCount = await targetDb.policies.count();
      if (localCount > pullResult.policiesCount) {
        await this.pushToCloud(sanitized, pin || '');
      }
    } catch (err: any) {
      console.warn('[CloudSync] Startup sync notice:', err?.message || err);
    }
  },

  /**
   * Get sync configuration and state
   */
  async getSyncConfig(): Promise<SyncConfig> {
    const agencyCode = await settingsRepository.get<string>('agency_code', '');
    const agentName = await settingsRepository.get<string>('agent_name', '');
    const lastSyncAt = await settingsRepository.get<string | null>('last_cloud_sync', null);
    const apiUrl = await this.getApiBaseUrl();

    return { agencyCode, agentName, lastSyncAt, apiUrl };
  },
};
