'use client';

import React, { useEffect, useState } from 'react';
import {
  Plus,
  Shield,
  CheckCircle2,
  XCircle,
  Edit,
  Trash2,
  Code,
  Layers,
  Sparkles,
  RefreshCw,
  Eye,
  History,
  Play,
  FileText,
  AlertTriangle,
  Sliders,
  Terminal,
  Check,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { ClientConfig, CampaignConfig, ClientPromptVersion, CrmLeadItem, ProcessingJobItem } from '../../lib/types';
import {
  PromptBuilder,
  DEFAULT_PREVIEW_LEAD,
  DEFAULT_SAMPLE_RAW_TRANSCRIPT,
} from '../../lib/ai/promptBuilder';
import { usePopup } from './ui/Popup';

interface ClientsViewProps {
  clients: ClientConfig[];
  onRefresh: () => void;
  onSyncCrm?: () => void;
}

export default function ClientsView({ clients, onRefresh, onSyncCrm }: ClientsViewProps) {
  const popup = usePopup();
  // Create / Edit Client State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<Partial<ClientConfig> | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [globalPrompt, setGlobalPrompt] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [allowClientPromptFallback, setAllowClientPromptFallback] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Success Dialog after creation
  const [successClientCode, setSuccessClientCode] = useState<string | null>(null);
  const [isSyncingClient, setIsSyncingClient] = useState(false);

  // Client Details Drawer & Prompt Management State
  const [selectedClient, setSelectedClient] = useState<ClientConfig | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'prompt' | 'versions' | 'campaigns' | 'test'>('overview');
  const [promptInput, setPromptInput] = useState('');
  const [isSavingPrompt, setIsSavingPrompt] = useState(false);

  // Test Prompt Tool State
  const [testSampleTranscript, setTestSampleTranscript] = useState(DEFAULT_SAMPLE_RAW_TRANSCRIPT);
  const [testEffectivePrompt, setTestEffectivePrompt] = useState('');
  const [testPreviewOutput, setTestPreviewOutput] = useState('');
  const [testIncludeVerification, setTestIncludeVerification] = useState(true);
  const [showAssembledPrompt, setShowAssembledPrompt] = useState(false);
  const [isTestingPrompt, setIsTestingPrompt] = useState(false);
  const [clientRealLeads, setClientRealLeads] = useState<ProcessingJobItem[]>([]);
  const [isLoadingRealLeads, setIsLoadingRealLeads] = useState(false);
  const [selectedRealLeadId, setSelectedRealLeadId] = useState('');
  const [testLeadContext, setTestLeadContext] = useState<CrmLeadItem | null>(null);

  useEffect(() => {
    if (!selectedClient || detailTab !== 'test') return;
    let cancelled = false;
    setIsLoadingRealLeads(true);
    fetch(`/api/leads?clientCode=${encodeURIComponent(selectedClient.code)}&transcriptStatus=Raw&limit=50`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const jobsList: ProcessingJobItem[] = Array.isArray(data?.jobs) ? data.jobs : [];
        const withRaw = jobsList.filter((j) => Boolean(j.rawTranscript?.fullText?.trim()));
        setClientRealLeads(withRaw);
      })
      .catch(() => {
        if (!cancelled) setClientRealLeads([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingRealLeads(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedClient?.code, detailTab]);

  const handleSelectRealLead = (jobId: string) => {
    setSelectedRealLeadId(jobId);
    if (!jobId) {
      setTestLeadContext(null);
      setTestSampleTranscript(DEFAULT_SAMPLE_RAW_TRANSCRIPT);
      return;
    }
    const match = clientRealLeads.find((j) => j.id === jobId);
    if (match) {
      setTestSampleTranscript(match.rawTranscript?.fullText || DEFAULT_SAMPLE_RAW_TRANSCRIPT);
      setTestLeadContext(match.lead || null);
    }
  };

  const handleOpenCreate = () => {
    setEditingClient(null);
    setName('');
    setCode('');
    setGlobalPrompt('');
    setIsActive(true);
    setAllowClientPromptFallback(true);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (client: ClientConfig) => {
    setEditingClient(client);
    setName(client.name);
    setCode(client.code);
    setGlobalPrompt(client.globalPrompt || '');
    setIsActive(client.isActive);
    setAllowClientPromptFallback(client.allowClientPromptFallback ?? true);
    setIsModalOpen(true);
  };

  const handleOpenDetails = (client: ClientConfig) => {
    setSelectedClient(client);
    setPromptInput(client.globalPrompt || '');
    setDetailTab('overview');
    setTestEffectivePrompt('');
    setTestPreviewOutput('');
    setSelectedRealLeadId('');
    setTestLeadContext(null);
    setClientRealLeads([]);
    setTestSampleTranscript(DEFAULT_SAMPLE_RAW_TRANSCRIPT);
  };

  const handleSubmitClient = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      const cleanCode = code.toUpperCase().trim();
      const payload = {
        id: editingClient?.id,
        name: name.trim(),
        code: cleanCode,
        globalPrompt,
        isActive,
        allowClientPromptFallback,
      };

      const res = await fetch('/api/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (data.success) {
        setIsModalOpen(false);
        onRefresh();
        if (!editingClient) {
          setSuccessClientCode(cleanCode);
        }
      } else {
        await popup.message({ title: 'Could not save client', message: data.error || 'The client could not be saved.', tone: 'warning' });
      }
    } catch (err: any) {
      await popup.message({ title: 'Could not save client', message: err.message, tone: 'warning' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveNewPromptVersion = async () => {
    if (!selectedClient) return;
    setIsSavingPrompt(true);
    try {
      const res = await fetch('/api/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedClient.id,
          name: selectedClient.name,
          code: selectedClient.code,
          globalPrompt: promptInput,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setSelectedClient(data.client);
        onRefresh();
        await popup.message({ title: 'Prompt saved', message: `Created prompt version v${data.client.promptVersion || 1}.`, tone: 'success' });
      } else {
        await popup.message({ title: 'Could not update prompt', message: data.error || 'The prompt could not be saved.', tone: 'warning' });
      }
    } catch (e: any) {
      await popup.message({ title: 'Could not update prompt', message: e.message, tone: 'warning' });
    } finally {
      setIsSavingPrompt(false);
    }
  };

  const handleRunPromptTest = async () => {
    if (!selectedClient) return;
    setIsTestingPrompt(true);
    try {
      const res = await fetch('/api/clients/test-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientCode: selectedClient.code,
          campaignCode: testLeadContext?.campaignCode || undefined,
          promptText: promptInput || selectedClient.globalPrompt,
          sampleTranscript: testSampleTranscript,
          lead: testLeadContext || undefined,
          includeVerification: testIncludeVerification,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setTestEffectivePrompt(data.effectivePrompt);
        setTestPreviewOutput(data.previewOutput);
      } else {
        await popup.message({ title: 'Prompt test failed', message: data.error || 'The prompt could not be tested.', tone: 'warning' });
      }
    } catch (err: any) {
      await popup.message({ title: 'Prompt test failed', message: err.message, tone: 'warning' });
    } finally {
      setIsTestingPrompt(false);
    }
  };

  const handleSyncClientLeads = async (clientCode: string) => {
    setIsSyncingClient(true);
    try {
      const res = await fetch('/api/crm/sync', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        onRefresh();
        await popup.message({ title: 'CRM sync complete', message: `Fetched matching leads for client ${clientCode}.`, tone: 'success' });
      } else {
        await popup.message({ title: 'Sync failed', message: data.error || 'The CRM sync did not finish.', tone: 'warning' });
      }
    } catch (e: any) {
      await popup.message({ title: 'Sync failed', message: e.message, tone: 'warning' });
    } finally {
      setIsSyncingClient(false);
    }
  };

  const handleDeleteClient = async (client: ClientConfig) => {
    const campaignCount = client.campaigns?.length || 0;
    const campaignNote = campaignCount
      ? ` Its ${campaignCount} campaign${campaignCount === 1 ? '' : 's'} will be removed too.`
      : '';
    const accepted = await popup.confirm({
      title: 'Delete client',
      message: `Delete client ${client.name} (${client.code})?${campaignNote} Leads already in the queue stay.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!accepted) return;
    try {
      const res = await fetch(`/api/clients?code=${encodeURIComponent(client.code)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        await popup.message({ title: 'Could not delete client', message: data.error || 'Could not delete this client.', tone: 'warning' });
        return;
      }
      if (selectedClient?.code === client.code) setSelectedClient(null);
      onRefresh();
      await popup.message({ title: 'Client deleted', message: `${client.name} has been deleted.`, tone: 'success' });
    } catch (e: any) {
      await popup.message({ title: 'Could not delete client', message: e.message, tone: 'warning' });
    }
  };

  const handleDeleteCampaign = async (campaignCode: string, campaignName: string) => {
    const accepted = await popup.confirm({
      title: 'Delete campaign',
      message: `Delete campaign ${campaignName} (${campaignCode})? Leads already in the queue stay.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!accepted) return;
    try {
      const res = await fetch(`/api/campaigns?code=${encodeURIComponent(campaignCode)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        await popup.message({ title: 'Could not delete campaign', message: data.error || 'Could not delete this campaign.', tone: 'warning' });
        return;
      }
      setSelectedClient((current) =>
        current
          ? { ...current, campaigns: (current.campaigns || []).filter((cmp) => cmp.code !== campaignCode) }
          : current
      );
      onRefresh();
      await popup.message({ title: 'Campaign deleted', message: `${campaignName} has been deleted.`, tone: 'success' });
    } catch (e: any) {
      await popup.message({ title: 'Could not delete campaign', message: e.message, tone: 'warning' });
    }
  };

  const handleToggleActive = async (client: ClientConfig) => {
    try {
      const res = await fetch('/api/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: client.id,
          name: client.name,
          code: client.code,
          globalPrompt: client.globalPrompt,
          isActive: !client.isActive,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        onRefresh();
      } else {
        await popup.message({
          title: 'Could not update client',
          message: data.error || 'Failed to update client status.',
          tone: 'warning',
        });
      }
    } catch (e: any) {
      await popup.message({ title: 'Could not update client', message: e.message, tone: 'warning' });
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900/60 p-5 rounded-2xl border border-slate-800/80 backdrop-blur-sm">
        <div>
          <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
            <Shield className="w-5 h-5 text-blue-400" />
            Dynamic Client & Prompt Management
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Configure dynamic client codes and versioned AI transcript editing prompts.
          </p>
        </div>

        <button
          onClick={handleOpenCreate}
          className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-lg shadow-blue-500/20 transition-all cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Create New Client</span>
        </button>
      </div>

      {/* Client Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {clients.map((client) => {
          const promptConfigured = !!(client.globalPrompt && client.globalPrompt.trim().length > 0);
          const campaignCount = client.campaigns?.length || 0;
          const promptVersionTag = `v${client.promptVersion || 1}`;

          return (
            <div
              key={client.id || client.code}
              className={`relative bg-slate-900/80 border rounded-2xl p-5 flex flex-col justify-between space-y-4 shadow-lg transition-all ${
                client.isActive ? 'border-slate-800 hover:border-slate-700' : 'border-slate-800/50 opacity-75'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-xs font-bold text-blue-400 uppercase tracking-wider font-mono">
                      Code: {client.code}
                    </span>
                    <h3 className="text-base font-bold text-slate-100 mt-0.5">{client.name}</h3>
                  </div>

                  <span
                    className={`px-2.5 py-1 text-[10px] font-bold rounded-full border ${
                      client.isActive
                        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                        : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                    }`}
                  >
                    {client.isActive ? 'ACTIVE' : 'INACTIVE'}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                  {promptConfigured ? (
                    <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-300 border border-blue-500/30 font-semibold">
                      <Sparkles className="w-3 h-3 text-blue-400" />
                      Prompt Configured ({promptVersionTag})
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/30 font-bold">
                      <AlertTriangle className="w-3 h-3 text-amber-400" />
                      Configuration Required
                    </span>
                  )}

                  <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-medium">
                    <Layers className="w-3 h-3 text-slate-400" />
                    {campaignCount} {campaignCount === 1 ? 'Campaign' : 'Campaigns'}
                  </span>
                </div>

                <p className="text-xs text-slate-400 mt-3 line-clamp-3 italic font-sans bg-slate-950/60 p-3 rounded-xl border border-slate-800/80">
                  &ldquo;{client.globalPrompt || 'No global transcript editing prompt configured yet.'}&rdquo;
                </p>
              </div>

              {/* Card Bottom Actions */}
              <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
                <button
                  onClick={() => handleOpenDetails(client)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/20 text-blue-400 hover:bg-blue-600 hover:text-white border border-blue-500/30 text-xs font-semibold transition-all cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>Manage Prompt & Tabs</span>
                </button>

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => handleSyncClientLeads(client.code)}
                    disabled={isSyncingClient}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-colors"
                    title={`Trigger immediate CRM lead sync for Client ${client.code}`}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncingClient ? 'animate-spin text-blue-400' : ''}`} />
                  </button>

                  <button
                    onClick={() => handleOpenEdit(client)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-colors"
                    title="Edit Client Settings"
                  >
                    <Edit className="w-3.5 h-3.5" />
                  </button>

                  <button
                    onClick={() => handleDeleteClient(client)}
                    className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 border border-rose-500/30 transition-colors"
                    title={`Delete client ${client.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>

                  <button
                    onClick={() => handleToggleActive(client)}
                    className={`p-1.5 rounded-lg border transition-colors ${
                      client.isActive
                        ? 'bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 border-rose-500/30'
                        : 'bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 border-emerald-500/30'
                    }`}
                    title={client.isActive ? 'Deactivate Client' : 'Activate Client'}
                  >
                    {client.isActive ? <XCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* CREATE / EDIT CLIENT MODAL */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl p-6 shadow-2xl space-y-6">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <h3 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                <Shield className="w-5 h-5 text-blue-400" />
                {editingClient ? `Edit Client (${editingClient.code})` : 'Create New Dynamic Client'}
              </h3>
              <button
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-slate-200 text-sm font-semibold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitClient} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Client Name <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Software Finder 1050"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Client Code (Unique) <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!!editingClient?.code}
                    placeholder="e.g. 1050"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 uppercase font-mono focus:outline-none focus:border-blue-500 disabled:opacity-50"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Transcript Editing AI Prompt <span className="text-rose-400">*</span>
                </label>
                <textarea
                  rows={10}
                  required
                  placeholder="Enter this client's custom AI transcript editing instructions (output format, speaker formatting, tone, pitch/email/timeline guidelines)..."
                  value={globalPrompt}
                  onChange={(e) => setGlobalPrompt(e.target.value)}
                  className="prompt-editor w-full px-3 py-2 border border-slate-800 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-indigo-400"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  {globalPrompt.length} characters · ~{Math.max(1, Math.ceil(globalPrompt.length / 4))} tokens
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="rounded bg-slate-950 border-slate-800 text-blue-600 focus:ring-0"
                  />
                  <span>Client is Active (Participates in CRM Sync)</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowClientPromptFallback}
                    onChange={(e) => setAllowClientPromptFallback(e.target.checked)}
                    className="rounded bg-slate-950 border-slate-800 text-blue-600 focus:ring-0"
                  />
                  <span>Allow Client Prompt Fallback for missing campaigns</span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow transition-all disabled:opacity-50"
                >
                  {isSubmitting ? 'Saving Configuration...' : editingClient ? 'Update Client' : 'Create Client'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* NEWLY CREATED CLIENT SUCCESS DIALOG (Immediate First Sync Option) */}
      {successClientCode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 mx-auto flex items-center justify-center">
              <Check className="w-6 h-6" />
            </div>

            <div>
              <h3 className="text-lg font-bold text-slate-100">Client {successClientCode} Created!</h3>
              <p className="text-xs text-slate-400 mt-1">
                Client configuration has been saved in the database. CRM synchronization will now automatically include client code <strong className="text-slate-200">{successClientCode}</strong>.
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-2">
              <button
                onClick={async () => {
                  setSuccessClientCode(null);
                  await handleSyncClientLeads(successClientCode);
                }}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                Sync CRM Leads for {successClientCode} Now
              </button>

              <button
                onClick={() => setSuccessClientCode(null)}
                className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors"
              >
                Close & Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CLIENT DETAILS & PROMPT MANAGEMENT DRAWER */}
      {selectedClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-4xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            {/* Drawer Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/40">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-blue-600/20 text-blue-400 border border-blue-500/30">
                  <Shield className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                    {selectedClient.name}
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 text-xs font-mono font-bold border border-slate-700">
                      Code: {selectedClient.code}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400">
                    Prompt Version: <strong className="text-blue-400 font-mono">v{selectedClient.promptVersion || 1}</strong> | Status:{' '}
                    <strong className={selectedClient.isActive ? 'text-emerald-400' : 'text-rose-400'}>
                      {selectedClient.isActive ? 'Active' : 'Inactive'}
                    </strong>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDeleteClient(selectedClient)}
                  className="action-btn action-retry"
                  title={`Delete client ${selectedClient.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete client
                </button>
                <button
                  onClick={() => setSelectedClient(null)}
                  className="text-slate-400 hover:text-slate-200 text-base font-bold"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Drawer Tabs */}
            <div className="flex border-b border-slate-800 bg-slate-950/60 px-6 text-xs font-semibold text-slate-400">
              <button
                onClick={() => setDetailTab('overview')}
                className={`py-3 px-4 border-b-2 transition-all cursor-pointer ${
                  detailTab === 'overview' ? 'border-blue-500 text-blue-400' : 'border-transparent hover:text-slate-200'
                }`}
              >
                Overview
              </button>
              <button
                onClick={() => setDetailTab('prompt')}
                className={`py-3 px-4 border-b-2 transition-all cursor-pointer ${
                  detailTab === 'prompt' ? 'border-blue-500 text-blue-400' : 'border-transparent hover:text-slate-200'
                }`}
              >
                Transcript Prompt (v{selectedClient.promptVersion || 1})
              </button>
              <button
                onClick={() => setDetailTab('versions')}
                className={`py-3 px-4 border-b-2 transition-all cursor-pointer ${
                  detailTab === 'versions' ? 'border-blue-500 text-blue-400' : 'border-transparent hover:text-slate-200'
                }`}
              >
                Prompt History
              </button>
              <button
                onClick={() => setDetailTab('campaigns')}
                className={`py-3 px-4 border-b-2 transition-all cursor-pointer ${
                  detailTab === 'campaigns' ? 'border-blue-500 text-blue-400' : 'border-transparent hover:text-slate-200'
                }`}
              >
                Campaigns ({selectedClient.campaigns?.length || 0})
              </button>
              <button
                onClick={() => setDetailTab('test')}
                className={`py-3 px-4 border-b-2 transition-all cursor-pointer ${
                  detailTab === 'test' ? 'border-blue-500 text-blue-400' : 'border-transparent hover:text-slate-200'
                }`}
              >
                Test & Preview Prompt
              </button>
            </div>

            {/* Drawer Tab Content */}
            <div className="p-6 overflow-y-auto flex-1 space-y-6">
              {/* TAB 1: OVERVIEW */}
              {detailTab === 'overview' && (
                <div className="space-y-6 text-xs">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-slate-950 p-4 rounded-xl border border-slate-800">
                      <div className="text-slate-400 font-medium">Client Code</div>
                      <div className="text-lg font-bold text-slate-100 font-mono mt-1">{selectedClient.code}</div>
                    </div>
                    <div className="bg-slate-950 p-4 rounded-xl border border-slate-800">
                      <div className="text-slate-400 font-medium">Active Prompt Version</div>
                      <div className="text-lg font-bold text-blue-400 font-mono mt-1">
                        v{selectedClient.promptVersion || 1}
                      </div>
                    </div>
                    <div className="bg-slate-950 p-4 rounded-xl border border-slate-800">
                      <div className="text-slate-400 font-medium">Child Campaigns</div>
                      <div className="text-lg font-bold text-slate-100 mt-1">
                        {selectedClient.campaigns?.length || 0}
                      </div>
                    </div>
                  </div>

                  <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2">
                    <h4 className="font-bold text-slate-200 uppercase tracking-wider">Active Transcript Editing Directives</h4>
                    <p className="text-slate-300 whitespace-pre-wrap font-sans leading-relaxed">
                      {selectedClient.globalPrompt || 'No global transcript editing prompt configured.'}
                    </p>
                  </div>
                </div>
              )}

              {/* TAB 2: EDITING PROMPT (VERSIONED) */}
              {detailTab === 'prompt' && (
                <div className="space-y-4 text-xs">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="font-bold text-slate-200 uppercase tracking-wider">
                        Edit Client Transcript Editing Prompt
                      </h4>
                      <p className="text-slate-400 mt-0.5">
                        Saving updates will automatically increment the prompt version from <code className="text-blue-400 font-mono">v{selectedClient.promptVersion || 1}</code> to <code className="text-emerald-400 font-mono">v{(selectedClient.promptVersion || 1) + 1}</code>.
                      </p>
                    </div>

                    <button
                      onClick={handleSaveNewPromptVersion}
                      disabled={isSavingPrompt || !promptInput.trim()}
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow transition-all disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{isSavingPrompt ? 'Saving Version...' : 'Save New Prompt Version'}</span>
                    </button>
                  </div>

                  <textarea
                    rows={12}
                    value={promptInput}
                    onChange={(e) => setPromptInput(e.target.value)}
                    className="prompt-editor w-full p-4 border border-slate-800 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-indigo-400"
                  />
                  <p className="mt-2 text-[11px] text-slate-500">
                    {promptInput.length} characters · ~{Math.max(1, Math.ceil(promptInput.length / 4))} tokens
                  </p>
                </div>
              )}

              {/* TAB 3: PROMPT HISTORY */}
              {detailTab === 'versions' && (
                <div className="space-y-4 text-xs">
                  <h4 className="font-bold text-slate-200 uppercase tracking-wider flex items-center gap-2">
                    <History className="w-4 h-4 text-blue-400" />
                    Prompt Versioning History ({selectedClient.code})
                  </h4>

                  <div className="divide-y divide-slate-800 border border-slate-800 rounded-xl overflow-hidden bg-slate-950">
                    {(selectedClient.promptVersions && selectedClient.promptVersions.length > 0
                      ? selectedClient.promptVersions
                      : [
                          {
                            id: 'v1',
                            version: selectedClient.promptVersion || 1,
                            promptText: selectedClient.globalPrompt,
                            isActive: true,
                            createdBy: 'System / Admin',
                            createdAt: selectedClient.createdAt,
                          },
                        ]
                    ).map((pv: any) => (
                      <div key={pv.id} className="p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-blue-400 text-sm">
                            Version v{pv.version}
                          </span>
                          {pv.isActive ? (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold">
                              ACTIVE VERSION
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]">
                              ARCHIVED
                            </span>
                          )}
                        </div>
                        <p className="text-slate-300 font-mono text-[11px] bg-slate-900 p-3 rounded-lg border border-slate-800/80 whitespace-pre-wrap">
                          {pv.promptText}
                        </p>
                        <div className="text-[10px] text-slate-500">
                          Created by: <strong>{pv.createdBy || 'Admin'}</strong> on {new Date(pv.createdAt).toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* TAB 4: CAMPAIGNS LIST */}
              {detailTab === 'campaigns' && (
                <div className="space-y-4 text-xs">
                  <h4 className="font-bold text-slate-200 uppercase tracking-wider">
                    Campaigns Associated with Client {selectedClient.code}
                  </h4>

                  <div className="space-y-3">
                    {selectedClient.campaigns?.map((cmp) => (
                      <div key={cmp.id} className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex items-start justify-between gap-3">
                        <div>
                          <div className="font-bold text-slate-200 text-sm">
                            {cmp.name} ({cmp.code})
                          </div>
                          <div className="text-slate-400 mt-1">Asset: {cmp.assetTitle}</div>
                          <div className="text-slate-500 text-[11px] mt-1 italic">
                            &ldquo;{cmp.additionalEditingInstructions || 'No custom campaign instructions'}&rdquo;
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteCampaign(cmp.code, cmp.name)}
                          className="action-btn action-retry shrink-0"
                          title={`Delete campaign ${cmp.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </div>
                    )) || <div className="text-slate-500 italic">No child campaigns registered under client {selectedClient.code}.</div>}
                  </div>
                </div>
              )}

              {/* TAB 5: TEST PROMPT TOOL */}
              {detailTab === 'test' && (
                <div className="space-y-4 text-xs">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="font-bold text-slate-200 uppercase tracking-wider flex items-center gap-2">
                        <Terminal className="w-4 h-4 text-blue-400" />
                        Prompt Test & AI Output Preview Tool
                      </h4>
                      <p className="text-slate-400 mt-0.5">
                        Test your editing prompt against sample raw transcripts using Gemini AI without creating real database leads.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={testIncludeVerification}
                          onChange={(e) => setTestIncludeVerification(e.target.checked)}
                          className="rounded bg-slate-950 border-slate-700 text-emerald-500 focus:ring-0"
                        />
                        <span>Include Layer 3 CRM Verification</span>
                      </label>
                      <button
                        onClick={handleRunPromptTest}
                        disabled={isTestingPrompt || !(promptInput || selectedClient.globalPrompt || '').trim()}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow transition-all disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                      >
                        <Play className={`w-3.5 h-3.5 ${isTestingPrompt ? 'animate-spin' : ''}`} />
                        <span>{isTestingPrompt ? 'Running AI Test...' : 'Run Test Prompt Preview'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Load Real Lead Selector & CRM Context Strip */}
                  <div className="p-3.5 rounded-xl bg-slate-950/90 border border-slate-800 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <label className="text-slate-300 font-semibold flex items-center gap-1.5">
                        <FileText className="w-3.5 h-3.5 text-blue-400" />
                        <span>Load Real Lead ({selectedClient.code}):</span>
                      </label>
                      <select
                        value={selectedRealLeadId}
                        onChange={(e) => handleSelectRealLead(e.target.value)}
                        disabled={isLoadingRealLeads}
                        className="sm:w-96 px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                      >
                        <option value="">
                          {isLoadingRealLeads
                            ? 'Loading client leads with raw transcripts...'
                            : `Sample Demo Lead (${DEFAULT_PREVIEW_LEAD.contactName} · ${DEFAULT_PREVIEW_LEAD.companyName})`}
                        </option>
                        {clientRealLeads.map((job) => (
                          <option key={job.id} value={job.id}>
                            {job.leadRef} — {job.lead?.contactName || 'Unknown'} ({job.lead?.companyName || 'Company'})
                            {job.lead?.campaignCode ? ` [${job.lead.campaignCode}]` : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    {(() => {
                      const activeLead = testLeadContext || DEFAULT_PREVIEW_LEAD;
                      const isReal = Boolean(testLeadContext);
                      return (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold border ${
                              isReal
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-slate-800 text-slate-300 border-slate-700'
                            }`}
                          >
                            {isReal ? 'Real CRM Lead' : 'Sample Preview Context'}
                          </span>
                          <span>
                            Contact: <strong className="text-slate-200">{activeLead.contactName || 'N/A'}</strong>
                          </span>
                          <span>·</span>
                          <span>
                            Company: <strong className="text-slate-200">{activeLead.companyName || 'N/A'}</strong>
                          </span>
                          <span>·</span>
                          <span>
                            Title: <strong className="text-slate-200">{activeLead.jobTitle || 'N/A'}</strong>
                          </span>
                          <span>·</span>
                          <span>
                            Email: <strong className="text-blue-300 font-mono">{activeLead.email || 'N/A'}</strong>
                          </span>
                          {activeLead.campaignCode && (
                            <>
                              <span>·</span>
                              <span>
                                Campaign: <strong className="text-purple-300 font-mono">{activeLead.campaignCode}</strong>
                              </span>
                            </>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-semibold mb-1">Sample Raw Input Transcript:</label>
                      <textarea
                        rows={8}
                        value={testSampleTranscript}
                        onChange={(e) => setTestSampleTranscript(e.target.value)}
                        className="w-full p-3 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 font-mono text-[11px] leading-relaxed focus:outline-none focus:border-blue-500"
                      />
                    </div>

                    <div>
                      <label className="block text-slate-300 font-semibold mb-1">Generated Gemini AI Preview Output:</label>
                      <div className="w-full h-[180px] p-3 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 font-mono text-[11px] leading-relaxed overflow-y-auto whitespace-pre-wrap">
                        {testPreviewOutput || (isTestingPrompt ? 'Generating test response from Gemini AI...' : 'Click "Run Test Prompt Preview" to view AI output.')}
                      </div>
                    </div>
                  </div>

                  {/* Collapsible Assembled Prompt Debug Panel */}
                  {(() => {
                    const activePromptText = (promptInput || selectedClient.globalPrompt || '').trim();
                    const activeLead = testLeadContext || {
                      ...DEFAULT_PREVIEW_LEAD,
                      clientCode: selectedClient.code,
                    };
                    const activeCampaign = activeLead.campaignCode
                      ? selectedClient.campaigns?.find(
                          (cmp) => cmp.code.toUpperCase() === activeLead.campaignCode.toUpperCase()
                        )
                      : undefined;
                    let liveAssembledPrompt = testEffectivePrompt;
                    if (!liveAssembledPrompt && activePromptText) {
                      try {
                        liveAssembledPrompt = PromptBuilder.buildPrompt({
                          client: selectedClient,
                          campaign: activeCampaign,
                          lead: activeLead,
                          customClientPrompt: activePromptText,
                          rawTranscript: {
                            fullText: testSampleTranscript || DEFAULT_SAMPLE_RAW_TRANSCRIPT,
                            utterances: [],
                            confidence: 1,
                            languageCode: 'en-US',
                            durationSeconds: 120,
                          },
                        }).finalPrompt;
                      } catch {
                        liveAssembledPrompt = '';
                      }
                    }

                    return (
                      <div className="mt-4 rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setShowAssembledPrompt((prev) => !prev)}
                          className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-900/60 transition-colors cursor-pointer"
                        >
                          <span className="font-bold text-slate-300 uppercase tracking-wider text-[11px] flex items-center gap-2">
                            {showAssembledPrompt ? (
                              <ChevronDown className="w-3.5 h-3.5 text-blue-400" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                            )}
                            View Assembled Prompt Sent to Gemini
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            {testEffectivePrompt ? 'Last Test Run' : 'Live Preview'} · {liveAssembledPrompt.length} chars
                          </span>
                        </button>
                        {showAssembledPrompt && (
                          <div className="px-4 pb-4 border-t border-slate-800/80 pt-3">
                            <pre className="p-3 rounded-lg bg-slate-900 text-slate-300 font-mono text-[10px] whitespace-pre-wrap max-h-72 overflow-y-auto leading-relaxed">
                              {liveAssembledPrompt || 'Configure a client transcript editing prompt above to inspect the assembled prompt.'}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
