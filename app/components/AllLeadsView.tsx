'use client';

import React, { useEffect, useState } from 'react';
import {
  Search,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  FileCheck2,
  Users,
  ChevronLeft,
  ChevronRight,
  Filter,
  FilterX,
  Sparkles,
  FileText,
  Download,
  RefreshCw,
} from 'lucide-react';
import { ClientConfig, CampaignConfig, ProcessingJobItem, UserRole } from '../../lib/types';
import {
  downloadTranscriptCsv,
  formatCompactPromptVersion,
  getClientCurrentPromptVersion,
  isPromptVersionOutdated,
} from '../../lib/utils/transcriptHelpers';
import StatusBadge from './ui/StatusBadge';
import EmptyState from './ui/EmptyState';
import RowActions from './ui/RowActions';
import { usePopup } from './ui/Popup';
import type { ToastItem } from './ui/Toast';

interface AllLeadsViewProps {
  stats: {
    totalLeads: number;
    totalJobs: number;
    completedJobs: number;
    pendingJobs: number;
    failedJobs: number;
    qualifiedLeads: number;
    needsReviewLeads: number;
  };
  jobs: ProcessingJobItem[];
  clients: ClientConfig[];
  campaigns: CampaignConfig[];
  selectedClientCode: string;
  setSelectedClientCode: (code: string) => void;
  selectedCampaignCode: string;
  setSelectedCampaignCode: (code: string) => void;
  statusFilter: string;
  setStatusFilter: (status: string) => void;
  qaFilter: string;
  setQaFilter: (qa: string) => void;
  agentFilter: string;
  setAgentFilter: (agent: string) => void;
  dateFilter: string;
  setDateFilter: (date: string) => void;
  recordingFilter: string;
  setRecordingFilter: (recording: string) => void;
  transcriptFilter?: string;
  setTranscriptFilter?: (transcript: string) => void;
  customDateFrom?: string;
  setCustomDateFrom?: (from: string) => void;
  customDateTo?: string;
  setCustomDateTo?: (to: string) => void;
  agentOptions: string[];
  onClearFilters: () => void;
  onApplyFilters?: () => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  pagination: {
    page: number;
    limit: number;
    totalJobs: number;
    totalPages: number;
  };
  onPageChange: (page: number) => void;
  onLimitChange: (limit: number) => void;
  onSelectJob: (job: ProcessingJobItem) => void;
  onRetryJob: (jobId: string) => void;
  onJobFinished: (job: ProcessingJobItem) => void;
  onActionError: (message: string) => void;
  onNotify?: (tone: ToastItem['tone'], message: string) => void;
  onDeleted?: () => void;
  onBulkReprocessed?: () => void;
  isProcessingPaused?: boolean;
  onTogglePause?: () => void;
  userRole?: UserRole;
}

export default function AllLeadsView({
  stats,
  jobs,
  clients,
  campaigns,
  selectedClientCode,
  setSelectedClientCode,
  selectedCampaignCode,
  setSelectedCampaignCode,
  qaFilter,
  setQaFilter,
  statusFilter,
  setStatusFilter,
  agentFilter,
  setAgentFilter,
  dateFilter,
  setDateFilter,
  recordingFilter,
  setRecordingFilter,
  transcriptFilter = 'ALL',
  setTranscriptFilter = () => {},
  customDateFrom = '',
  setCustomDateFrom = () => {},
  customDateTo = '',
  setCustomDateTo = () => {},
  agentOptions,
  onClearFilters,
  onApplyFilters,
  searchQuery,
  setSearchQuery,
  pagination,
  onPageChange,
  onLimitChange,
  onSelectJob,
  onRetryJob,
  onJobFinished,
  onActionError,
  onNotify,
  onDeleted,
  onBulkReprocessed,
  isProcessingPaused = false,
  onTogglePause,
  userRole = 'ADMIN',
}: AllLeadsViewProps) {
  const popup = usePopup();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkReprocessing, setBulkReprocessing] = useState<{ done: number; total: number } | null>(null);

  const pageIds = jobs.map((job) => job.id);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));
  const somePageSelected = pageIds.some((id) => selectedIds.includes(id));
  const selectedReprocessableJobs = jobs.filter((job) => selectedIds.includes(job.id) && !!job.rawTranscript);

  useEffect(() => {
    const visible = new Set(pageIds);
    setSelectedIds((current) => {
      const next = current.filter((id) => visible.has(id));
      return next.length === current.length ? current : next;
    });
  }, [pageIds.join('|')]);

  const toggleSelectAll = () => {
    setSelectedIds((current) =>
      allPageSelected ? current.filter((id) => !pageIds.includes(id)) : Array.from(new Set([...current, ...pageIds]))
    );
  };

  const handleBulkReprocess = async () => {
    const eligible = selectedReprocessableJobs;
    if (eligible.length === 0) {
      onNotify?.('warning', 'None of the selected leads have a raw transcript ready for AI re-editing.');
      return;
    }
    setBulkReprocessing({ done: 0, total: eligible.length });
    let succeeded = 0;
    let failed = 0;
    try {
      for (const job of eligible) {
        try {
          const res = await fetch(`/api/jobs/${job.id}/reprocess`, { method: 'POST' });
          const data = await res.json();
          if (res.ok && data.success) {
            succeeded += 1;
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
        setBulkReprocessing((prev) => (prev ? { ...prev, done: prev.done + 1 } : null));
      }
      setSelectedIds([]);
      onBulkReprocessed?.();
      onNotify?.(
        failed > 0 && succeeded === 0 ? 'warning' : 'success',
        `Bulk AI re-edit finished: ${succeeded} succeeded${failed > 0 ? `, ${failed} failed` : ''}.`
      );
    } finally {
      setBulkReprocessing(null);
    }
  };

  const handleExportCsv = (onlySelected = false) => {
    const rows = onlySelected && selectedIds.length > 0
      ? jobs.filter((job) => selectedIds.includes(job.id))
      : jobs;
    if (rows.length === 0) {
      onNotify?.('warning', 'No leads available to export.');
      return;
    }
    downloadTranscriptCsv(rows, `all-leads-transcripts-page-${pagination?.page || 1}.csv`);
    onNotify?.('success', `Exported ${rows.length} lead${rows.length === 1 ? '' : 's'} with transcripts to CSV.`);
  };

  const availableCampaigns =
    selectedClientCode !== 'ALL'
      ? campaigns.filter((c) => c.clientCode.toUpperCase() === selectedClientCode.toUpperCase())
      : campaigns;
  const filtersActive = [selectedClientCode, selectedCampaignCode, statusFilter, qaFilter, agentFilter, dateFilter, recordingFilter, transcriptFilter, searchQuery, customDateFrom, customDateTo].some((value) => value && value !== 'ALL');
  const filterClass = 'bg-slate-950/60 border border-slate-800/60 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-blue-500/80 transition-all';

  return (
    <div className="space-y-6">
      {/* Header Title Banner */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-slate-900/60 p-5 rounded-2xl border border-slate-800/40 backdrop-blur-md shadow-lg">
        <div>
          <h2 className="text-xl font-black text-slate-100 flex items-center gap-2.5">
            <Users className="w-6 h-6 text-blue-400" />
            CRM Sales Leads Directory
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Stored CRM leads. Each lead is listed once, even when several jobs exist for it.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => handleExportCsv(selectedIds.length > 0)}
            disabled={jobs.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-40"
            title={
              selectedIds.length > 0
                ? `Export ${selectedIds.length} selected lead(s) with Raw & Verified Transcripts`
                : 'Export current page leads with Raw & Verified Transcripts'
            }
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>{selectedIds.length > 0 ? `Export CSV (${selectedIds.length})` : 'Export CSV'}</span>
          </button>
          <span className="px-3.5 py-1.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-bold shadow-sm">
            Total Leads: {stats.totalLeads}
          </span>
        </div>
      </div>

      {/* Paused Warning Banner */}
      {isProcessingPaused && (
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-amber-300">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 animate-pulse" />
            <div className="text-xs">
              <strong className="text-amber-400">Continuous AI Processing is STOPPED & LOCKED:</strong> All background Speech-to-Text and Gemini API credit usage is disabled until you manually click Start Pipeline.
            </div>
          </div>
          {userRole === 'ADMIN' && onTogglePause && (
            <button
              onClick={onTogglePause}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-500 text-slate-950 hover:bg-emerald-400 font-bold text-xs shrink-0 transition-colors cursor-pointer shadow-md"
            >
              Start Pipeline
            </button>
          )}
        </div>
      )}

      {/* Quick KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        <div className="glass-panel p-4 rounded-xl relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total CRM Leads</span>
            <Users className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-black text-slate-100 mt-2">{stats.totalLeads}</div>
          <p className="text-[10px] text-slate-500 mt-1">Stored leads</p>
        </div>

        <div className="glass-panel p-4 rounded-xl relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Transcribed</span>
            <FileCheck2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-black text-emerald-400 mt-2">{stats.completedJobs}</div>
          <p className="text-[10px] text-slate-500 mt-1">STT & Gemini Edited</p>
        </div>

        <div className="glass-panel p-4 rounded-xl relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">In Queue</span>
            <Clock className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-black text-amber-400 mt-2">{stats.pendingJobs}</div>
          <p className="text-[10px] text-slate-500 mt-1">Awaiting Processing</p>
        </div>

        <div className="glass-panel p-4 rounded-xl relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Qualified</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-black text-emerald-400 mt-2">{stats.qualifiedLeads}</div>
          <p className="text-[10px] text-slate-500 mt-1">Manually / CRM Qualified</p>
        </div>

        <div className="glass-panel p-4 rounded-xl relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Needs Review</span>
            <AlertTriangle className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-black text-amber-400 mt-2">{stats.needsReviewLeads}</div>
          <p className="text-[10px] text-slate-500 mt-1">Requires Manual Audit</p>
        </div>

        <div className="glass-panel p-4 rounded-xl relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Failed</span>
            <XCircle className="w-4 h-4 text-rose-400" />
          </div>
          <div className="text-2xl font-black text-rose-400 mt-2">{stats.failedJobs}</div>
          <p className="text-[10px] text-slate-500 mt-1">Pipeline Retry Needed</p>
        </div>
      </div>

      {/* Main CRM Table Card Container */}
      <div className="glass-card rounded-2xl overflow-hidden shadow-xl border border-slate-800/40">
        {/* Filters Toolbar */}
        <div className="p-4 bg-slate-900/60 border-b border-slate-800/40 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-4 h-4 absolute left-3.5 top-2.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search leads (ID, email, company, contact)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-slate-950/60 border border-slate-800/60 rounded-xl pl-9 pr-8 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-400 transition-all"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery('')} className="absolute right-2 top-2 text-slate-400 hover:text-slate-100" aria-label="Clear search">
                  ×
                </button>
              )}
            </div>

            <select
              value={selectedClientCode}
              onChange={(e) => setSelectedClientCode(e.target.value)}
              className={filterClass}
              aria-label="Client"
            >
              <option value="ALL">All Clients</option>
              {clients.map((client) => (
                <option key={client.id} value={client.code}>
                  {client.code} - {client.name}
                </option>
              ))}
            </select>

            <select
              value={selectedCampaignCode}
              onChange={(e) => setSelectedCampaignCode(e.target.value)}
              className={filterClass}
              aria-label="Campaign"
            >
              <option value="ALL">All Campaigns</option>
              {availableCampaigns.map((cmp) => (
                <option key={cmp.id} value={cmp.code}>
                  {cmp.code} - {cmp.name}
                </option>
              ))}
            </select>

            <select
              value={qaFilter}
              onChange={(e) => setQaFilter(e.target.value)}
              className={filterClass}
              aria-label="Quality"
            >
              <option value="ALL">All QA Statuses</option>
              <option value="Pending QA">Pending QA</option>
              <option value="TBD">TBD</option>
              <option value="In Progress">In Progress</option>
              <option value="Qualified">Qualified</option>
              <option value="Disqualified">Disqualified</option>
              <option value="Rework Needed">Rework Needed</option>
              <option value="Reopened">Reopened</option>
              <option value="Rectified">Rectified</option>
              <option value="Duplicate/Supp">Duplicate/Supp</option>
            </select>

            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={filterClass} aria-label="Pipeline status">
              <option value="ALL">All pipeline statuses</option>
              <option value="Queued">Queued</option>
              <option value="Processing">Processing</option>
              <option value="Completed">Completed</option>
              <option value="Failed">Failed</option>
              <option value="Skipped">Skipped</option>
              <option value="Waiting Recording">Waiting for recording</option>
              <option value="Not Eligible">Not eligible</option>
            </select>

            <select value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)} className={filterClass} aria-label="Agent">
              <option value="ALL">All agents</option>
              {agentOptions.map((agent) => (
                <option key={agent} value={agent}>{agent}</option>
              ))}
            </select>

            <select value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className={filterClass} aria-label="Created date">
              <option value="ALL">All dates</option>
              <option value="today">Today</option>
              <option value="7">Last 7 days</option>
              <option value="monthly">Monthly</option>
              <option value="custom">Custom Range</option>
            </select>

            {dateFilter === 'custom' && (
              <div className="flex items-center gap-1.5 bg-slate-900/90 border border-blue-500/50 rounded-xl px-2.5 py-1 text-xs text-slate-200">
                <span className="text-[10px] font-bold uppercase tracking-wider text-blue-400">From:</span>
                <input
                  type="date"
                  value={customDateFrom}
                  onChange={(e) => setCustomDateFrom(e.target.value)}
                  className="bg-slate-950/80 border border-slate-700/80 rounded-lg px-2 py-0.5 text-xs text-slate-100 focus:outline-none focus:border-blue-400 [color-scheme:dark]"
                  aria-label="Start date"
                />
                <span className="text-[10px] font-bold uppercase tracking-wider text-blue-400 ml-1">To:</span>
                <input
                  type="date"
                  value={customDateTo}
                  onChange={(e) => setCustomDateTo(e.target.value)}
                  className="bg-slate-950/80 border border-slate-700/80 rounded-lg px-2 py-0.5 text-xs text-slate-100 focus:outline-none focus:border-blue-400 [color-scheme:dark]"
                  aria-label="End date"
                />
              </div>
            )}

            <select
              value={transcriptFilter}
              onChange={(e) => setTranscriptFilter(e.target.value)}
              className={filterClass}
              aria-label="Transcript status"
            >
              <option value="ALL">All Transcripts</option>
              <option value="Verified">Verified ✓</option>
              <option value="Edited">AI Edited ✨</option>
              <option value="Raw">Raw STT 📝</option>
              <option value="Generating">Generating ⏳</option>
              <option value="Not Generated">Not Generated</option>
            </select>

            <select value={recordingFilter} onChange={(e) => setRecordingFilter(e.target.value)} className={filterClass} aria-label="Recording">
              <option value="ALL">All recordings</option>
              <option value="yes">Has recording</option>
              <option value="no">No recording</option>
            </select>

            <button
              type="button"
              onClick={onApplyFilters}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-blue-600 hover:bg-blue-500 shadow-md shadow-blue-500/20 active:scale-95 transition-all cursor-pointer"
            >
              <Filter className="w-3.5 h-3.5" />
              Apply
            </button>

            {filtersActive && (
              <button type="button" onClick={onClearFilters} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-300 border border-slate-700 hover:text-slate-100 hover:border-slate-500">
                <FilterX className="w-3.5 h-3.5" />
                Clear filters
              </button>
            )}
          </div>

          <div className="text-xs text-slate-400 font-medium">
            Total Matches: <strong className="text-slate-100 font-bold">{pagination?.totalJobs || jobs.length}</strong>
          </div>
        </div>

        {/* All Leads CRM Table */}
        <div className="overflow-x-auto">
          <table className="lead-table w-full min-w-[54rem] table-fixed border-collapse text-left text-xs">
            <colgroup>
              <col className="w-16" />
              <col className="w-[6.5rem]" />
              <col />
              <col />
              <col />
              <col className="w-[10.5rem]" />
              <col className="w-[7.5rem]" />
              <col className="w-[11rem]" />
            </colgroup>
            {selectedIds.length > 0 && (
              <caption className="px-4 py-2 text-left bg-slate-950/60 border-b border-slate-800/40">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold text-slate-300">{selectedIds.length} selected</span>
                  <button
                    type="button"
                    className="btn-secondary inline-flex items-center gap-1.5"
                    disabled={!!bulkReprocessing || selectedReprocessableJobs.length === 0}
                    onClick={() => void handleBulkReprocess()}
                    title={
                      selectedReprocessableJobs.length === 0
                        ? 'Select leads with a raw transcript to re-run AI edit'
                        : `Re-run AI edit on ${selectedReprocessableJobs.length} selected lead(s) with raw transcripts`
                    }
                  >
                    {bulkReprocessing ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                    )}
                    <span>
                      {bulkReprocessing
                        ? `Re-running AI Edit (${bulkReprocessing.done}/${bulkReprocessing.total})...`
                        : `Re-run AI Edit (${selectedReprocessableJobs.length})`}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary inline-flex items-center gap-1.5"
                    onClick={() => handleExportCsv(true)}
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export CSV
                  </button>
                  <button
                    type="button"
                    className="action-btn action-delete action-compact"
                    onClick={() => {
                      const ids = [...selectedIds];
                      const count = ids.length;
                      void (async () => {
                        const accepted = await popup.confirm({
                          title: 'Delete selected leads',
                          message: `Delete ${count} selected lead${count === 1 ? '' : 's'}? They leave the queue and All Leads, and the pipeline will not pick them up again.`,
                          confirmLabel: 'Delete',
                          tone: 'danger',
                        });
                        if (!accepted) return;
                        try {
                          const res = await fetch('/api/leads/delete', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ ids }),
                          });
                          const data = await res.json();
                          if (!data.success) {
                            await popup.message({
                              title: 'Could not delete',
                              message: data.error || 'These leads could not be deleted.',
                              tone: 'warning',
                            });
                            return;
                          }
                          setSelectedIds([]);
                          onDeleted?.();
                          await popup.message({
                            title: 'Leads deleted',
                            message: `${data.deleted.length} lead${data.deleted.length === 1 ? '' : 's'} deleted.`,
                            tone: 'success',
                          });
                        } catch (err: unknown) {
                          await popup.message({
                            title: 'Could not delete',
                            message: err instanceof Error ? err.message : 'These leads could not be deleted.',
                            tone: 'warning',
                          });
                        }
                      })();
                    }}
                  >
                    Delete selected
                  </button>
                </div>
              </caption>
            )}
            <thead className="bg-slate-900/60 text-slate-400 font-bold uppercase tracking-wider border-b border-slate-800/40">
              <tr>
                <th className="py-3 px-2 text-center">
                  <label className="inline-flex items-center justify-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={allPageSelected}
                      ref={(element) => {
                        if (element) element.indeterminate = somePageSelected && !allPageSelected;
                      }}
                      onChange={toggleSelectAll}
                      disabled={jobs.length === 0}
                      aria-label="Select all leads on this page"
                      title="Select all"
                    />
                    <span>SR</span>
                  </label>
                </th>
                <th className="py-3 px-3">CREATED</th>
                <th className="py-3 px-3">LEAD</th>
                <th className="py-3 px-3">COMPANY</th>
                <th className="py-3 px-3" title="Campaign and agent">CAMPAIGN</th>
                <th className="py-3 px-3">TRANSCRIPT</th>
                <th className="py-3 px-3">QUALITY</th>
                <th className="py-3 px-2 text-right">ACTIONS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/20 bg-slate-950/20 text-slate-300">
              {jobs.length > 0 ? (
                jobs.map((job, index) => {
                  const srNo = (pagination.page - 1) * pagination.limit + index + 1;
                  const lead = job.lead;
                  const rawQaStatus = (lead?.qaStatusCrm || job.qaStatus || 'Pending QA').toString().trim();
                  const effectiveQa = job.manualOverrideStatus || job.qaStatus || rawQaStatus;

                  const rawLeadDate = (lead as any)?.rawLeadData?.created_at_utc || (lead as any)?.rawLeadData?.created_at || (lead as any)?.rawLeadData?.lead_date || lead?.createdAt || lead?.syncedAt || job.createdAt;
                  const dateStr = typeof rawLeadDate === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(rawLeadDate)
                    ? rawLeadDate.replace(' ', 'T') + (rawLeadDate.includes('Z') ? '' : 'Z')
                    : rawLeadDate;
                  const createdDateObj = new Date(dateStr);
                  const validDate = !Number.isNaN(createdDateObj.getTime());
                  const formattedDate = validDate
                    ? createdDateObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
                    : '—';
                  const formattedTime = validDate
                    ? `${createdDateObj.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'UTC' })} UTC`
                    : '';

                  return (
                    <tr key={job.id} className="hover:bg-indigo-500/10 transition-all">
                      {/* SR NO. */}
                      <td className="px-2 py-2 text-center align-middle font-bold font-mono text-slate-400">
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(job.id)}
                            onChange={() =>
                              setSelectedIds((current) =>
                                current.includes(job.id) ? current.filter((id) => id !== job.id) : [...current, job.id]
                              )
                            }
                            aria-label={`Select ${lead?.companyName || srNo}`}
                          />
                          {srNo}
                        </label>
                      </td>

                      {/* CREATED DATE */}
                      <td className="whitespace-nowrap px-3 py-2 align-middle">
                        <div className="font-semibold text-slate-200">{formattedDate}</div>
                        <div className="font-mono text-[10px] text-slate-400">{formattedTime}</div>
                      </td>

                      {/* LEAD INFO */}
                      <td className="px-3 py-2 align-middle">
                        <div className="truncate text-sm font-semibold text-slate-100">
                          {lead?.contactName || 'Lead Name'}
                        </div>
                        <div className="truncate text-[11px] text-slate-400" title={lead?.email || ''}>
                          {lead?.email || 'No email'}
                        </div>
                        <div className="truncate text-[11px] text-slate-500">
                          {lead?.phone || lead?.leadRef || 'No phone'}
                        </div>
                      </td>

                      {/* COMPANY */}
                      <td className="px-3 py-2 align-middle">
                        <div className="truncate text-sm font-semibold text-slate-100" title={lead?.companyName || ''}>
                          {lead?.companyName || 'Company'}
                        </div>
                        <div className="truncate text-[11px] text-slate-400">
                          {[lead?.jobTitle, lead?.country].filter(Boolean).join(' · ') || 'Details unavailable'}
                        </div>
                      </td>

                      {/* CAMPAIGN / AGENT */}
                      <td className="px-3 py-2 align-middle">
                        <div className="truncate font-semibold text-slate-200" title={`${lead?.campaignName || lead?.campaignCode || ''} · ${lead?.clientCode || ''}`}>
                          {lead?.campaignName || `Campaign ${lead?.campaignCode}`}
                          {lead?.clientCode ? ` · ${lead.clientCode}` : ''}
                        </div>
                        <div className="truncate text-[11px] text-slate-400">
                          {lead?.agentName || 'Unassigned'}
                        </div>
                        {job.stepError && (
                          <div className="mt-0.5 truncate text-[11px] text-amber-300" title={job.stepError}>{job.stepError}</div>
                        )}
                      </td>

                      {/* TRANSCRIPT STATUS & PROMPT VERSION */}
                      <td className="px-3 py-2 align-middle">
                        <div className="flex flex-col gap-1">
                          {job.verifiedTranscript ? (
                            <>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 w-fit">
                                <Sparkles className="w-3 h-3 text-emerald-400 shrink-0" />
                                Verified
                              </span>
                              {job.verificationResult?.hasAssetMismatch && (
                                <span className="text-[10px] font-bold text-rose-300 flex items-center gap-0.5">
                                  ⚠️ Asset Mismatch
                                </span>
                              )}
                              {job.verificationResult?.hasCorrections && (
                                <span className="text-[10px] text-slate-400">
                                  {job.verificationResult.corrections.length} corrected
                                </span>
                              )}
                            </>
                          ) : job.editedTranscript ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-500/15 text-blue-300 border border-blue-500/30 w-fit">
                              <Sparkles className="w-3 h-3 text-blue-400 shrink-0" />
                              AI Edited
                            </span>
                          ) : job.rawTranscript ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 w-fit">
                              <FileText className="w-3 h-3 text-indigo-400 shrink-0" />
                              Raw STT
                            </span>
                          ) : ['TRANSCRIBING', 'AI_EDITING', 'AI_VERIFYING'].includes(job.status) ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 w-fit">
                              <Clock className="w-3 h-3 text-amber-400 shrink-0 animate-spin" />
                              Generating
                            </span>
                          ) : job.status === 'FAILED' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30 w-fit">
                              Failed
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800 text-slate-400 border border-slate-700/50 w-fit">
                              Not Generated
                            </span>
                          )}

                          {job.promptVersionUsed && (() => {
                            const currentClientVersion = getClientCurrentPromptVersion(job, clients);
                            const outdated = isPromptVersionOutdated(job.promptVersionUsed, currentClientVersion);
                            const shortVer = formatCompactPromptVersion(job.promptVersionUsed);
                            return (
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border w-fit ${
                                  outdated
                                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                    : 'bg-slate-800/90 text-slate-300 border-slate-700'
                                }`}
                                title={
                                  outdated
                                    ? `${job.promptVersionUsed} (Outdated — client is now on v${currentClientVersion})`
                                    : `Prompt version: ${job.promptVersionUsed}`
                                }
                              >
                                {shortVer}{outdated ? ' • Outdated' : ''}
                              </span>
                            );
                          })()}
                        </div>
                      </td>

                      {/* QUALITY BADGE */}
                      <td className="overflow-hidden px-3 py-2 align-middle">
                        <StatusBadge status={effectiveQa} size="sm" />
                      </td>

                      {/* ACTIONS */}
                      <td className="px-2 py-2 text-right align-middle">
                        <RowActions
                          job={job}
                          reviewLabel="Details"
                          onSelect={onSelectJob}
                          onRetry={onRetryJob}
                          onFinished={onJobFinished}
                          onError={onActionError}
                          onDeleted={onDeleted}
                        />
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={8} className="py-4">
                    <EmptyState
                      icon={<FilterX className="w-8 h-8 text-slate-500" />}
                      title="No matching leads"
                      description="No lead records match your search filters. Try clearing search filters or sync CRM leads."
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Toolbar */}
        {pagination && pagination.totalJobs > 0 && (
          <div className="px-4 py-3.5 bg-slate-900/60 border-t border-slate-800/40 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <span>
                Showing <strong className="text-slate-200">{Math.min(((isNaN(pagination.page) ? 1 : pagination.page) - 1) * (isNaN(pagination.limit) ? 25 : pagination.limit) + 1, pagination.totalJobs)}</strong> to{' '}
                <strong className="text-slate-200">{Math.min((isNaN(pagination.page) ? 1 : pagination.page) * (isNaN(pagination.limit) ? 25 : pagination.limit), pagination.totalJobs)}</strong> of{' '}
                <strong className="text-slate-200">{pagination.totalJobs}</strong> leads
              </span>
            </div>

            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-400">Per page:</span>
                <select
                  value={isNaN(pagination.limit) || !pagination.limit ? 25 : pagination.limit}
                  onChange={(e) => {
                    const val = parseInt(e.target.value, 10);
                    onLimitChange(isNaN(val) ? 25 : val);
                  }}
                  className="bg-slate-950/60 border border-slate-800/60 rounded-lg px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => onPageChange(isNaN(pagination.page) ? 1 : pagination.page - 1)}
                  disabled={isNaN(pagination.page) || pagination.page <= 1}
                  className="p-1.5 rounded-lg bg-slate-800/60 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-40 transition-colors"
                  title="Previous Page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <span className="px-2 font-mono text-xs text-slate-300">
                  Page {isNaN(pagination.page) ? 1 : pagination.page} / {isNaN(pagination.totalPages) ? 1 : pagination.totalPages}
                </span>

                <button
                  onClick={() => onPageChange(isNaN(pagination.page) ? 1 : pagination.page + 1)}
                  disabled={isNaN(pagination.page) || isNaN(pagination.totalPages) || pagination.page >= pagination.totalPages}
                  className="p-1.5 rounded-lg bg-slate-800/60 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-40 transition-colors"
                  title="Next Page"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
