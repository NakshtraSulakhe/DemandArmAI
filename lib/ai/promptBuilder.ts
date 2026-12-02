import type { ClientConfig, CampaignConfig, CrmLeadItem, RawTranscriptData } from '../types';

export const DEFAULT_SAMPLE_RAW_TRANSCRIPT = `Hello, this is Sarah.
Hi Sarah, this is Mark calling regarding enterprise medical billing software for Austin Neurosurgical Institute. Am I speaking with Sarah Jenkins, Operations Manager?
Yes, speaking.
Great, I wanted to confirm your email address as s.jenkins@austinneuro.com, is that correct?
Yes, that's correct.
Are you currently looking to evaluate a new billing solution in the coming months?
Yes, we are actively looking because we need Epic EHR integration.
What timeframe are you expecting — one to two months, two to three months, or three to six months?
Around three to six months.
Thank you for your time today. Have a great day.`;

export const DEFAULT_PREVIEW_LEAD: CrmLeadItem = {
  id: 'preview-lead',
  leadRef: 'PREVIEW-001',
  clientCode: 'PREVIEW',
  campaignCode: 'PREVIEW_CMP',
  contactName: 'Sarah Jenkins',
  jobTitle: 'Operations Manager',
  companyName: 'Austin Neurosurgical Institute',
  industry: 'Healthcare',
  email: 's.jenkins@austinneuro.com',
  recordingUrl: '',
  syncedAt: new Date(0).toISOString(),
};

export interface PromptBuilderInput {
  client: ClientConfig;
  campaign?: CampaignConfig;
  lead?: CrmLeadItem;
  rawTranscript?: RawTranscriptData;
  customClientPrompt?: string;
  customCampaignPrompt?: string;
}

export interface AssembledPromptResult {
  systemInstructions: string;
  clientPromptSection: string;
  campaignPromptSection: string;
  crmContextSection: string;
  rawTranscriptSection: string;
  finalPrompt: string;
  versionTag: string;
}

export class PromptBuilder {
  /**
   * Assembles a 100% client-driven transcript editing prompt:
   * 1. Minimal Technical Output Rules (non-conflicting guardrails only)
   * 2. Client Editing Directives (sole authority on formatting, tone, and call rules)
   * 3. Campaign Directives (Asset / Solution Title, Value Propositions, Campaign Instructions)
   * 4. CRM Lead Context (ground-truth metadata)
   * 5. Original Raw Transcript
   */
  public static buildPrompt(input: PromptBuilderInput): AssembledPromptResult {
    const { client, campaign, lead, rawTranscript, customClientPrompt, customCampaignPrompt } = input;

    const systemInstructions = `TECHNICAL OUTPUT RULES:
- Follow the CLIENT EDITING DIRECTIVES and CAMPAIGN DIRECTIVES strictly as your primary instructions.
- Use CRM LEAD CONTEXT and CAMPAIGN DIRECTIVES as ground-truth metadata when referenced by the directives.
- Output ONLY the final edited transcript text. Do not include markdown code fences, explanations, or meta-commentary.`;

    const clientPromptText = (customClientPrompt ?? client.globalPrompt ?? '').trim();
    if (rawTranscript && !clientPromptText) {
      throw new Error(
        `Client ${client.code} does not have a Transcript Editing AI Prompt configured. Add a client prompt in Configuration before running.`
      );
    }

    const clientVersion = client.promptVersion || 1;
    const clientPromptSection = `CLIENT EDITING DIRECTIVES (${client.name} - Code: ${client.code} | Prompt Version: v${clientVersion}):
${clientPromptText || '[No client editing prompt configured]'}`;

    let campaignPromptSection = '';
    let versionTag = `${client.code}_v${clientVersion}`;

    if (campaign) {
      const campPrompt = (customCampaignPrompt ?? campaign.additionalEditingInstructions ?? '').trim();
      versionTag += ` + ${campaign.code}`;
      campaignPromptSection = `CAMPAIGN DIRECTIVES (${campaign.name} - Code: ${campaign.code}):
- Asset / Solution Title: ${campaign.assetTitle || 'Solution Overview'}
- Value Propositions:
${(campaign.valueProps || []).map((vp) => `  * ${vp}`).join('\n') || '  * N/A'}${campPrompt ? `\n- Campaign Additional Instructions: ${campPrompt}` : ''}`;
    }

    const raw = lead?.rawLeadData || {};
    const form = lead?.formData || {};
    const verifiedEmail = lead?.email || raw.email || form.email || '';
    const verifiedPhone = lead?.phone || raw.phone || form.phone || '';
    const verifiedJobTitle = lead?.jobTitle || raw.job_title || raw.title || form.job_title || 'Executive';
    const verifiedCompany = lead?.companyName || raw.company_name || raw.company || form.company_name || 'N/A';

    const crmContextSection = lead
      ? `CRM LEAD CONTEXT:
- Lead Reference: ${lead.leadRef}
- Contact Person: ${lead.contactName} (${verifiedJobTitle})
- Target Company: ${verifiedCompany} (${lead.industry || 'Industry N/A'})
- Verified Email: ${verifiedEmail || 'N/A'}${verifiedPhone ? `\n- Phone: ${verifiedPhone}` : ''}${lead.country ? `\n- Country: ${lead.country}` : ''}`
      : `CRM LEAD CONTEXT (Sample Preview):
- Lead Reference: ${DEFAULT_PREVIEW_LEAD.leadRef}
- Contact Person: ${DEFAULT_PREVIEW_LEAD.contactName} (${DEFAULT_PREVIEW_LEAD.jobTitle})
- Target Company: ${DEFAULT_PREVIEW_LEAD.companyName} (${DEFAULT_PREVIEW_LEAD.industry})
- Verified Email: ${DEFAULT_PREVIEW_LEAD.email}`;

    const rawTranscriptSection = rawTranscript
      ? `ORIGINAL RAW TRANSCRIPT:
${rawTranscript.fullText}`
      : `ORIGINAL RAW TRANSCRIPT:
[Sample raw transcript will be provided at execution time]`;

    const finalPrompt = `${systemInstructions}

==================================================
${clientPromptSection}

${campaignPromptSection ? `==================================================\n${campaignPromptSection}\n` : ''}==================================================
${crmContextSection}

==================================================
${rawTranscriptSection}

==================================================
TASK: Output ONLY the final edited transcript following the CLIENT EDITING DIRECTIVES and CAMPAIGN DIRECTIVES above.`;

    return {
      systemInstructions,
      clientPromptSection,
      campaignPromptSection,
      crmContextSection,
      rawTranscriptSection,
      finalPrompt,
      versionTag,
    };
  }
}
