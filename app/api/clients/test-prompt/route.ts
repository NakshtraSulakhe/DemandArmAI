import { NextRequest, NextResponse } from 'next/server';
import { dbStore } from '../../../../lib/db/store';
import { geminiService } from '../../../../lib/ai/geminiService';
import { transcriptVerifier } from '../../../../lib/ai/transcriptVerifier';
import {
  PromptBuilder,
  DEFAULT_SAMPLE_RAW_TRANSCRIPT,
  DEFAULT_PREVIEW_LEAD,
} from '../../../../lib/ai/promptBuilder';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      clientCode,
      campaignCode,
      promptText,
      sampleTranscript,
      lead,
      includeVerification = true,
    } = body;

    if (!clientCode) {
      return NextResponse.json({ success: false, error: 'clientCode is required' }, { status: 400 });
    }

    const client = dbStore.getClientByCode(clientCode);
    if (!client) {
      return NextResponse.json({ success: false, error: `Client not found for code ${clientCode}` }, { status: 404 });
    }

    const effectiveClientPrompt = (promptText ?? client.globalPrompt ?? '').trim();
    if (!effectiveClientPrompt) {
      return NextResponse.json(
        {
          success: false,
          error: `Client ${client.code} has no Transcript Editing AI Prompt configured. Enter a prompt before testing.`,
        },
        { status: 400 }
      );
    }

    const campaign = campaignCode ? dbStore.getCampaignByCode(campaignCode) : undefined;
    const previewLead = lead || {
      ...DEFAULT_PREVIEW_LEAD,
      clientCode: client.code,
      campaignCode: campaign?.code || DEFAULT_PREVIEW_LEAD.campaignCode,
    };

    const sampleText =
      sampleTranscript && sampleTranscript.trim().length > 0
        ? sampleTranscript
        : DEFAULT_SAMPLE_RAW_TRANSCRIPT;

    const promptResult = PromptBuilder.buildPrompt({
      client,
      campaign,
      lead: previewLead,
      customClientPrompt: effectiveClientPrompt,
      rawTranscript: {
        fullText: sampleText,
        utterances: [],
        confidence: 0.98,
        languageCode: 'en-US',
        durationSeconds: 120,
      },
    });

    const editedOutput = await geminiService.testPromptPreview(
      effectiveClientPrompt,
      sampleText,
      client,
      campaign,
      previewLead
    );

    let previewOutput = editedOutput;
    let verificationResult = null;

    if (includeVerification) {
      const verified = await transcriptVerifier.verifyAndCorrectTranscript(
        client,
        campaign,
        previewLead,
        editedOutput
      );
      previewOutput = verified.verifiedTranscript;
      verificationResult = verified.result;
    }

    return NextResponse.json({
      success: true,
      effectivePrompt: promptResult.finalPrompt,
      editedOutput,
      previewOutput,
      verificationResult,
      versionTag: promptResult.versionTag,
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
