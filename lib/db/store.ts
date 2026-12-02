import fs from 'fs';
import path from 'path';
import { prisma } from './prisma';
import {
  ClientConfig,
  CampaignConfig,
  CrmLeadItem,
  ProcessingJobItem,
  AuditLogItem,
  SystemSettingsConfig,
  ClientPromptVersion,
  AppUser,
} from '../types';
import { hashPassword } from '../security/session';
import {
  ALLOWED_QUEUE_QA_STATUSES,
  isAllowedQueueQaStatus,
  matchesQaStatusFilter,
  normalizeQaStatusLabel,
} from '../utils/qaStatuses';

export {
  ALLOWED_QUEUE_QA_STATUSES,
  isAllowedQueueQaStatus,
  matchesQaStatusFilter,
  normalizeQaStatusLabel,
};

const DATA_DIR = path.join(process.cwd(), '.data');
const STORE_FILE = path.join(DATA_DIR, 'db_store.json');

interface LocalStoreData {
  clients: ClientConfig[];
  campaigns: CampaignConfig[];
  leads: CrmLeadItem[];
  jobs: ProcessingJobItem[];
  auditLogs: AuditLogItem[];
  clientPrompts?: ClientPromptVersion[];
  dismissedLeadRefs?: string[];
  settings: SystemSettingsConfig;
  users?: AppUser[];
}

const DEFAULT_SETTINGS: SystemSettingsConfig = {
  id: 'global',
  crmEndpoint: '',
  crmApiKey: '',
  webhookSecret: '',
  crmWritebackUrl: '',
  sttProvider: 'gemini',
  sttApiKey: '',
  gcsBucketName: 'qtranscript-recordings',
  gcpProjectId: 'demandarm-ai-qa',
  gcpClientEmail: '',
  gcpPrivateKey: '',
  sttLanguageCode: 'en-US',
  sttModel: 'telephony',
  sttDiarizationEnabled: true,
  geminiApiKey: '',
  geminiModel: 'gemini-3.8-flash',
  geminiTemperature: 0.2,
  geminiMaxTokens: 4096,
  maxConcurrency: 3,
  autoSyncInterval: 15,
  autoGenerateTranscripts: true,
  autoQaEvaluation: false,
  isProcessingPaused: false,
  audioRetentionDays: 90,
  sttCostPerMinute: 0.016,
  geminiInputCostPer1M: 0.075,
  geminiOutputCostPer1M: 0.30,
  updatedAt: new Date().toISOString(),
};

const INITIAL_CLIENTS: ClientConfig[] = [];
const INITIAL_CAMPAIGNS: CampaignConfig[] = [];
const INITIAL_LEADS: CrmLeadItem[] = [];
const INITIAL_JOBS: ProcessingJobItem[] = [];
const INITIAL_AUDIT_LOGS: AuditLogItem[] = [];

function recordedAudioSeconds(job: ProcessingJobItem): number {
  if (job.audioDurationSeconds && job.audioDurationSeconds > 0) return job.audioDurationSeconds;
  if (job.rawTranscript?.durationSeconds && job.rawTranscript.durationSeconds > 0) return job.rawTranscript.durationSeconds;
  if (job.lead?.durationSeconds && job.lead.durationSeconds > 0) return job.lead.durationSeconds;
  return 0;
}

export function qaCategory(status: string | undefined | null): 'QUALIFIED' | 'NEEDS_REVIEW' | 'REJECTED' | 'PENDING' {
  const raw = (status || '').toString().trim().toUpperCase();
  if (raw.includes('DISQUALIFIED') || raw.includes('UNQUALIFIED') || raw.includes('REJECT')) return 'REJECTED';
  if (raw.includes('QUALIFIED')) return 'QUALIFIED';
  if (raw.includes('REVIEW')) return 'NEEDS_REVIEW';
  return 'PENDING';
}

export function isPendingCrmQa(lead?: { qaStatusCrm?: string; rawLeadData?: Record<string, any> } | null): boolean {
  const rawStatus = (
    lead?.qaStatusCrm ||
    lead?.rawLeadData?.qa_status ||
    lead?.rawLeadData?.quality_status ||
    ''
  ).toString().trim().toLowerCase();
  return rawStatus.includes('pending');
}

function effectiveQaLabel(job: { manualOverrideStatus?: string; qaStatus?: string; lead?: { qaStatusCrm?: string } }): string {
  return job.manualOverrideStatus || job.qaStatus || job.lead?.qaStatusCrm || '';
}

function asUtcDate(value: string | Date): Date {
  if (value instanceof Date) return value;
  const trimmed = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)) {
    return new Date(`${trimmed.replace(' ', 'T')}Z`);
  }
  return new Date(trimmed);
}

export function utcDateKey(value: string | Date | undefined): string {
  if (!value) return '';
  const date = asUtcDate(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  return date.toISOString().slice(0, 10);
}

export function currentUtcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getLeadTrueDate(lead: any): string {
  if (!lead) return '';
  const raw = lead.rawLeadData || {};
  const candidate =
    raw.created_at_utc ||
    raw.created_at ||
    raw.lead_date ||
    raw.call_date ||
    lead.createdAt ||
    lead.syncedAt ||
    '';
  return candidate instanceof Date ? candidate.toISOString() : String(candidate || '');
}

/**
 * Returns true if the lead's CRM created date matches the current UTC day.
 * Used by the automated pipeline so backdated leads are never auto-processed.
 */
export function isLeadFromToday(lead?: any): boolean {
  if (!lead) return false;
  const trueDate = getLeadTrueDate(lead);
  if (!trueDate) return false;
  return utcDateKey(trueDate) === currentUtcDay();
}

export function matchesDateRange(
  value: string | undefined,
  range: string | null | undefined,
  dateFrom?: string | null,
  dateTo?: string | null
): boolean {
  if (!value) return false;
  // If range is ALL (or empty) AND no custom date bounds → show everything
  if ((!range || range === 'ALL') && !dateFrom && !dateTo) return true;

  const date = asUtcDate(value);
  if (Number.isNaN(date.getTime())) return false;
  const targetKey = utcDateKey(value);
  const todayKey = currentUtcDay();

  if (range === 'custom' || range?.startsWith('custom:') || dateFrom || dateTo) {
    let from = dateFrom;
    let to = dateTo;
    if (range?.startsWith('custom:')) {
      const parts = range.split(':');
      from = parts[1] || from;
      to = parts[2] || to;
    }
    if (from && from.trim()) {
      const fromKey = from.trim().slice(0, 10);
      if (targetKey < fromKey) return false;
    }
    if (to && to.trim()) {
      const toKey = to.trim().slice(0, 10);
      if (targetKey > toKey) return false;
    }
    return true;
  }

  if (range === 'today') {
    return targetKey === todayKey;
  }
  if (range === 'yesterday') {
    const todayDate = dateFromKey(todayKey);
    const yestDate = new Date(Date.UTC(todayDate.getUTCFullYear(), todayDate.getUTCMonth(), todayDate.getUTCDate() - 1));
    const yesterdayKey = yestDate.toISOString().slice(0, 10);
    return targetKey === yesterdayKey;
  }
  if (range === 'monthly' || range === 'month') {
    return date.getTime() >= Date.now() - 30 * 24 * 60 * 60 * 1000;
  }
  if (!range) return true;
  const days = parseInt(range, 10);
  if (!days || Number.isNaN(days)) return true;
  return date.getTime() >= Date.now() - days * 24 * 60 * 60 * 1000;
}

function localDateKey(value: string | undefined): string {
  return utcDateKey(value);
}

function dateFromKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(Date.UTC(year, (month || 1) - 1, day || 1));
}

function safeParseJson<T>(val: any, fallback: T): T {
  if (!val) return fallback;
  if (typeof val === 'object') return val as T;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

function leadDetailPayload(lead: CrmLeadItem): string | null {
  const raw = lead.rawLeadData && typeof lead.rawLeadData === 'object' ? { ...lead.rawLeadData } : {};
  if (lead.recordings?.length) raw.recordings = lead.recordings;
  if (lead.recordingPath) raw.recordingPath = lead.recordingPath;
  if (lead.formData) raw.formData = lead.formData;
  if (lead.crmLeadId) raw.crmLeadId = lead.crmLeadId;
  if (lead.campaignId) raw.campaignId = lead.campaignId;
  if (lead.durationSeconds) raw.durationSeconds = lead.durationSeconds;
  if (lead.configurationStatus) raw.configurationStatus = lead.configurationStatus;
  return Object.keys(raw).length ? safeStringify(raw) : null;
}

function normalizeLegacyJobStatus(status: string | undefined, hasVerifiedTranscript?: boolean): ProcessingJobItem['status'] {
  if (status === 'QA_EVALUATING') {
    return hasVerifiedTranscript ? 'COMPLETED' : 'AI_VERIFYING';
  }
  return (status || 'PENDING') as ProcessingJobItem['status'];
}

function safeStringify(val: any): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

async function withDbTimeout<T>(promise: Promise<T>, timeoutMs: number = 2500): Promise<T | null> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const res = await Promise.race([promise, timeoutPromise]);
    return res;
  } catch {
    return null;
  } finally {
    clearTimeout(timer!);
  }
}

const globalForDbStore = globalThis as unknown as { __demandArmDbStore?: LocalDbStore };

export class LocalDbStore {
  private static instance: LocalDbStore;

  private data: LocalStoreData = {
    clients: [],
    campaigns: [],
    leads: [],
    jobs: [],
    auditLogs: [],
    clientPrompts: [],
    dismissedLeadRefs: [],
    settings: DEFAULT_SETTINGS,
  };

  private isDbInitialized = false;
  private configBackupImported = false;
  private directoryRefreshed = false;
  private isDbAvailable: boolean | null = null;
  private lastDbCheck: number = 0;
  private dbCheckCooldownMs: number = 60000;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private isWritingLocalFile = false;
  private pendingLocalWrite = false;

  private async isDatabaseReachable(): Promise<boolean> {
    const now = Date.now();
    if (this.isDbAvailable === false && now - this.lastDbCheck < this.dbCheckCooldownMs) {
      return false;
    }
    this.lastDbCheck = now;
    try {
      const ping = await withDbTimeout(prisma.$queryRaw`SELECT 1`, 1200);
      const ok = Boolean(ping);
      if (this.isDbAvailable !== ok) {
        if (!ok) {
          console.info('[Database] MySQL server is offline at localhost:3306. Operating safely using the local JSON store.');
        } else {
          console.info('✅ [Database] MySQL connection established at localhost:3306.');
        }
      }
      this.isDbAvailable = ok;
      return ok;
    } catch {
      if (this.isDbAvailable !== false) {
        console.info('[Database] MySQL server is offline at localhost:3306. Operating safely using the local JSON store.');
      }
      this.isDbAvailable = false;
      return false;
    }
  }

  private constructor() {
    this.init();
  }

  public static getInstance(): LocalDbStore {
    if (!globalForDbStore.__demandArmDbStore) {
      globalForDbStore.__demandArmDbStore = new LocalDbStore();
    }
    LocalDbStore.instance = globalForDbStore.__demandArmDbStore;
    return globalForDbStore.__demandArmDbStore;
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }

      if (fs.existsSync(STORE_FILE)) {
        const raw = fs.readFileSync(STORE_FILE, 'utf-8').trim();
        if (raw) {
          this.data = JSON.parse(raw);
          if (Array.isArray(this.data.leads)) {
            this.data.leads.forEach((l) => {
              const trueDate = getLeadTrueDate(l);
              if (trueDate && trueDate !== l.createdAt) {
                l.createdAt = trueDate;
              }
            });
          }
        }
      }
      if (!Array.isArray(this.data.dismissedLeadRefs)) this.data.dismissedLeadRefs = [];
      if (!Array.isArray(this.data.users) || this.data.users.length === 0) {
        this.seedDefaultUsers();
      }
    } catch (e) {
      console.error('Local JSON init fallback error:', e);
    }

    // Hydrate & Sync asynchronously from Prisma DB with timeout protection
    // Skip eager DB hydration/mirroring during `next build` static analysis to avoid parallel worker races.
    if (process.env.NEXT_PHASE !== 'phase-production-build') {
      this.syncFromDb().catch((err) => {
        console.warn('Failed async initial DB sync:', err);
      });
    }
  }

  public async syncFromDb(): Promise<void> {
    if (!(await this.isDatabaseReachable())) {
      this.dropDismissedLeads();
      this.isDbInitialized = true;
      return;
    }

    const localClients = [...(this.data.clients || [])];
    const localCampaigns = [...(this.data.campaigns || [])];
    const localPrompts = [...(this.data.clientPrompts || [])];
    const localLeads = [...(this.data.leads || [])];
    const localJobs = [...(this.data.jobs || [])];
    const localAudits = [...(this.data.auditLogs || [])];
    const localUsers = [...(this.data.users || [])];

    try {
      await this.mirrorMissingRecords({
        clients: localClients,
        campaigns: localCampaigns,
        prompts: localPrompts,
        leads: localLeads,
        jobs: localJobs,
        audits: localAudits,
        users: localUsers,
      });

      // System Settings
      const dbSettings = await withDbTimeout(prisma.systemSettings.findUnique({ where: { id: 'global' } }));
      if (dbSettings) {
        this.data.settings = {
          id: dbSettings.id,
          crmEndpoint: dbSettings.crmEndpoint,
          crmApiKey: dbSettings.crmApiKey,
          gcsBucketName: dbSettings.gcsBucketName,
          gcpProjectId: dbSettings.gcpProjectId,
          gcpClientEmail: dbSettings.gcpClientEmail,
          gcpPrivateKey: dbSettings.gcpPrivateKey,
          sttProvider: dbSettings.sttProvider || 'gemini',
          defaultSttProvider: dbSettings.sttProvider || 'gemini',
          sttApiKey: dbSettings.sttApiKey || '',
          assemblyAiApiKey: dbSettings.assemblyAiApiKey || '',
          sttLanguageCode: dbSettings.sttLanguageCode,
          sttModel: dbSettings.sttModel,
          sttDiarizationEnabled: dbSettings.sttDiarizationEnabled,
          geminiApiKey: dbSettings.geminiApiKey,
          geminiModel: dbSettings.geminiModel,
          geminiTemperature: dbSettings.geminiTemperature,
          geminiMaxTokens: dbSettings.geminiMaxTokens,
          maxConcurrency: dbSettings.maxConcurrency,
          autoSyncInterval: dbSettings.autoSyncInterval,
          autoGenerateTranscripts: dbSettings.autoGenerateTranscripts,
          autoQaEvaluation: dbSettings.autoQaEvaluation,
          isProcessingPaused: dbSettings.isProcessingPaused,
          webhookSecret: dbSettings.webhookSecret || '',
          crmWritebackUrl: dbSettings.crmWritebackUrl || '',
          audioRetentionDays: dbSettings.audioRetentionDays,
          sttCostPerMinute: dbSettings.sttCostPerMinute,
          geminiInputCostPer1M: dbSettings.geminiInputCostPer1M,
          geminiOutputCostPer1M: dbSettings.geminiOutputCostPer1M,
          updatedAt: dbSettings.updatedAt.toISOString(),
        };
      }

      // Clients
      const dbClients = await withDbTimeout(prisma.client.findMany({ include: { campaigns: true } }));
      if (dbClients && dbClients.length > 0) {
        const mappedClients = dbClients.map((c) => ({
          id: c.id,
          name: c.name,
          code: c.code,
          globalPrompt: c.globalPrompt,
          qualificationCriteria: c.qualificationCriteria,
          isActive: c.isActive,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        }));
        this.data.clients = this.mergeByKey(localClients, mappedClients, (client) => client.code.trim().toUpperCase());
      }

      // Campaigns
      const dbCampaigns = await withDbTimeout(prisma.campaign.findMany());
      if (dbCampaigns && dbCampaigns.length > 0) {
        const mappedCampaigns = dbCampaigns.map((cmp) => ({
          id: cmp.id,
          name: cmp.name,
          code: cmp.code,
          clientCode: cmp.clientCode,
          assetTitle: cmp.assetTitle,
          valueProps: safeParseJson<string[]>(cmp.valueProps, []),
          additionalEditingInstructions: cmp.additionalEditingInstructions,
          qualificationRulesOverride: cmp.qualificationRulesOverride || '',
          isActive: cmp.isActive,
          createdAt: cmp.createdAt.toISOString(),
          updatedAt: cmp.updatedAt.toISOString(),
        }));
        this.data.campaigns = this.mergeByKey(localCampaigns, mappedCampaigns, (campaign) => campaign.code.trim().toUpperCase());
      } else if (INITIAL_CAMPAIGNS.length > 0) {
        for (const cmp of INITIAL_CAMPAIGNS) {
          await this.persistCampaignToDb(cmp);
        }
      }

      // Client Prompt Versions
      const dbPrompts = await withDbTimeout(prisma.clientPromptVersion.findMany());
      if (dbPrompts && dbPrompts.length > 0) {
        const mappedPrompts = dbPrompts.map((p) => ({
          id: p.id,
          clientId: p.clientCode,
          clientCode: p.clientCode,
          promptType: 'TRANSCRIPT_EDITING' as const,
          promptText: p.promptText,
          qualificationCriteria: p.qualificationCriteria,
          version: p.version,
          createdBy: p.createdBy,
          createdAt: p.createdAt.toISOString(),
          isActive: true,
        }));
        this.data.clientPrompts = this.mergeByKey(localPrompts, mappedPrompts, (prompt) => prompt.id);
      }

      // CRM Leads
      const dbLeads = await withDbTimeout(prisma.crmLead.findMany(), 20000);
      if (dbLeads) {
        const mappedLeads = dbLeads.map((l) => {
          const raw = safeParseJson<any>(l.rawLeadData, null);
          return {
          id: l.id,
          leadRef: l.leadRef,
          clientCode: l.clientCode,
          campaignCode: l.campaignCode,
          campaignName: l.campaignName || '',
          agentId: l.agentId || '',
          agentName: l.agentName || '',
          contactName: l.contactName,
          companyName: l.companyName,
          companySize: l.companySize || '',
          industry: l.industry || '',
          country: l.country || '',
          jobTitle: l.jobTitle || '',
          email: l.email || '',
          phone: l.phone || '',
          recordingUrl: l.recordingUrl,
          qaStatusCrm: l.qaStatusCrm || 'Pending',
          rawLeadData: raw,
          recordings: Array.isArray(raw?.recordings) ? raw.recordings : undefined,
          syncedAt: l.syncedAt.toISOString(),
          createdAt: raw?.created_at_utc || raw?.created_at || raw?.lead_date || l.createdAt.toISOString(),
          updatedAt: l.updatedAt.toISOString(),
          };
        });
        this.data.leads = this.mergeByKey(localLeads, mappedLeads, (lead) => lead.leadRef);
      }

      // Processing Jobs
      const dbJobs = await withDbTimeout(prisma.processingJob.findMany(), 20000);
      if (dbJobs) {
        const mappedJobs = dbJobs.map((j) => {
          const verifiedTranscript = safeParseJson<any>((j as any).verifiedTranscript, (j as any).verifiedTranscript || undefined);
          return {
          id: j.id,
          leadId: j.leadId,
          leadRef: j.leadRef,
          status: normalizeLegacyJobStatus(j.status, Boolean(verifiedTranscript)),
          stepError: j.stepError || undefined,
          gcsAudioUri: j.gcsAudioUri || undefined,
          rawTranscript: safeParseJson<any>(j.rawTranscript, j.rawTranscript || undefined),
          editedTranscript: safeParseJson<any>(j.editedTranscript, j.editedTranscript || undefined),
          verifiedTranscript,
          verificationResult: safeParseJson<any>((j as any).verificationResult, undefined),
          promptVersionUsed: j.promptVersionUsed || undefined,
          qaStatus: (j.qaStatus as any) || undefined,
          qaResultJson: safeParseJson<any>(j.qaResultJson, j.qaResultJson || undefined),
          manualOverrideStatus: (j.manualOverrideStatus as any) || undefined,
          manualOverrideNotes: j.manualOverrideNotes || undefined,
          reviewedBy: j.reviewedBy || undefined,
          reviewedAt: j.reviewedAt ? j.reviewedAt.toISOString() : undefined,
          attempts: j.attempts,
          promptTokens: j.promptTokens || 0,
          completionTokens: j.completionTokens || 0,
          audioDurationSeconds: j.audioDurationSeconds || 0,
          processingDurationMs: j.processingDurationMs || 0,
          createdAt: j.createdAt.toISOString(),
          updatedAt: j.updatedAt.toISOString(),
          };
        });
        this.data.jobs = this.mergeByKey(localJobs, mappedJobs, (job) => job.id);
      }

      // Audit Logs
      const dbAuditLogs = await withDbTimeout(prisma.auditLog.findMany({ take: 300, orderBy: { timestamp: 'desc' } }));
      if (dbAuditLogs) {
        const mappedAudits = dbAuditLogs.map((a) => ({
          id: a.id,
          jobId: a.jobId || undefined,
          action: a.action,
          details: a.details,
          timestamp: a.timestamp.toISOString(),
        }));
        this.data.auditLogs = this.mergeByKey(localAudits, mappedAudits, (log) => log.id);
      }

      // Users from Database
      const dbUsers = await withDbTimeout(prisma.user.findMany());
      if (dbUsers && dbUsers.length > 0) {
        const mappedUsers: AppUser[] = dbUsers.map((u) => ({
          id: u.id,
          username: u.username,
          name: u.name,
          email: u.email || undefined,
          passwordHash: u.passwordHash,
          salt: u.salt,
          role: u.role as any,
          createdAt: u.createdAt.toISOString(),
          updatedAt: u.updatedAt.toISOString(),
        }));
        this.data.users = this.mergeByKey(this.data.users || [], mappedUsers, (u) => u.username.toLowerCase());
      }

      this.dropDismissedLeads();
      this.isDbInitialized = true;
      this.persistLocalFile();
    } catch (err) {
      console.error('Error syncing store from Prisma database:', err);
    }
  }

  private persistLocalFile() {
    // Debounce and write asynchronously so a large local backup (e.g. 10k+ leads) never blocks the Node event loop.
    if (this.persistTimer) {
      this.pendingLocalWrite = true;
      return;
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushLocalFileAsync();
    }, 1500);
    if (typeof this.persistTimer.unref === 'function') {
      this.persistTimer.unref();
    }
  }

  private async flushLocalFileAsync(): Promise<void> {
    if (this.isWritingLocalFile) {
      this.pendingLocalWrite = true;
      return;
    }
    this.isWritingLocalFile = true;
    this.pendingLocalWrite = false;
    try {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
      const payload = JSON.stringify(this.data);
      await fs.promises.writeFile(STORE_FILE, payload, 'utf-8');
    } catch (e) {
      console.error('Error writing store file backup:', e);
    } finally {
      this.isWritingLocalFile = false;
      if (this.pendingLocalWrite) {
        this.pendingLocalWrite = false;
        this.persistLocalFile();
      }
    }
  }

  private persist() {
    this.persistLocalFile();
  }

  private mergeByKey<T>(localRows: T[], databaseRows: T[], keyOf: (row: T) => string): T[] {
    const merged = new Map<string, T>();
    for (const row of databaseRows) merged.set(keyOf(row), row);
    for (const row of localRows) {
      const key = keyOf(row);
      if (!merged.has(key)) merged.set(key, row);
    }
    return Array.from(merged.values());
  }

  /**
   * Pulls client, campaign, and prompt rows that exist in the JSON backup
   * but are missing from the running store, then writes those rows to MySQL.
   * Does not rewrite the backup file.
   */
  public async ensureConfigBackupImported(): Promise<void> {
    if (this.configBackupImported) return;
    this.configBackupImported = true;
    if (this.data.clients.length > 0) return;
    try {
      if (!fs.existsSync(STORE_FILE)) return;
      const rawText = await fs.promises.readFile(STORE_FILE, 'utf-8');
      const parsed = JSON.parse(rawText) as Partial<LocalStoreData>;
      const fileClients = Array.isArray(parsed.clients) ? parsed.clients : [];
      const fileCampaigns = Array.isArray(parsed.campaigns) ? parsed.campaigns : [];
      const filePrompts = Array.isArray(parsed.clientPrompts) ? parsed.clientPrompts : [];

      for (const client of fileClients) {
        if (!client?.code) continue;
        const key = client.code.trim().toUpperCase();
        if (this.data.clients.some((row) => row.code.trim().toUpperCase() === key)) continue;
        this.data.clients.push(client);
        await this.persistClientToDb(client);
      }

      for (const campaign of fileCampaigns) {
        if (!campaign?.code) continue;
        const key = campaign.code.trim().toUpperCase();
        if (this.data.campaigns.some((row) => row.code.trim().toUpperCase() === key)) continue;
        this.data.campaigns.push(campaign);
        await this.persistCampaignToDb(campaign);
      }

      if (!this.data.clientPrompts) this.data.clientPrompts = [];
      for (const prompt of filePrompts) {
        if (!prompt?.id) continue;
        if (this.data.clientPrompts.some((row) => row.id === prompt.id)) continue;
        this.data.clientPrompts.push(prompt);
        await this.persistPromptVersionToDb(prompt);
      }
    } catch (err) {
      this.configBackupImported = false;
      console.error('Config backup import failed:', err);
    }
  }

  /** Merges MySQL client and campaign rows into memory so filters match the database. */
  public async refreshDirectoryFromDb(): Promise<void> {
    if (this.directoryRefreshed) return;
    this.directoryRefreshed = true;
    try {
      const beforeClients = this.data.clients.length;
      const beforeCampaigns = this.data.campaigns.length;
      const dbClients = await withDbTimeout(prisma.client.findMany());
      if (dbClients && dbClients.length > 0) {
        const mappedClients = dbClients.map((c) => ({
          id: c.id,
          name: c.name,
          code: c.code,
          globalPrompt: c.globalPrompt,
          qualificationCriteria: c.qualificationCriteria,
          isActive: c.isActive,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        }));
        this.data.clients = this.mergeByKey(this.data.clients, mappedClients, (client) => client.code.trim().toUpperCase());
      }

      const dbCampaigns = await withDbTimeout(prisma.campaign.findMany());
      if (dbCampaigns && dbCampaigns.length > 0) {
        const mappedCampaigns = dbCampaigns.map((cmp) => ({
          id: cmp.id,
          name: cmp.name,
          code: cmp.code,
          clientCode: cmp.clientCode,
          assetTitle: cmp.assetTitle,
          valueProps: safeParseJson<string[]>(cmp.valueProps, []),
          additionalEditingInstructions: cmp.additionalEditingInstructions,
          qualificationRulesOverride: cmp.qualificationRulesOverride || '',
          isActive: cmp.isActive,
          createdAt: cmp.createdAt.toISOString(),
          updatedAt: cmp.updatedAt.toISOString(),
        }));
        this.data.campaigns = this.mergeByKey(this.data.campaigns, mappedCampaigns, (campaign) => campaign.code.trim().toUpperCase());
      }

      if (this.data.clients.length !== beforeClients || this.data.campaigns.length !== beforeCampaigns) {
        this.persistLocalFile();
      }
    } catch (err) {
      this.directoryRefreshed = false;
      console.error('Directory refresh from MySQL failed:', err);
    }
  }

  /** Writes JSON-only records into MySQL without replacing rows already stored there. */
  private async mirrorMissingRecords(snapshot: {
    clients: ClientConfig[];
    campaigns: CampaignConfig[];
    prompts: ClientPromptVersion[];
    leads: CrmLeadItem[];
    jobs: ProcessingJobItem[];
    audits: AuditLogItem[];
    users?: AppUser[];
  }): Promise<void> {
    if (!this.isDbAvailable) return;
    try {
      const settingsRow = await prisma.systemSettings.findUnique({ where: { id: 'global' }, select: { id: true } });
      if (!settingsRow && this.data.settings) await this.persistSettingsToDb(this.data.settings);

      const clientCodes = new Set((await prisma.client.findMany({ select: { code: true } })).map((row) => row.code));
      for (const client of snapshot.clients) {
        if (!client?.code || clientCodes.has(client.code)) continue;
        await this.persistClientToDb(client);
        clientCodes.add(client.code);
      }

      const campaignCodes = new Set((await prisma.campaign.findMany({ select: { code: true } })).map((row) => row.code));
      for (const campaign of snapshot.campaigns) {
        if (!campaign?.code || campaignCodes.has(campaign.code)) continue;
        await this.persistCampaignToDb(campaign);
        campaignCodes.add(campaign.code);
      }

      const promptIds = new Set((await prisma.clientPromptVersion.findMany({ select: { id: true } })).map((row) => row.id));
      for (const prompt of snapshot.prompts) {
        if (!prompt?.id || promptIds.has(prompt.id)) continue;
        await this.persistPromptVersionToDb(prompt);
        promptIds.add(prompt.id);
      }

      const leadRefs = new Set((await prisma.crmLead.findMany({ select: { leadRef: true } })).map((row) => row.leadRef));
      for (const lead of snapshot.leads) {
        if (!lead?.leadRef || leadRefs.has(lead.leadRef)) continue;
        await this.persistLeadToDb(lead);
        leadRefs.add(lead.leadRef);
      }

      const jobIds = new Set((await prisma.processingJob.findMany({ select: { id: true } })).map((row) => row.id));
      for (const job of snapshot.jobs) {
        if (!job?.id || jobIds.has(job.id)) continue;
        await this.persistJobToDb(job);
        jobIds.add(job.id);
      }

      const auditIds = new Set((await prisma.auditLog.findMany({ select: { id: true } })).map((row) => row.id));
      for (const log of snapshot.audits) {
        if (!log?.id || auditIds.has(log.id)) continue;
        await this.persistAuditLogToDb(log);
      }

      if (snapshot.users && snapshot.users.length > 0) {
        const userNames = new Set((await prisma.user.findMany({ select: { username: true } })).map((row) => row.username.toLowerCase()));
        for (const user of snapshot.users) {
          if (!user?.username || userNames.has(user.username.toLowerCase())) continue;
          await this.persistUserToDb(user);
          userNames.add(user.username.toLowerCase());
        }
      }
    } catch {
      this.isDbAvailable = false;
    }
  }

  // Database Persistence Helpers
  private async persistSettingsToDb(settings: SystemSettingsConfig): Promise<void> {
    try {
      await prisma.systemSettings.upsert({
        where: { id: 'global' },
        update: {
          crmEndpoint: settings.crmEndpoint,
          crmApiKey: settings.crmApiKey,
          gcsBucketName: settings.gcsBucketName,
          gcpProjectId: settings.gcpProjectId,
          gcpClientEmail: settings.gcpClientEmail,
          gcpPrivateKey: settings.gcpPrivateKey,
          sttProvider: settings.sttProvider || settings.defaultSttProvider || 'gemini',
          sttApiKey: settings.sttApiKey || '',
          assemblyAiApiKey: settings.assemblyAiApiKey || '',
          sttLanguageCode: settings.sttLanguageCode,
          sttModel: settings.sttModel,
          sttDiarizationEnabled: settings.sttDiarizationEnabled,
          geminiApiKey: settings.geminiApiKey,
          geminiModel: settings.geminiModel,
          geminiTemperature: settings.geminiTemperature,
          geminiMaxTokens: settings.geminiMaxTokens,
          maxConcurrency: settings.maxConcurrency,
          autoSyncInterval: settings.autoSyncInterval,
          autoGenerateTranscripts: settings.autoGenerateTranscripts ?? true,
          autoQaEvaluation: Boolean(settings.autoQaEvaluation ?? false),
          isProcessingPaused: !!settings.isProcessingPaused,
          webhookSecret: settings.webhookSecret || '',
          crmWritebackUrl: settings.crmWritebackUrl || '',
          audioRetentionDays: settings.audioRetentionDays,
          sttCostPerMinute: settings.sttCostPerMinute,
          geminiInputCostPer1M: settings.geminiInputCostPer1M,
          geminiOutputCostPer1M: settings.geminiOutputCostPer1M,
        },
        create: {
          id: 'global',
          crmEndpoint: settings.crmEndpoint,
          crmApiKey: settings.crmApiKey,
          gcsBucketName: settings.gcsBucketName,
          gcpProjectId: settings.gcpProjectId,
          gcpClientEmail: settings.gcpClientEmail,
          gcpPrivateKey: settings.gcpPrivateKey,
          sttProvider: settings.sttProvider || settings.defaultSttProvider || 'gemini',
          sttApiKey: settings.sttApiKey || '',
          assemblyAiApiKey: settings.assemblyAiApiKey || '',
          sttLanguageCode: settings.sttLanguageCode,
          sttModel: settings.sttModel,
          sttDiarizationEnabled: settings.sttDiarizationEnabled,
          geminiApiKey: settings.geminiApiKey,
          geminiModel: settings.geminiModel,
          geminiTemperature: settings.geminiTemperature,
          geminiMaxTokens: settings.geminiMaxTokens,
          maxConcurrency: settings.maxConcurrency,
          autoSyncInterval: settings.autoSyncInterval,
          autoGenerateTranscripts: settings.autoGenerateTranscripts ?? true,
          autoQaEvaluation: Boolean(settings.autoQaEvaluation ?? false),
          isProcessingPaused: !!settings.isProcessingPaused,
          webhookSecret: settings.webhookSecret || '',
          crmWritebackUrl: settings.crmWritebackUrl || '',
          audioRetentionDays: settings.audioRetentionDays,
          sttCostPerMinute: settings.sttCostPerMinute,
          geminiInputCostPer1M: settings.geminiInputCostPer1M,
          geminiOutputCostPer1M: settings.geminiOutputCostPer1M,
        },
      });
    } catch (e) {
      console.error('Prisma persistSettings error:', e);
      throw e;
    }
  }

  /** Writes the current settings row and reports a database failure to the caller. */
  public async flushSettingsToDatabase(): Promise<void> {
    await this.persistSettingsToDb(this.data.settings);
  }

  private async persistClientToDb(client: ClientConfig): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      await prisma.client.upsert({
        where: { code: client.code },
        update: {
          name: client.name,
          globalPrompt: client.globalPrompt,
          qualificationCriteria: client.qualificationCriteria || '',
          isActive: client.isActive,
        },
        create: {
          id: client.id,
          name: client.name,
          code: client.code,
          globalPrompt: client.globalPrompt,
          qualificationCriteria: client.qualificationCriteria || '',
          isActive: client.isActive,
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      console.error('Prisma persistClient error:', e);
    }
  }

  private async persistCampaignToDb(cmp: CampaignConfig): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      const parent = this.data.clients.find((client) => client.code.trim().toUpperCase() === cmp.clientCode.trim().toUpperCase());
      if (parent) await this.persistClientToDb(parent);

      const updateData = {
        name: cmp.name,
        clientCode: cmp.clientCode,
        assetTitle: cmp.assetTitle,
        valueProps: safeStringify(cmp.valueProps),
        additionalEditingInstructions: cmp.additionalEditingInstructions,
        qualificationRulesOverride: cmp.qualificationRulesOverride || null,
        isActive: cmp.isActive,
      };

      const existingByCode = await prisma.campaign.findUnique({
        where: { code: cmp.code },
        select: { id: true },
      });

      if (existingByCode) {
        await prisma.campaign.update({
          where: { code: cmp.code },
          data: updateData,
        });
        return;
      }

      const existingById = cmp.id
        ? await prisma.campaign.findUnique({ where: { id: cmp.id }, select: { id: true } })
        : null;

      await prisma.campaign.create({
        data: {
          ...(cmp.id && !existingById ? { id: cmp.id } : {}),
          code: cmp.code,
          ...updateData,
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      if (e?.code === 'P2002') {
        try {
          await prisma.campaign.update({
            where: { code: cmp.code },
            data: {
              name: cmp.name,
              clientCode: cmp.clientCode,
              assetTitle: cmp.assetTitle,
              valueProps: safeStringify(cmp.valueProps),
              additionalEditingInstructions: cmp.additionalEditingInstructions,
              qualificationRulesOverride: cmp.qualificationRulesOverride || null,
              isActive: cmp.isActive,
            },
          });
          return;
        } catch {
          // Concurrent insert already persisted this campaign
          return;
        }
      }
      console.error('Prisma persistCampaign error:', e);
    }
  }

  private async persistLeadToDb(lead: CrmLeadItem): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      await prisma.crmLead.upsert({
        where: { leadRef: lead.leadRef },
        update: {
          clientCode: lead.clientCode,
          campaignCode: lead.campaignCode,
          campaignName: lead.campaignName || null,
          agentId: lead.agentId || null,
          agentName: lead.agentName || null,
          contactName: lead.contactName,
          companyName: lead.companyName,
          companySize: lead.companySize || null,
          industry: lead.industry || null,
          country: lead.country || null,
          jobTitle: lead.jobTitle || null,
          email: lead.email || null,
          phone: lead.phone || null,
          recordingUrl: lead.recordingUrl || '',
          qaStatusCrm: lead.qaStatusCrm || null,
          rawLeadData: leadDetailPayload(lead),
          syncedAt: new Date(lead.syncedAt || Date.now()),
        },
        create: {
          id: lead.id || `lead_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          leadRef: lead.leadRef,
          clientCode: lead.clientCode,
          campaignCode: lead.campaignCode,
          campaignName: lead.campaignName || null,
          agentId: lead.agentId || null,
          agentName: lead.agentName || null,
          contactName: lead.contactName,
          companyName: lead.companyName,
          companySize: lead.companySize || null,
          industry: lead.industry || null,
          country: lead.country || null,
          jobTitle: lead.jobTitle || null,
          email: lead.email || null,
          phone: lead.phone || null,
          recordingUrl: lead.recordingUrl || '',
          qaStatusCrm: lead.qaStatusCrm || null,
          rawLeadData: leadDetailPayload(lead),
          syncedAt: new Date(lead.syncedAt || Date.now()),
          createdAt: lead.createdAt ? new Date(lead.createdAt) : undefined,
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      console.error('Prisma persistLead error:', e);
    }
  }

  private async persistJobToDb(job: ProcessingJobItem): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      const leadRow = job.leadRef
        ? await prisma.crmLead.findUnique({ where: { leadRef: job.leadRef }, select: { id: true } })
        : null;
      if (!leadRow) {
        return;
      }
      const leadId = leadRow.id;

      await prisma.processingJob.upsert({
        where: { id: job.id },
        update: {
          leadId,
          leadRef: job.leadRef,
          status: job.status,
          stepError: job.stepError || null,
          gcsAudioUri: job.gcsAudioUri || null,
          rawTranscript: job.rawTranscript ? safeStringify(job.rawTranscript) : null,
          editedTranscript: job.editedTranscript ? safeStringify(job.editedTranscript) : null,
          verifiedTranscript: job.verifiedTranscript ? safeStringify(job.verifiedTranscript) : null,
          verificationResult: job.verificationResult ? safeStringify(job.verificationResult) : null,
          promptVersionUsed: job.promptVersionUsed || null,
          qaStatus: job.qaStatus || null,
          qaResultJson: job.qaResultJson ? safeStringify(job.qaResultJson) : null,
          manualOverrideStatus: job.manualOverrideStatus || null,
          manualOverrideNotes: job.manualOverrideNotes || null,
          reviewedBy: job.reviewedBy || null,
          reviewedAt: job.reviewedAt ? new Date(job.reviewedAt) : null,
          attempts: job.attempts || 0,
          promptTokens: job.promptTokens || 0,
          completionTokens: job.completionTokens || 0,
          audioDurationSeconds: job.audioDurationSeconds || job.rawTranscript?.durationSeconds || 0,
          processingDurationMs: job.processingDurationMs || 0,
        },
        create: {
          id: job.id,
          leadId,
          leadRef: job.leadRef,
          status: job.status,
          stepError: job.stepError || null,
          gcsAudioUri: job.gcsAudioUri || null,
          rawTranscript: job.rawTranscript ? safeStringify(job.rawTranscript) : null,
          editedTranscript: job.editedTranscript ? safeStringify(job.editedTranscript) : null,
          verifiedTranscript: job.verifiedTranscript ? safeStringify(job.verifiedTranscript) : null,
          verificationResult: job.verificationResult ? safeStringify(job.verificationResult) : null,
          promptVersionUsed: job.promptVersionUsed || null,
          qaStatus: job.qaStatus || null,
          qaResultJson: job.qaResultJson ? safeStringify(job.qaResultJson) : null,
          manualOverrideStatus: job.manualOverrideStatus || null,
          manualOverrideNotes: job.manualOverrideNotes || null,
          reviewedBy: job.reviewedBy || null,
          reviewedAt: job.reviewedAt ? new Date(job.reviewedAt) : null,
          attempts: job.attempts || 0,
          promptTokens: job.promptTokens || 0,
          completionTokens: job.completionTokens || 0,
          audioDurationSeconds: job.audioDurationSeconds || job.rawTranscript?.durationSeconds || 0,
          processingDurationMs: job.processingDurationMs || 0,
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      console.error('Prisma persistJob error:', e);
    }
  }

  private async persistAuditLogToDb(log: AuditLogItem): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      let jobId = log.jobId || null;
      if (jobId) {
        const job = await prisma.processingJob.findUnique({ where: { id: jobId }, select: { id: true } });
        if (!job) jobId = null;
      }
      await prisma.auditLog.create({
        data: {
          id: log.id,
          jobId,
          action: log.action,
          details: log.details,
          timestamp: new Date(log.timestamp),
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      console.error('Prisma persistAuditLog error:', e);
    }
  }

  private async persistPromptVersionToDb(pv: ClientPromptVersion): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      await prisma.clientPromptVersion.create({
        data: {
          id: pv.id,
          clientCode: pv.clientCode,
          version: pv.version || 1,
          promptText: pv.promptText,
          qualificationCriteria: pv.qualificationCriteria || '',
          createdBy: pv.createdBy || 'System Admin',
          createdAt: new Date(pv.createdAt || Date.now()),
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      console.error('Prisma persistPromptVersion error:', e);
    }
  }

  private async persistUserToDb(user: AppUser): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      await prisma.user.upsert({
        where: { username: user.username },
        update: {
          name: user.name,
          email: user.email || null,
          passwordHash: user.passwordHash,
          salt: user.salt,
          role: user.role,
        },
        create: {
          id: user.id,
          username: user.username,
          name: user.name,
          email: user.email || null,
          passwordHash: user.passwordHash,
          salt: user.salt,
          role: user.role,
          createdAt: user.createdAt ? new Date(user.createdAt) : new Date(),
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      console.error('Prisma persistUser error:', e);
    }
  }

  private async deleteUserFromDb(idOrUsername: string): Promise<void> {
    if (this.isDbAvailable === false) return;
    try {
      await prisma.user.deleteMany({
        where: {
          OR: [
            { id: idOrUsername },
            { username: idOrUsername },
          ],
        },
      });
    } catch (e: any) {
      if (e?.code === 'P1001' || e?.message?.includes('database server') || e?.message?.includes('localhost:3306')) {
        this.isDbAvailable = false;
        return;
      }
      console.error('Prisma deleteUser error:', e);
    }
  }

  // System Settings
  public getSettings(): SystemSettingsConfig {
    return this.data.settings || DEFAULT_SETTINGS;
  }

  public updateSettings(settings: Partial<SystemSettingsConfig>): SystemSettingsConfig {
    this.data.settings = {
      ...this.data.settings,
      ...settings,
      updatedAt: new Date().toISOString(),
    };
    this.persist();
    this.persistSettingsToDb(this.data.settings).catch(console.error);
    return this.data.settings;
  }

  // Clients & Prompt Versions
  public getClients(): ClientConfig[] {
    return this.data.clients.map((c) => ({
      ...c,
      promptVersions: this.getClientPromptVersions(c.code),
    }));
  }

  public getClientByCode(code: string): ClientConfig | undefined {
    if (!code) return undefined;
    const client = this.data.clients.find((c) => c.code.trim().toUpperCase() === code.trim().toUpperCase());
    if (!client) return undefined;
    return {
      ...client,
      promptVersions: this.getClientPromptVersions(client.code),
    };
  }

  public getClientPromptVersions(clientCodeOrId: string): ClientPromptVersion[] {
    if (!clientCodeOrId) return [];
    const search = clientCodeOrId.trim().toUpperCase();
    const client = this.data.clients.find((c) => c.code.trim().toUpperCase() === search || c.id === clientCodeOrId);
    const targetCode = client ? client.code.trim().toUpperCase() : search;
    const targetId = client ? client.id : clientCodeOrId;

    return (this.data.clientPrompts || []).filter(
      (cp) => cp.clientId === targetId || cp.clientCode.trim().toUpperCase() === targetCode
    );
  }

  public saveClient(clientData: Partial<ClientConfig>, createdBy: string = 'Admin User'): ClientConfig {
    const code = clientData.code?.trim().toUpperCase() || 'CLIENT_' + Date.now();
    const existingIndex = this.data.clients.findIndex((c) => c.code.trim().toUpperCase() === code || (clientData.id && c.id === clientData.id));

    const existingClient = existingIndex >= 0 ? this.data.clients[existingIndex] : undefined;
    const isNew = !existingClient;

    let currentPromptVersion = existingClient?.promptVersion || 1;
    const newPromptText = clientData.globalPrompt !== undefined ? clientData.globalPrompt : (existingClient?.globalPrompt || '');

    const promptChanged = isNew || (existingClient && existingClient.globalPrompt !== newPromptText);

    const clientId = existingClient?.id || clientData.id || `cli_${Date.now()}`;

    if (!Array.isArray(this.data.clientPrompts)) {
      this.data.clientPrompts = [];
    }

    if (promptChanged && newPromptText && newPromptText.trim().length > 0) {
      if (!isNew) {
        const existingVersions = this.data.clientPrompts.filter((cp) => cp.clientId === clientId || cp.clientCode === code);
        const maxV = existingVersions.reduce((max, cp) => Math.max(max, cp.version || 1), existingClient?.promptVersion || 1);
        currentPromptVersion = maxV + 1;
      }

      this.data.clientPrompts.forEach((cp) => {
        if (cp.clientId === clientId || cp.clientCode === code) {
          cp.isActive = false;
        }
      });

      const newPv: ClientPromptVersion = {
        id: `cpv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        clientId,
        clientCode: code,
        promptType: 'TRANSCRIPT_EDITING',
        promptText: newPromptText,
        qualificationCriteria: clientData.qualificationCriteria || existingClient?.qualificationCriteria || '',
        version: currentPromptVersion,
        isActive: true,
        createdBy,
        createdAt: new Date().toISOString(),
      };
      this.data.clientPrompts.push(newPv);
      this.persistPromptVersionToDb(newPv).catch(console.error);
    }

    const updated: ClientConfig = {
      id: clientId,
      name: clientData.name || existingClient?.name || 'New Client',
      code,
      globalPrompt: newPromptText,
      qualificationCriteria: clientData.qualificationCriteria !== undefined ? clientData.qualificationCriteria : (existingClient?.qualificationCriteria || ''),
      isActive: clientData.isActive ?? existingClient?.isActive ?? true,
      autoSyncEnabled: clientData.autoSyncEnabled ?? existingClient?.autoSyncEnabled ?? true,
      autoProcessingEnabled: clientData.autoProcessingEnabled ?? existingClient?.autoProcessingEnabled ?? true,
      allowClientPromptFallback: clientData.allowClientPromptFallback ?? existingClient?.allowClientPromptFallback ?? true,
      promptVersion: currentPromptVersion,
      createdAt: existingClient?.createdAt || clientData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (existingIndex >= 0) {
      this.data.clients[existingIndex] = updated;
    } else {
      this.data.clients.push(updated);
    }
    this.persist();
    this.persistClientToDb(updated).catch(console.error);

    return {
      ...updated,
      promptVersions: this.getClientPromptVersions(updated.code),
    };
  }

  public deleteClient(code: string): boolean {
    const normalized = code.trim().toUpperCase();
    const initialLen = this.data.clients.length;
    this.data.clients = this.data.clients.filter((c) => c.code.trim().toUpperCase() !== normalized);
    this.data.campaigns = this.data.campaigns.filter((cmp) => cmp.clientCode.trim().toUpperCase() !== normalized);
    this.data.clientPrompts = (this.data.clientPrompts || []).filter(
      (prompt) => prompt.clientCode.trim().toUpperCase() !== normalized
    );
    this.persist();
    prisma.clientPromptVersion.deleteMany({ where: { clientCode: normalized } }).catch(console.error);
    prisma.client.deleteMany({ where: { code: normalized } }).catch(console.error);
    return this.data.clients.length < initialLen;
  }

  // Campaigns
  public getCampaigns(clientCode?: string): CampaignConfig[] {
    if (clientCode) {
      return this.data.campaigns.filter((cmp) => cmp.clientCode.trim().toUpperCase() === clientCode.trim().toUpperCase());
    }
    return this.data.campaigns;
  }

  public getCampaignByCode(code: string): CampaignConfig | undefined {
    if (!code) return undefined;
    return this.data.campaigns.find((cmp) => cmp.code.trim().toUpperCase() === code.trim().toUpperCase());
  }

  public saveCampaign(campaignData: Partial<CampaignConfig>, autoPersist: boolean = true): CampaignConfig {
    const code = campaignData.code?.trim().toUpperCase() || 'CMP_' + Date.now();
    const existingIndex = this.data.campaigns.findIndex((cmp) => cmp.code.trim().toUpperCase() === code);

    const updated: CampaignConfig = {
      id: campaignData.id || `cmp_${Date.now()}`,
      name: campaignData.name || 'New Campaign',
      code,
      clientCode: campaignData.clientCode?.trim().toUpperCase() || '',
      assetTitle: campaignData.assetTitle || '',
      valueProps: Array.isArray(campaignData.valueProps) ? campaignData.valueProps : [],
      additionalEditingInstructions: campaignData.additionalEditingInstructions || '',
      qualificationRulesOverride: campaignData.qualificationRulesOverride || '',
      isActive: campaignData.isActive ?? true,
      createdAt: campaignData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (existingIndex >= 0) {
      this.data.campaigns[existingIndex] = { ...this.data.campaigns[existingIndex], ...updated };
    } else {
      this.data.campaigns.push(updated);
    }
    if (autoPersist) {
      this.persist();
      this.persistCampaignToDb(updated).catch(console.error);
    }
    return updated;
  }

  public deleteCampaign(code: string): boolean {
    const initialLen = this.data.campaigns.length;
    this.data.campaigns = this.data.campaigns.filter((cmp) => cmp.code.trim().toUpperCase() !== code.trim().toUpperCase());
    this.persist();
    prisma.campaign.deleteMany({ where: { code: code.trim().toUpperCase() } }).catch(console.error);
    return this.data.campaigns.length < initialLen;
  }

  // CRM Leads
  public getLeads(): CrmLeadItem[] {
    return this.data.leads;
  }

  public saveLead(lead: CrmLeadItem): CrmLeadItem {
    this.upsertLeadsAndSyncJobs([lead], []);
    return lead;
  }

  public clearLeadsAndJobs(autoPersist: boolean = true): void {
    this.data.leads = [];
    this.data.jobs = [];
    if (autoPersist) {
      this.persist();
      prisma.processingJob.deleteMany({}).catch(console.error);
      prisma.crmLead.deleteMany({}).catch(console.error);
    }
  }

  public upsertLeadsAndSyncJobs(newLeads: CrmLeadItem[], newJobs: ProcessingJobItem[]): void {
    const existingLeadsMap = new Map<string, CrmLeadItem>();
    this.data.leads.forEach((l) => {
      existingLeadsMap.set(l.leadRef, l);
    });

    const existingJobsMap = new Map<string, ProcessingJobItem>();
    this.data.jobs.forEach((j) => {
      existingJobsMap.set(j.leadRef, j);
    });

    newLeads.forEach((nl) => {
      if (this.isLeadDismissed(nl.leadRef)) return;
      const existing = existingLeadsMap.get(nl.leadRef);
      const mergedLead: CrmLeadItem = existing
        ? {
            ...existing,
            ...nl,
            recordings: (nl.recordings && nl.recordings.length > 0) ? nl.recordings : existing.recordings,
            syncedAt: new Date().toISOString(),
          }
        : nl;
      existingLeadsMap.set(nl.leadRef, mergedLead);
      this.persistLeadToDb(mergedLead).catch(console.error);
    });

    newJobs.forEach((nj) => {
      if (this.isLeadDismissed(nj.leadRef)) return;
      const existingJob = existingJobsMap.get(nj.leadRef);
      if (!existingJob) {
        existingJobsMap.set(nj.leadRef, nj);
        this.persistJobToDb(nj).catch(console.error);
      }
    });

    this.data.leads = Array.from(existingLeadsMap.values());
    this.data.jobs = Array.from(existingJobsMap.values());
    this.persist();
  }

  public replacePendingLeadsAndJobs(newLeads: CrmLeadItem[], newJobs: ProcessingJobItem[]): void {
    this.upsertLeadsAndSyncJobs(newLeads, newJobs);
  }

  public isLeadDismissed(leadRef: string): boolean {
    return (this.data.dismissedLeadRefs || []).includes(leadRef);
  }

  private dropDismissedLeads(): void {
    const dismissed = new Set(this.data.dismissedLeadRefs || []);
    if (dismissed.size === 0) return;
    this.data.leads = this.data.leads.filter((lead) => !dismissed.has(lead.leadRef));
    this.data.jobs = this.data.jobs.filter((job) => !dismissed.has(job.leadRef));
  }

  public deleteLeads(ids: string[]): { deleted: string[]; blocked: string[] } {
    const live = new Set(['AUDIO_RETRIEVED', 'TRANSCRIBING', 'AI_EDITING', 'AI_VERIFYING']);
    const deleted: string[] = [];
    const blocked: string[] = [];
    const targets = new Set<string>();

    for (const id of ids) {
      const storedId = id.startsWith('stored_') ? id.slice('stored_'.length) : '';
      const job = this.data.jobs.find((row) => row.id === id);
      const lead = this.data.leads.find((row) => row.id === id || row.id === storedId || row.leadRef === id);
      const leadRef = job?.leadRef || lead?.leadRef;
      if (!leadRef) continue;
      const liveJob = this.data.jobs.find((row) => row.leadRef === leadRef && live.has(row.status));
      if (liveJob) {
        if (!blocked.includes(leadRef)) blocked.push(leadRef);
        continue;
      }
      targets.add(leadRef);
    }

    if (targets.size === 0) return { deleted, blocked };

    this.data.jobs = this.data.jobs.filter((job) => !targets.has(job.leadRef));
    this.data.leads = this.data.leads.filter((lead) => !targets.has(lead.leadRef));
    const dismissed = new Set(this.data.dismissedLeadRefs || []);
    targets.forEach((leadRef) => {
      dismissed.add(leadRef);
      deleted.push(leadRef);
    });
    this.data.dismissedLeadRefs = Array.from(dismissed);
    this.persist();
    this.removeLeadsFromDb(deleted).catch((error) => console.error('Prisma delete leads error:', error));
    return { deleted, blocked };
  }

  private async removeLeadsFromDb(leadRefs: string[]): Promise<void> {
    if (leadRefs.length === 0) return;
    await prisma.processingJob.deleteMany({ where: { leadRef: { in: leadRefs } } });
    await prisma.crmLead.deleteMany({ where: { leadRef: { in: leadRefs } } });
  }

  public isQueueEligible(lead: CrmLeadItem, job?: ProcessingJobItem): boolean {
    if (this.isLeadDismissed(lead.leadRef)) return false;
    const hasAllowedStatus = isAllowedQueueQaStatus(lead);
    const isToday = isLeadFromToday(lead);
    const hasRecording = !!(lead.recordingUrl || (lead.recordings && lead.recordings.length > 0));
    const isCompleted = job?.status === 'COMPLETED' || !!job?.editedTranscript;
    const isActiveOrQueued = job && ['PENDING', 'QUEUED', 'AUDIO_RETRIEVED', 'TRANSCRIBING', 'AI_EDITING', 'AI_VERIFYING'].includes(job.status);

    return hasAllowedStatus && isToday && hasRecording && !isCompleted && !isActiveOrQueued;
  }

  public getLeadByRef(leadRef: string): CrmLeadItem | undefined {
    return this.data.leads.find((l) => l.leadRef === leadRef);
  }

  // Processing Jobs
  public getJobs(): ProcessingJobItem[] {
    const leadsMap = new Map<string, CrmLeadItem>();
    this.data.leads.forEach((l) => {
      if (l.id) leadsMap.set(l.id, l);
      if (l.leadRef) leadsMap.set(l.leadRef, l);
    });

    const clientsMap = new Map<string, ClientConfig>();
    this.data.clients.forEach((c) => {
      clientsMap.set(c.code.trim().toUpperCase(), c);
    });

    const campaignsMap = new Map<string, CampaignConfig>();
    this.data.campaigns.forEach((cmp) => {
      campaignsMap.set(cmp.code.trim().toUpperCase(), cmp);
    });

    const mappedJobs = this.data.jobs.map((job) => {
      const lead =
        (job.leadId && leadsMap.get(job.leadId)) ||
        (job.leadRef && leadsMap.get(job.leadRef)) ||
        (job.leadId && leadsMap.get(job.leadId.trim())) ||
        (job.leadRef && leadsMap.get(job.leadRef.trim())) ||
        job.lead;
      const client = (lead?.clientCode && clientsMap.get(lead.clientCode.trim().toUpperCase())) || job.client;
      const campaign = (lead?.campaignCode && campaignsMap.get(lead.campaignCode.trim().toUpperCase())) || job.campaign;
      return {
        ...job,
        status: normalizeLegacyJobStatus(job.status, Boolean(job.verifiedTranscript)),
        lead,
        client,
        campaign,
      };
    });

    return mappedJobs.sort((a, b) => {
      const timeA = new Date(a.createdAt || a.lead?.createdAt || a.lead?.syncedAt || a.updatedAt || 0).getTime();
      const timeB = new Date(b.createdAt || b.lead?.createdAt || b.lead?.syncedAt || b.updatedAt || 0).getTime();
      return timeB - timeA;
    });
  }

  public getJobById(id: string): ProcessingJobItem | undefined {
    const cleanLeadKey = id.startsWith('stored_') ? id.slice('stored_'.length) : '';
    const storedLead = cleanLeadKey
      ? this.data.leads.find((l) => l.id === cleanLeadKey || l.leadRef === cleanLeadKey)
      : undefined;

    const rawJob = this.data.jobs.find(
      (j) =>
        j.id === id ||
        j.leadRef === id ||
        j.leadId === id ||
        (storedLead && (j.leadId === storedLead.id || j.leadRef === storedLead.leadRef))
    );
    if (!rawJob) return undefined;

    const lead = storedLead || this.data.leads.find((l) => l.id === rawJob.leadId || l.leadRef === rawJob.leadRef);
    const client = lead ? this.getClientByCode(lead.clientCode) : undefined;
    const campaign = lead ? this.getCampaignByCode(lead.campaignCode) : undefined;
    const auditLogs = this.getAuditLogs(rawJob.id);

    return {
      ...rawJob,
      status: normalizeLegacyJobStatus(rawJob.status, Boolean(rawJob.verifiedTranscript)),
      lead,
      client,
      campaign,
      auditLogs,
    };
  }

  /**
   * Returns a read-only synthetic PENDING job view for a stored_* lead that has not yet
   * been materialized into a ProcessingJob record.
   */
  public getOrSynthesizeStoredJob(id: string): ProcessingJobItem | undefined {
    const existing = this.getJobById(id);
    if (existing) return existing;
    if (!id.startsWith('stored_')) return undefined;

    const leadKey = id.slice('stored_'.length);
    const lead = this.data.leads.find((l) => l.id === leadKey || l.leadRef === leadKey);
    if (!lead) return undefined;

    return {
      id: `stored_${lead.id}`,
      leadId: lead.id,
      leadRef: lead.leadRef,
      status: 'PENDING',
      attempts: 0,
      createdAt: lead.createdAt || new Date().toISOString(),
      updatedAt: lead.updatedAt || lead.syncedAt || lead.createdAt || new Date().toISOString(),
      lead,
      client: this.getClientByCode(lead.clientCode),
      campaign: this.getCampaignByCode(lead.campaignCode),
      auditLogs: [],
    };
  }

  /**
   * Materializes a stored_* lead into a persisted ProcessingJob if no job exists yet,
   * or returns the existing ProcessingJob for that lead.
   */
  public materializeJobForLead(id: string): ProcessingJobItem | undefined {
    const existing = this.getJobById(id);
    if (existing) return existing;
    if (!id.startsWith('stored_')) return undefined;

    const leadKey = id.slice('stored_'.length);
    const lead = this.data.leads.find((l) => l.id === leadKey || l.leadRef === leadKey);
    if (!lead) return undefined;

    const now = new Date().toISOString();
    const created: ProcessingJobItem = {
      id: `job_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      leadId: lead.id,
      leadRef: lead.leadRef,
      status: 'PENDING',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      lead,
      client: this.getClientByCode(lead.clientCode),
      campaign: this.getCampaignByCode(lead.campaignCode),
    };
    this.saveJob(created);
    return this.getJobById(created.id) || created;
  }

  /**
   * Resolves a job from memory/disk first, falling back to a direct MySQL lookup
   * so freshly synced or cross-process jobs are never reported as "Job not found".
   */
  public async ensureJobLoaded(id: string): Promise<ProcessingJobItem | undefined> {
    const existing = this.getJobById(id);
    if (existing) return existing;

    try {
      const dbJob = await withDbTimeout(
        prisma.processingJob.findFirst({
          where: {
            OR: [{ id }, { leadRef: id }, { leadId: id }],
          },
          include: {
            lead: true,
            auditLogs: { orderBy: { timestamp: 'desc' }, take: 50 },
          },
        }),
        5000
      );

      if (!dbJob) return undefined;

      if (dbJob.lead) {
        const l = dbJob.lead;
        const raw = safeParseJson<any>(l.rawLeadData, null);
        const mappedLead: CrmLeadItem = {
          id: l.id,
          leadRef: l.leadRef,
          clientCode: l.clientCode,
          campaignCode: l.campaignCode,
          campaignName: l.campaignName || '',
          agentId: l.agentId || '',
          agentName: l.agentName || '',
          contactName: l.contactName,
          companyName: l.companyName,
          companySize: l.companySize || '',
          industry: l.industry || '',
          country: l.country || '',
          jobTitle: l.jobTitle || '',
          email: l.email || '',
          phone: l.phone || '',
          recordingUrl: l.recordingUrl,
          qaStatusCrm: l.qaStatusCrm || 'Pending',
          rawLeadData: raw,
          recordings: Array.isArray(raw?.recordings) ? raw.recordings : undefined,
          syncedAt: l.syncedAt.toISOString(),
          createdAt: raw?.created_at_utc || raw?.created_at || raw?.lead_date || l.createdAt.toISOString(),
          updatedAt: l.updatedAt.toISOString(),
        };
        const leadIdx = this.data.leads.findIndex((item) => item.id === mappedLead.id || item.leadRef === mappedLead.leadRef);
        if (leadIdx >= 0) this.data.leads[leadIdx] = mappedLead;
        else this.data.leads.push(mappedLead);
      }

      const mappedJob: ProcessingJobItem = {
        id: dbJob.id,
        leadId: dbJob.leadId,
        leadRef: dbJob.leadRef,
        status: normalizeLegacyJobStatus(dbJob.status, Boolean((dbJob as any).verifiedTranscript)),
        stepError: dbJob.stepError || undefined,
        gcsAudioUri: dbJob.gcsAudioUri || undefined,
        rawTranscript: safeParseJson<any>(dbJob.rawTranscript, dbJob.rawTranscript || undefined),
        editedTranscript: safeParseJson<any>(dbJob.editedTranscript, dbJob.editedTranscript || undefined),
        verifiedTranscript: safeParseJson<any>((dbJob as any).verifiedTranscript, (dbJob as any).verifiedTranscript || undefined),
        verificationResult: safeParseJson<any>((dbJob as any).verificationResult, undefined),
        promptVersionUsed: dbJob.promptVersionUsed || undefined,
        qaStatus: (dbJob.qaStatus as any) || undefined,
        qaResultJson: safeParseJson<any>(dbJob.qaResultJson, dbJob.qaResultJson || undefined),
        manualOverrideStatus: (dbJob.manualOverrideStatus as any) || undefined,
        manualOverrideNotes: dbJob.manualOverrideNotes || undefined,
        reviewedBy: dbJob.reviewedBy || undefined,
        reviewedAt: dbJob.reviewedAt ? dbJob.reviewedAt.toISOString() : undefined,
        attempts: dbJob.attempts,
        promptTokens: dbJob.promptTokens || 0,
        completionTokens: dbJob.completionTokens || 0,
        audioDurationSeconds: dbJob.audioDurationSeconds || 0,
        processingDurationMs: dbJob.processingDurationMs || 0,
        createdAt: dbJob.createdAt.toISOString(),
        updatedAt: dbJob.updatedAt.toISOString(),
      };
      const jobIdx = this.data.jobs.findIndex((item) => item.id === mappedJob.id);
      if (jobIdx >= 0) this.data.jobs[jobIdx] = mappedJob;
      else this.data.jobs.push(mappedJob);

      if (Array.isArray(dbJob.auditLogs)) {
        for (const a of dbJob.auditLogs) {
          if (!this.data.auditLogs.some((item) => item.id === a.id)) {
            this.data.auditLogs.push({
              id: a.id,
              jobId: a.jobId || undefined,
              action: a.action,
              details: a.details,
              timestamp: a.timestamp.toISOString(),
            });
          }
        }
      }

      return this.getJobById(dbJob.id);
    } catch {
      return undefined;
    }
  }

  public saveJob(job: ProcessingJobItem, autoPersist: boolean = true): ProcessingJobItem {
    const idx = this.data.jobs.findIndex((j) => j.id === job.id);
    const cleanJob: ProcessingJobItem = {
      ...job,
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) {
      this.data.jobs[idx] = cleanJob;
    } else {
      this.data.jobs.push(cleanJob);
    }
    if (autoPersist) {
      this.persist();
      this.persistJobToDb(cleanJob).catch(console.error);
    }
    return cleanJob;
  }

  // Audit Logs
  public addAuditLog(jobId: string | undefined, action: string, details: string, autoPersist: boolean = true): AuditLogItem {
    const log: AuditLogItem = {
      id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      jobId,
      action,
      details,
      timestamp: new Date().toISOString(),
    };
    this.data.auditLogs.unshift(log);
    if (this.data.auditLogs.length > 300) {
      this.data.auditLogs = this.data.auditLogs.slice(0, 300);
    }
    if (autoPersist) {
      this.persist();
      this.persistAuditLogToDb(log).catch(console.error);
    }
    return log;
  }

  public persistStore(): void {
    this.persist();
  }

  public getAuditLogs(jobId?: string, limit: number = 100): AuditLogItem[] {
    let logs = this.data.auditLogs;
    if (jobId) {
      logs = logs.filter((l) => l.jobId === jobId);
    }
    if (limit > 0) {
      return logs.slice(0, limit);
    }
    return logs;
  }

  // Analytics Calculation
  public getAnalytics(days?: number, clientCodeFilter?: string, campaignCodeFilter?: string) {
    const scopedJobs = this.getJobs().filter((j) => {
      if (clientCodeFilter && clientCodeFilter !== 'ALL') {
        if (j.lead?.clientCode.trim().toUpperCase() !== clientCodeFilter.trim().toUpperCase()) return false;
      }
      if (campaignCodeFilter && campaignCodeFilter !== 'ALL') {
        if (j.lead?.campaignCode.trim().toUpperCase() !== campaignCodeFilter.trim().toUpperCase()) return false;
      }
      return true;
    });

    const todayStr = currentUtcDay();
    const yesterdayAnchor = new Date();
    const yesterdayStr = new Date(Date.UTC(yesterdayAnchor.getUTCFullYear(), yesterdayAnchor.getUTCMonth(), yesterdayAnchor.getUTCDate() - 1)).toISOString().slice(0, 10);
    const todayLeadsCount = scopedJobs.filter((j) => utcDateKey(j.createdAt) === todayStr).length;
    const yesterdayLeadsCount = scopedJobs.filter((j) => utcDateKey(j.createdAt) === yesterdayStr).length;

    const jobs = scopedJobs.filter((j) => {
      if (days === 1) return utcDateKey(j.createdAt) === todayStr;
      if (days && days > 1) {
        const cutoff = Date.now() - days * 86400000;
        return new Date(j.createdAt).getTime() >= cutoff;
      }
      return true;
    });

    const settings = this.getSettings();

    const totalRecordingsProcessed = jobs.length;
    const totalRawTranscripts = jobs.filter((j) => j.rawTranscript).length;
    const totalEditedTranscripts = jobs.filter((j) => j.editedTranscript).length;

    let totalAudioDurationSeconds = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalProcessingDurationMs = 0;

    let qualifiedCount = 0;
    let needsReviewCount = 0;
    let rejectedCount = 0;
    let pendingCount = 0;

    let under1Min = 0;
    let oneTo3Min = 0;
    let threeTo5Min = 0;
    let over5Min = 0;

    const sevenDaysAgoCutoff = Date.now() - 7 * 86400000;
    const fourteenDaysAgoCutoff = Date.now() - 14 * 86400000;

    let thisWeekLeadsCount = 0;
    let lastWeekLeadsCount = 0;
    let leadsWithTokenUsage = 0;

    jobs.forEach((j) => {
      const duration = recordedAudioSeconds(j);
      totalAudioDurationSeconds += duration;

      const pTokens = j.promptTokens || 0;
      const cTokens = j.completionTokens || 0;
      totalInputTokens += pTokens;
      totalOutputTokens += cTokens;
      if (pTokens + cTokens > 0) leadsWithTokenUsage++;
      totalProcessingDurationMs += j.processingDurationMs || (duration > 0 ? duration * 100 : 3500);

      const category = qaCategory(effectiveQaLabel(j));
      if (category === 'QUALIFIED') qualifiedCount++;
      else if (category === 'NEEDS_REVIEW') needsReviewCount++;
      else if (category === 'REJECTED') rejectedCount++;
      else pendingCount++;

      if (duration >= 300) over5Min++;
      else if (duration >= 180) threeTo5Min++;
      else if (duration >= 60) oneTo3Min++;
      else if (duration > 0) under1Min++;

      const createdAtMs = new Date(j.createdAt).getTime();
      if (createdAtMs >= sevenDaysAgoCutoff) thisWeekLeadsCount++;
      else if (createdAtMs >= fourteenDaysAgoCutoff) lastWeekLeadsCount++;
    });

    const totalSttUsageMinutes = Number((totalAudioDurationSeconds / 60).toFixed(2));
    const totalGeminiTokens = totalInputTokens + totalOutputTokens;

    const sttRate = settings.sttCostPerMinute || 0.016;
    const geminiInRate = settings.geminiInputCostPer1M || 0.075;
    const geminiOutRate = settings.geminiOutputCostPer1M || 0.30;

    const estimatedSttCost = Number((totalSttUsageMinutes * sttRate).toFixed(4));
    const estimatedGeminiCost = Number(
      (
        (totalInputTokens / 1_000_000) * geminiInRate +
        (totalOutputTokens / 1_000_000) * geminiOutRate
      ).toFixed(4)
    );
    const totalEstimatedCost = Number((estimatedSttCost + estimatedGeminiCost).toFixed(4));

    const completedJobsCount = jobs.filter((j) => j.status === 'COMPLETED').length;
    const successPercentage = totalRecordingsProcessed > 0 ? Number(((completedJobsCount / totalRecordingsProcessed) * 100).toFixed(1)) : 0;
    const timedJobCount = jobs.filter((j) => recordedAudioSeconds(j) > 0).length;
    const avgProcessingDurationSeconds = totalRecordingsProcessed > 0 ? Number((totalProcessingDurationMs / totalRecordingsProcessed / 1000).toFixed(1)) : 0;

    const todayGrowthPercent = yesterdayLeadsCount > 0 ? Number((((todayLeadsCount - yesterdayLeadsCount) / yesterdayLeadsCount) * 100).toFixed(1)) : todayLeadsCount > 0 ? 100 : 0;
    const weeklyGrowthPercent = lastWeekLeadsCount > 0 ? Number((((thisWeekLeadsCount - lastWeekLeadsCount) / lastWeekLeadsCount) * 100).toFixed(1)) : thisWeekLeadsCount > 0 ? 100 : 0;

    const avgCostPerLead = totalRecordingsProcessed > 0 ? Number((totalEstimatedCost / totalRecordingsProcessed).toFixed(4)) : 0;
    const avgCostPerQualifiedLead = qualifiedCount > 0 ? Number((totalEstimatedCost / qualifiedCount).toFixed(4)) : 0;
    const avgInputTokensPerLead = leadsWithTokenUsage > 0 ? Math.round(totalInputTokens / leadsWithTokenUsage) : 0;
    const avgOutputTokensPerLead = leadsWithTokenUsage > 0 ? Math.round(totalOutputTokens / leadsWithTokenUsage) : 0;
    const avgTokensPerLead = avgInputTokensPerLead + avgOutputTokensPerLead;
    const geminiCostPerLead = leadsWithTokenUsage > 0 ? Number((estimatedGeminiCost / leadsWithTokenUsage).toFixed(4)) : 0;
    const sttCostPerLead = timedJobCount > 0 ? Number((estimatedSttCost / timedJobCount).toFixed(4)) : 0;
    const costPerProcessedLead = Number((geminiCostPerLead + sttCostPerLead).toFixed(4));

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dateMap: Record<string, {
      raw: number;
      edited: number;
      durationSeconds: number;
      tokens: number;
      qualified: number;
      needsReview: number;
      pending: number;
      disqualified: number;
      pTokens: number;
      cTokens: number;
    }> = {};

    jobs.forEach((j) => {
      const dateKey = localDateKey(j.createdAt);
      if (!dateMap[dateKey]) {
        dateMap[dateKey] = {
          raw: 0,
          edited: 0,
          durationSeconds: 0,
          tokens: 0,
          qualified: 0,
          needsReview: 0,
          pending: 0,
          disqualified: 0,
          pTokens: 0,
          cTokens: 0,
        };
      }
      if (j.rawTranscript) dateMap[dateKey].raw++;
      if (j.editedTranscript) dateMap[dateKey].edited++;
      const dur = recordedAudioSeconds(j);
      dateMap[dateKey].durationSeconds += dur;
      const pT = j.promptTokens || 0;
      const cT = j.completionTokens || 0;
      dateMap[dateKey].pTokens += pT;
      dateMap[dateKey].cTokens += cT;
      dateMap[dateKey].tokens += (pT + cT);

      const category = qaCategory(effectiveQaLabel(j));
      if (category === 'QUALIFIED') dateMap[dateKey].qualified++;
      else if (category === 'NEEDS_REVIEW') dateMap[dateKey].needsReview++;
      else if (category === 'REJECTED') dateMap[dateKey].disqualified++;
      else dateMap[dateKey].pending++;
    });

    const sortedDates = Object.keys(dateMap).sort();
    const dailyActivity = sortedDates.map((d) => ({ date: d, count: dateMap[d].raw }));
    const rawVsEdited = sortedDates.map((d) => ({ date: d, raw: dateMap[d].raw, edited: dateMap[d].edited }));
    const recordingDurationOverTime = sortedDates.map((d) => ({ date: d, durationMinutes: Number((dateMap[d].durationSeconds / 60).toFixed(1)) }));
    const apiUsageOverTime = sortedDates.map((d) => ({ date: d, sttMinutes: Number((dateMap[d].durationSeconds / 60).toFixed(1)), tokens: dateMap[d].tokens }));

    const dailyLeadVelocity = sortedDates.map((d) => {
      const dt = dateFromKey(d);
      const dayName = Number.isNaN(dt.getTime()) ? 'Day' : dayNames[dt.getUTCDay()];
      const sttMins = dateMap[d].durationSeconds / 60;
      const daySttCost = sttMins * sttRate;
      const dayGeminiCost = (dateMap[d].pTokens / 1_000_000) * geminiInRate + (dateMap[d].cTokens / 1_000_000) * geminiOutRate;
      return {
        date: d,
        dayName,
        totalLeads: dateMap[d].raw,
        qualified: dateMap[d].qualified,
        needsReview: dateMap[d].needsReview,
        pending: dateMap[d].pending,
        disqualified: dateMap[d].disqualified,
        cost: Number((daySttCost + dayGeminiCost).toFixed(4)),
        sttMinutes: Number(sttMins.toFixed(1)),
      };
    });

    const weekMap: Record<string, { startDate: string; endDate: string; totalLeads: number; qualified: number; needsReview: number; durationSeconds: number; pTokens: number; cTokens: number }> = {};
    sortedDates.forEach((d) => {
      const dt = dateFromKey(d);
      if (Number.isNaN(dt.getTime())) return;
      const dayOfWeek = dt.getUTCDay();
      const sunday = new Date(dt);
      sunday.setUTCDate(dt.getUTCDate() - dayOfWeek);
      const sundayStr = sunday.toISOString().slice(0, 10);
      const saturday = new Date(sunday);
      saturday.setUTCDate(sunday.getUTCDate() + 6);
      const saturdayStr = saturday.toISOString().slice(0, 10);

      const weekKey = `Week (${sundayStr.slice(5)} - ${saturdayStr.slice(5)})`;
      if (!weekMap[weekKey]) {
        weekMap[weekKey] = {
          startDate: sundayStr,
          endDate: saturdayStr,
          totalLeads: 0,
          qualified: 0,
          needsReview: 0,
          durationSeconds: 0,
          pTokens: 0,
          cTokens: 0,
        };
      }
      weekMap[weekKey].totalLeads += dateMap[d].raw;
      weekMap[weekKey].qualified += dateMap[d].qualified;
      weekMap[weekKey].needsReview += dateMap[d].needsReview;
      weekMap[weekKey].durationSeconds += dateMap[d].durationSeconds;
      weekMap[weekKey].pTokens += dateMap[d].pTokens;
      weekMap[weekKey].cTokens += dateMap[d].cTokens;
    });

    const weeklyLeadVelocity = Object.keys(weekMap).map((wKey) => {
      const item = weekMap[wKey];
      const sttMins = item.durationSeconds / 60;
      const wSttCost = sttMins * sttRate;
      const wGeminiCost = (item.pTokens / 1_000_000) * geminiInRate + (item.cTokens / 1_000_000) * geminiOutRate;
      return {
        weekLabel: wKey,
        startDate: item.startDate,
        endDate: item.endDate,
        totalLeads: item.totalLeads,
        qualified: item.qualified,
        needsReview: item.needsReview,
        cost: Number((wSttCost + wGeminiCost).toFixed(4)),
      };
    });

    const totalQaEvaluated = qualifiedCount + needsReviewCount + rejectedCount + pendingCount;
    const qualityDistribution = {
      qualified: qualifiedCount,
      needsReview: needsReviewCount,
      pending: pendingCount,
      rejected: rejectedCount,
      qualifiedPercent: totalQaEvaluated > 0 ? Number(((qualifiedCount / totalQaEvaluated) * 100).toFixed(1)) : 0,
      needsReviewPercent: totalQaEvaluated > 0 ? Number(((needsReviewCount / totalQaEvaluated) * 100).toFixed(1)) : 0,
      pendingPercent: totalQaEvaluated > 0 ? Number(((pendingCount / totalQaEvaluated) * 100).toFixed(1)) : 0,
      rejectedPercent: totalQaEvaluated > 0 ? Number(((rejectedCount / totalQaEvaluated) * 100).toFixed(1)) : 0,
    };

    const durationDistribution = {
      under1Min,
      oneTo3Min,
      threeTo5Min,
      over5Min,
      avgDurationSeconds: timedJobCount > 0 ? Math.round(totalAudioDurationSeconds / timedJobCount) : 0,
    };

    const clientMap: Record<string, { name: string; count: number; qualifiedCount: number; needsReviewCount: number; durationSeconds: number; pTokens: number; cTokens: number }> = {};
    jobs.forEach((j) => {
      const code = j.lead?.clientCode || 'UNKNOWN';
      const name = j.client?.name || code;
      if (!clientMap[code]) {
        clientMap[code] = { name, count: 0, qualifiedCount: 0, needsReviewCount: 0, durationSeconds: 0, pTokens: 0, cTokens: 0 };
      }
      clientMap[code].count++;
      const dur = recordedAudioSeconds(j);
      clientMap[code].durationSeconds += dur;
      clientMap[code].pTokens += j.promptTokens || 0;
      clientMap[code].cTokens += j.completionTokens || 0;

      const category = qaCategory(effectiveQaLabel(j));
      if (category === 'QUALIFIED') clientMap[code].qualifiedCount++;
      if (category === 'NEEDS_REVIEW') clientMap[code].needsReviewCount++;
    });

    const clientAnalytics = Object.keys(clientMap).map((code) => ({
      clientCode: code,
      clientName: clientMap[code].name,
      count: clientMap[code].count,
      qualifiedCount: clientMap[code].qualifiedCount,
    }));

    const clientPerformance = Object.keys(clientMap).map((code) => {
      const item = clientMap[code];
      const sttMins = item.durationSeconds / 60;
      const cSttCost = sttMins * sttRate;
      const cGeminiCost = (item.pTokens / 1_000_000) * geminiInRate + (item.cTokens / 1_000_000) * geminiOutRate;
      return {
        clientCode: code,
        clientName: item.name,
        totalLeads: item.count,
        qualifiedCount: item.qualifiedCount,
        needsReviewCount: item.needsReviewCount,
        conversionRate: item.count > 0 ? Number(((item.qualifiedCount / item.count) * 100).toFixed(1)) : 0,
        sttMinutes: Number(sttMins.toFixed(1)),
        estimatedCost: Number((cSttCost + cGeminiCost).toFixed(4)),
      };
    });

    const campaignMap: Record<string, { name: string; clientCode: string; count: number; qualifiedCount: number }> = {};
    jobs.forEach((j) => {
      const code = j.lead?.campaignCode || 'UNKNOWN';
      const name = j.campaign?.name || code;
      const clientCode = j.lead?.clientCode || 'UNKNOWN';
      if (!campaignMap[code]) campaignMap[code] = { name, clientCode, count: 0, qualifiedCount: 0 };
      campaignMap[code].count++;
      if (qaCategory(effectiveQaLabel(j)) === 'QUALIFIED') campaignMap[code].qualifiedCount++;
    });

    const campaignAnalytics = Object.keys(campaignMap).map((code) => ({
      campaignCode: code,
      campaignName: campaignMap[code].name,
      count: campaignMap[code].count,
    }));

    const campaignPerformance = Object.keys(campaignMap).map((code) => {
      const item = campaignMap[code];
      return {
        campaignCode: code,
        campaignName: item.name,
        clientCode: item.clientCode,
        totalLeads: item.count,
        qualifiedCount: item.qualifiedCount,
        conversionRate: item.count > 0 ? Number(((item.qualifiedCount / item.count) * 100).toFixed(1)) : 0,
      };
    });

    const statusCounts: Record<string, number> = {
      COMPLETED: jobs.filter((j) => j.status === 'COMPLETED').length,
      PENDING: jobs.filter((j) => j.status === 'PENDING').length,
      TRANSCRIBING: jobs.filter((j) => j.status === 'TRANSCRIBING').length,
      AI_EDITING: jobs.filter((j) => j.status === 'AI_EDITING').length,
      AI_VERIFYING: jobs.filter((j) => j.status === 'AI_VERIFYING').length,
      FAILED: jobs.filter((j) => j.status === 'FAILED').length,
    };
    const statusDistribution = Object.keys(statusCounts).map((status) => ({
      status,
      count: statusCounts[status],
    }));

    const usageByLead = new Map<string, {
      leadRef: string;
      contactName: string;
      companyName: string;
      campaignName: string;
      clientCode: string;
      inputTokens: number;
      outputTokens: number;
      audioSeconds: number;
    }>();
    jobs.forEach((job) => {
      const inputTokens = job.promptTokens || 0;
      const outputTokens = job.completionTokens || 0;
      if (inputTokens + outputTokens <= 0) return;
      const leadRef = job.leadRef || job.id;
      const audioSeconds = recordedAudioSeconds(job);
      const current = usageByLead.get(leadRef);
      if (!current) {
        usageByLead.set(leadRef, {
          leadRef,
          contactName: job.lead?.contactName || '',
          companyName: job.lead?.companyName || '',
          campaignName: job.lead?.campaignName || job.lead?.campaignCode || '',
          clientCode: job.lead?.clientCode || '',
          inputTokens,
          outputTokens,
          audioSeconds,
        });
        return;
      }
      current.inputTokens += inputTokens;
      current.outputTokens += outputTokens;
      current.audioSeconds = Math.max(current.audioSeconds, audioSeconds);
    });
    const leadTokenUsage = Array.from(usageByLead.values())
      .map((row) => {
        const totalTokens = row.inputTokens + row.outputTokens;
        const geminiCost = Number((((row.inputTokens / 1_000_000) * geminiInRate) + ((row.outputTokens / 1_000_000) * geminiOutRate)).toFixed(4));
        const speechCost = Number(((row.audioSeconds / 60) * sttRate).toFixed(4));
        return {
          ...row,
          totalTokens,
          geminiCost,
          speechCost,
          leadCost: Number((geminiCost + speechCost).toFixed(4)),
        };
      })
      .sort((a, b) => b.totalTokens - a.totalTokens);

    return {
      totalRecordingsProcessed,
      totalRawTranscripts,
      totalEditedTranscripts,
      totalAudioDurationSeconds,
      totalSttUsageMinutes,
      totalInputTokens,
      totalOutputTokens,
      totalGeminiTokens,
      estimatedSttCost,
      estimatedGeminiCost,
      totalEstimatedCost,
      avgProcessingDurationSeconds,
      successPercentage,

      todayLeadsCount,
      yesterdayLeadsCount,
      todayGrowthPercent,
      thisWeekLeadsCount,
      lastWeekLeadsCount,
      weeklyGrowthPercent,
      avgCostPerLead,
      avgCostPerQualifiedLead,
      leadsWithTokenUsage,
      leadsWithAudio: timedJobCount,
      avgInputTokensPerLead,
      avgOutputTokensPerLead,
      avgTokensPerLead,
      geminiCostPerLead,
      sttCostPerLead,
      costPerProcessedLead,
      sttCostPerMinute: sttRate,
      geminiInputCostPer1M: geminiInRate,
      geminiOutputCostPer1M: geminiOutRate,

      dailyActivity,
      rawVsEdited,
      recordingDurationOverTime,
      apiUsageOverTime,

      dailyLeadVelocity,
      weeklyLeadVelocity,
      qualityDistribution,
      durationDistribution,
      leadTokenUsage,
      clientPerformance,
      campaignPerformance,

      clientAnalytics,
      campaignAnalytics,
      statusDistribution,
    };
  }

  // ==========================================
  // User Authentication & RBAC Management
  // ==========================================
  private seedDefaultUsers(): void {
    if (!Array.isArray(this.data.users)) {
      this.data.users = [];
    }

    const hasAdmin = this.data.users.some((u) => u.role === 'ADMIN');
    const now = new Date().toISOString();

    // Never hardcode credentials. Only create initial administrator if explicitly provided in environment variables (.env)
    if (!hasAdmin && process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
      const adminUsername = process.env.ADMIN_USERNAME.toLowerCase().trim();
      const adminPass = process.env.ADMIN_PASSWORD;
      const { hash, salt } = hashPassword(adminPass);
      const initialAdmin: AppUser = {
        id: 'usr_' + Date.now(),
        username: adminUsername,
        name: process.env.ADMIN_NAME || 'Administrator',
        email: process.env.ADMIN_EMAIL || undefined,
        passwordHash: hash,
        salt,
        role: 'ADMIN',
        createdAt: now,
        updatedAt: now,
      };
      this.data.users.push(initialAdmin);
      this.persistLocalFile();
      this.persistUserToDb(initialAdmin).catch(console.error);
    }
  }

  public getUsers(): AppUser[] {
    if (!Array.isArray(this.data.users)) {
      this.data.users = [];
    }
    if (this.data.users.length === 0) {
      this.seedDefaultUsers();
    }
    return this.data.users || [];
  }

  public getUserByUsername(username: string): AppUser | undefined {
    const norm = (username || '').trim().toLowerCase();
    if (!norm) return undefined;
    return this.getUsers().find(
      (u) => u.username.toLowerCase() === norm || (u.email && u.email.toLowerCase() === norm)
    );
  }

  public upsertUser(user: AppUser): void {
    this.getUsers();
    const idx = this.data.users!.findIndex(
      (u) => u.id === user.id || u.username.toLowerCase() === user.username.toLowerCase()
    );
    if (idx >= 0) {
      this.data.users![idx] = { ...this.data.users![idx], ...user, updatedAt: new Date().toISOString() };
    } else {
      this.data.users!.push(user);
    }
    this.persistLocalFile();
    this.persistUserToDb(user).catch(console.error);
  }

  public deleteUser(id: string): boolean {
    this.getUsers();
    const target = this.data.users!.find((u) => u.id === id || u.username === id);
    const prevLen = this.data.users!.length;
    this.data.users = this.data.users!.filter((u) => u.id !== id && u.username !== id);
    if (this.data.users.length < prevLen) {
      this.persistLocalFile();
      this.deleteUserFromDb(id).catch(console.error);
      if (target?.username) {
        this.deleteUserFromDb(target.username).catch(console.error);
      }
      return true;
    }
    return false;
  }
}

export const dbStore = LocalDbStore.getInstance();
