import type { ClientConfig, ProcessingJobItem } from '../types';

/**
 * Extracts numeric prompt version (e.g., 2 from "1050_v2 + CAMP_A" or "v2").
 */
export function parsePromptVersionNumber(promptVersionUsed?: string): number | null {
  if (!promptVersionUsed) return null;
  const match = promptVersionUsed.match(/(?:^|[\s_-])v(\d+)\b/i);
  if (!match) return null;
  const parsed = parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Returns true if the job was edited using an older prompt version than the client's current version.
 */
export function isPromptVersionOutdated(
  promptVersionUsed: string | undefined,
  clientPromptVersion: number | undefined
): boolean {
  if (!clientPromptVersion || clientPromptVersion <= 1) return false;
  const used = parsePromptVersionNumber(promptVersionUsed);
  if (used === null) return false;
  return used < clientPromptVersion;
}

/**
 * Formats a concise badge string (e.g. "v2") from a full promptVersionUsed tag.
 */
export function formatCompactPromptVersion(promptVersionUsed?: string): string {
  const num = parsePromptVersionNumber(promptVersionUsed);
  if (num !== null) return `v${num}`;
  return (promptVersionUsed || '').trim();
}

/**
 * Resolves the latest client promptVersion for a given job's clientCode.
 */
export function getClientCurrentPromptVersion(
  job: ProcessingJobItem,
  clients: ClientConfig[]
): number | undefined {
  const clientCode = job.lead?.clientCode;
  if (!clientCode) return undefined;
  const client = clients.find((c) => c.code.toUpperCase() === clientCode.toUpperCase());
  return client?.promptVersion;
}

/**
 * Checks whether a job's transcript has been manually edited (persisted via verificationResult or audit logs).
 */
export function isJobManuallyEdited(job: ProcessingJobItem): boolean {
  if (job.verificationResult?.manuallyEdited) return true;
  if (job.auditLogs?.some((log) => log.action === 'MANUALLY_EDITED' || log.action === 'MANUAL_TRANSCRIPT_EDIT')) {
    return true;
  }
  return false;
}

/**
 * Escapes a single CSV cell according to RFC 4180, safely preserving newlines and double quotes.
 */
export function escapeCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export const TRANSCRIPT_CSV_HEADERS = [
  'Lead Ref',
  'Contact Name',
  'Company',
  'Job Title',
  'Verified Email',
  'QA Status',
  'Prompt Version',
  'Raw Transcript',
  'Final Verified Transcript',
] as const;

/**
 * Builds a properly escaped multi-line CSV string containing lead metadata and full transcripts.
 */
export function buildTranscriptCsv(jobs: ProcessingJobItem[]): string {
  const rows = [
    TRANSCRIPT_CSV_HEADERS.map(escapeCsvCell).join(','),
    ...jobs.map((job) => {
      const lead = job.lead;
      const raw = lead?.rawLeadData || {};
      const form = lead?.formData || {};
      const email = lead?.email || raw.email || form.email || '';
      const jobTitle = lead?.jobTitle || raw.job_title || raw.title || form.job_title || '';
      const qaStatus = job.manualOverrideStatus || job.qaStatus || lead?.qaStatusCrm || job.status || '';
      const rawTranscript = job.rawTranscript?.fullText || '';
      const finalTranscript = job.verifiedTranscript || job.editedTranscript || '';

      return [
        job.leadRef || lead?.leadRef || '',
        lead?.contactName || '',
        lead?.companyName || '',
        jobTitle,
        email,
        qaStatus,
        job.promptVersionUsed || '',
        rawTranscript,
        finalTranscript,
      ]
        .map(escapeCsvCell)
        .join(',');
    }),
  ];

  return `\uFEFF${rows.join('\r\n')}`;
}

/**
 * Triggers a client-side CSV file download with UTF-8 BOM for clean Excel compatibility.
 */
export function downloadTranscriptCsv(jobs: ProcessingJobItem[], filename: string): void {
  const csv = buildTranscriptCsv(jobs);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

