import { settingsRepository } from './settingsRepository';
import { d1SyncService } from '@/services/cloud/d1SyncService';

export interface AgentProfile {
  fullName: string;
  agencyCode: string;
  branchName: string;
  branchCode: string;
  division: string;
  mobileNumber: string;
  whatsappNumber: string;
  email: string;
  clubMembership: string;
  developmentOfficerName: string;
  developmentOfficerMobile: string;
  agencyStartDate: string;
  officeAddress: string;
  whatsappSignature: string;
  avatarUrl?: string;
  updatedAt: string;
}

export const DEFAULT_PROFILE: AgentProfile = {
  fullName: '',
  agencyCode: '',
  branchName: '',
  branchCode: '',
  division: '',
  mobileNumber: '',
  whatsappNumber: '',
  email: '',
  clubMembership: '',
  developmentOfficerName: '',
  developmentOfficerMobile: '',
  agencyStartDate: '',
  officeAddress: '',
  whatsappSignature: '',
  avatarUrl: undefined,
  updatedAt: new Date().toISOString(),
};

export const profileRepository = {
  async getProfile(): Promise<AgentProfile> {
    const saved = await settingsRepository.get<AgentProfile | null>('agent_profile', null);

    // Retrieve active logged in agent account from session/local storage
    let activeAgency = '';
    try {
      const sessionAgency =
        typeof window !== 'undefined'
          ? sessionStorage.getItem('lic_active_agency_code') || localStorage.getItem('lic_active_agency_code')
          : '';
      if (sessionAgency) activeAgency = sessionAgency;
      if (!activeAgency && typeof window !== 'undefined') {
        const stored = localStorage.getItem('lic_companion_current_agent');
        if (stored) {
          const ag = JSON.parse(stored);
          activeAgency = ag.agencyCode || '';
        }
      }
    } catch {}

    const legacyCode = await settingsRepository.get<string>('agency_code', '');
    const resolvedAgency = saved?.agencyCode || activeAgency || legacyCode || DEFAULT_PROFILE.agencyCode;

    if (!saved) {
      return {
        ...DEFAULT_PROFILE,
        agencyCode: resolvedAgency,
      };
    }

    return {
      ...DEFAULT_PROFILE,
      ...saved,
      agencyCode: resolvedAgency,
    };
  },

  async saveProfile(profile: Partial<AgentProfile>): Promise<AgentProfile> {
    const current = await this.getProfile();
    const updated: AgentProfile = {
      ...current,
      ...profile,
      updatedAt: new Date().toISOString(),
    };

    await settingsRepository.set('agent_profile', updated);

    // Keep legacy keys in sync
    if (updated.agencyCode) {
      await settingsRepository.set('agency_code', updated.agencyCode);
    }
    await settingsRepository.set('agent_name', updated.fullName || '');

    if (typeof window !== 'undefined') {
      try {
        const code = updated.agencyCode?.trim().toUpperCase();
        if (code) {
          const regRaw = localStorage.getItem('lic_agent_accounts_registry');
          if (regRaw) {
            const regList = JSON.parse(regRaw);
            if (Array.isArray(regList)) {
              const ag = regList.find((a: any) => a.agencyCode?.toUpperCase() === code);
              if (ag) {
                ag.agentName = updated.fullName || '';
                ag.mobileNumber = updated.mobileNumber || '';
                localStorage.setItem('lic_agent_accounts_registry', JSON.stringify(regList));
              }
            }
          }
          const curRaw = localStorage.getItem('lic_companion_current_agent');
          if (curRaw) {
            const cur = JSON.parse(curRaw);
            if (cur.agencyCode?.toUpperCase() === code) {
              cur.agentName = updated.fullName || '';
              cur.mobileNumber = updated.mobileNumber || '';
              localStorage.setItem('lic_companion_current_agent', JSON.stringify(cur));
            }
          }
        }
      } catch {}

      window.dispatchEvent(
        new CustomEvent('lic_cloud_synced', {
          detail: { agencyCode: updated.agencyCode, profile: updated },
        })
      );
    }

    d1SyncService.triggerAutoSync(500);

    return updated;
  },

  async clearProfileKeepAgencyCode(explicitAgencyCode?: string): Promise<AgentProfile> {
    const current = await this.getProfile();
    const preservedAgencyCode = (explicitAgencyCode || current.agencyCode || '').trim().toUpperCase();
    const cleared: AgentProfile = {
      ...DEFAULT_PROFILE,
      agencyCode: preservedAgencyCode,
      updatedAt: new Date().toISOString(),
    };

    await settingsRepository.set('agent_profile', cleared);
    if (preservedAgencyCode) {
      await settingsRepository.set('agency_code', preservedAgencyCode);
    }
    await settingsRepository.set('agent_name', '');

    if (typeof window !== 'undefined') {
      try {
        const regRaw = localStorage.getItem('lic_agent_accounts_registry');
        if (regRaw) {
          const regList = JSON.parse(regRaw);
          if (Array.isArray(regList)) {
            const ag = regList.find((a: any) => a.agencyCode?.toUpperCase() === preservedAgencyCode);
            if (ag) {
              ag.agentName = '';
              ag.mobileNumber = '';
              localStorage.setItem('lic_agent_accounts_registry', JSON.stringify(regList));
            }
          }
        }
        const curRaw = localStorage.getItem('lic_companion_current_agent');
        if (curRaw) {
          const cur = JSON.parse(curRaw);
          if (cur.agencyCode?.toUpperCase() === preservedAgencyCode) {
            cur.agentName = '';
            cur.mobileNumber = '';
            localStorage.setItem('lic_companion_current_agent', JSON.stringify(cur));
          }
        }
      } catch {}

      window.dispatchEvent(
        new CustomEvent('lic_cloud_synced', {
          detail: { agencyCode: preservedAgencyCode, profile: cleared },
        })
      );
    }

    d1SyncService.triggerAutoSync(300);
    return cleared;
  },
};
