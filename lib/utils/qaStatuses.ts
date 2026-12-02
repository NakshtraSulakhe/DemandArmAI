export const ALLOWED_QUEUE_QA_STATUSES = [
  'Pending QA',
  'TBD',
  'In Progress',
  'Qualified',
  'Disqualified',
  'Rework Needed',
  'Reopened',
  'Rectified',
  'Duplicate/Supp',
] as const;

export type AllowedQueueQaStatus = (typeof ALLOWED_QUEUE_QA_STATUSES)[number];

/**
 * Extracts the raw CRM QA status string from a lead object or raw status value.
 */
export function extractRawQaStatus(
  input?: string | null | { qaStatusCrm?: string | null; rawLeadData?: Record<string, any> | null }
): string {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  return (
    input.qaStatusCrm ||
    input.rawLeadData?.qa_status ||
    input.rawLeadData?.quality_status ||
    ''
  )
    .toString()
    .trim();
}

/**
 * Normalizes any CRM or manual QA status string into one of the canonical labels
 * (or returns the trimmed original string if unrecognized).
 */
export function normalizeQaStatusLabel(rawStatus?: string | null): string {
  const trimmed = (rawStatus || '').toString().trim();
  if (!trimmed) return 'Pending QA';

  const norm = trimmed.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

  if (norm === 'pending' || norm === 'pending qa' || norm.includes('pending qa')) {
    return 'Pending QA';
  }
  if (norm === 'tbd' || norm === 'to be decided' || norm === 'to be determined') {
    return 'TBD';
  }
  if (norm === 'in progress' || norm === 'inprogress' || norm.includes('in progress')) {
    return 'In Progress';
  }
  if (norm === 'disqualified' || norm.includes('disqualified') || norm.includes('unqualified')) {
    return 'Disqualified';
  }
  if (norm === 'qualified' || (norm.includes('qualified') && !norm.includes('disqualified') && !norm.includes('unqualified'))) {
    return 'Qualified';
  }
  if (norm === 'rework needed' || norm === 'rework' || norm.includes('rework')) {
    return 'Rework Needed';
  }
  if (norm === 'reopened' || norm === 're opened' || norm.includes('reopen')) {
    return 'Reopened';
  }
  if (norm === 'rectified' || norm.includes('rectif')) {
    return 'Rectified';
  }
  if (norm === 'duplicate/supp' || norm === 'duplicate / supp' || norm.includes('duplicate') || norm.includes('supp')) {
    return 'Duplicate/Supp';
  }
  if (norm === 'rejected' || norm.includes('reject')) {
    return 'Disqualified';
  }
  if (norm === 'needs review' || norm.includes('review')) {
    return 'Needs Review';
  }

  return trimmed;
}

const ALLOWED_SET = new Set<string>(ALLOWED_QUEUE_QA_STATUSES);

/**
 * Returns true if the lead's CRM QA status belongs to the 9 statuses that must appear
 * in both the QA Audit & Transcript Queue tab and All Leads tab:
 * Pending QA, TBD, In Progress, Qualified, Disqualified, Rework Needed, Reopened,
 * Rectified, Duplicate/Supp.
 */
export function isAllowedQueueQaStatus(
  leadOrStatus?: string | null | { qaStatusCrm?: string | null; rawLeadData?: Record<string, any> | null }
): boolean {
  const raw = extractRawQaStatus(leadOrStatus);
  // Treat missing/blank CRM status as Pending QA so leads without a CRM status aren't dropped
  if (!raw) return true;
  const canonical = normalizeQaStatusLabel(raw);
  return ALLOWED_SET.has(canonical);
}

/**
 * Checks whether a lead/job matches a QA status filter value from the Queue or All Leads UI.
 * Supports all 9 exact canonical statuses plus legacy category values (QUALIFIED, REJECTED, NEEDS_REVIEW, PENDING).
 */
export function matchesQaStatusFilter(
  filterValue: string | null | undefined,
  effectiveStatus?: string | null,
  crmStatus?: string | null,
  jobStatus?: string | null
): boolean {
  if (!filterValue || filterValue === 'ALL') return true;

  const trimmedFilter = filterValue.trim();
  const upperFilter = trimmedFilter.toUpperCase();
  const candidates = [effectiveStatus, crmStatus, jobStatus]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => normalizeQaStatusLabel(v));

  if (candidates.length === 0) {
    candidates.push('Pending QA');
  }

  // Legacy broad filter support
  if (upperFilter === 'NEEDS_REVIEW' || upperFilter === 'NEEDS REVIEW') {
    return candidates.some((c) => c === 'Needs Review' || c === 'Rework Needed' || c === 'Reopened');
  }
  if (upperFilter === 'REJECTED') {
    return candidates.some((c) => c === 'Disqualified' || c === 'Duplicate/Supp');
  }

  const wantedCanonical = normalizeQaStatusLabel(trimmedFilter);
  return candidates.some((c) => c.toLowerCase() === wantedCanonical.toLowerCase());
}

