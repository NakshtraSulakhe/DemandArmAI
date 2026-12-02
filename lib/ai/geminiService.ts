import { GoogleGenerativeAI } from '@google/generative-ai';
import { credentialService } from '../config/credentialService';
import { ClientConfig, CampaignConfig, CrmLeadItem, RawTranscriptData } from '../types';
import { PromptBuilder, AssembledPromptResult } from './promptBuilder';

/**
 * Minimal post-processor for Gemini transcript output:
 * - Strips accidental outer markdown code fences (``` ... ```)
 * - Strips accidental leading wrapper labels ("Edited:", "Final Transcript:")
 * Preserves all intentional line breaks, paragraphs, and speaker formatting produced by the client's prompt.
 */
export function sanitizeEditedTranscript(rawOutput: string): string {
  let text = (rawOutput || '').replace(/\r\n/g, '\n').trim();

  // Strip outer markdown code fences if the model wrapped the transcript
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();

  // Strip accidental leading wrapper labels like "Edited:" or "Final Transcript:"
  text = text.replace(/^[ \t]*(?:Edited(?:\s+Transcript)?|Final\s+Transcript)[ \t]*:[ \t]*\n?/i, '').trim();

  return text;
}

const FALLBACK_GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
];

function buildCandidateModels(configuredModel?: string): string[] {
  return Array.from(new Set([configuredModel, ...FALLBACK_GEMINI_MODELS].filter(Boolean) as string[]));
}

export class GeminiService {
  /**
   * Constructs prompt dynamically using PromptBuilder
   */
  public constructPrompt(
    client: ClientConfig,
    campaign?: CampaignConfig,
    lead?: CrmLeadItem,
    rawTranscript?: RawTranscriptData
  ): AssembledPromptResult {
    return PromptBuilder.buildPrompt({
      client,
      campaign,
      lead,
      rawTranscript,
    });
  }

  /**
   * Sends prompt to Gemini API with configured primary model and safe fallbacks.
   * Dynamically resolves stored credentials and generation settings at runtime.
   */
  public async editTranscript(
    client: ClientConfig,
    campaign: CampaignConfig | undefined,
    lead: CrmLeadItem,
    rawTranscript: RawTranscriptData
  ): Promise<{ editedTranscript: string; versionTag: string; promptTokens: number; completionTokens: number }> {
    const { finalPrompt, versionTag } = this.constructPrompt(client, campaign, lead, rawTranscript);
    const { apiKey, model: configuredModel, temperature, maxTokens } = await credentialService.getGeminiCredentials();

    const candidateModels = buildCandidateModels(configuredModel);

    const errors: string[] = [];
    for (const modelName of candidateModels) {
      try {
        const genAI = new GoogleGenerativeAI(apiKey);
        const model = genAI.getGenerativeModel({
          model: modelName,
          generationConfig: {
            temperature: temperature ?? 0.2,
            maxOutputTokens: maxTokens || 4096,
          },
        });

        const result = await model.generateContent(finalPrompt);
        const responseText = sanitizeEditedTranscript(result.response.text());
        const usage = result.response.usageMetadata;

        if (responseText.length > 0) {
          return {
            editedTranscript: responseText,
            versionTag,
            promptTokens: usage?.promptTokenCount || 0,
            completionTokens: usage?.candidatesTokenCount || 0,
          };
        }
      } catch (err: any) {
        const msg = err?.message || String(err);
        errors.push(`${modelName}: ${msg}`);
        console.warn(`Gemini API call warning for model ${modelName}: ${msg}. Trying next candidate model...`);
      }
    }

    const quotaError = errors.find((e) => e.includes('429') || e.toLowerCase().includes('quota'));
    const primaryError = quotaError || errors[0] || 'No content returned from Gemini API.';
    throw new Error(`Gemini API Transcript Editing Failed: ${primaryError}`);
  }

  /**
   * Prompt Test Tool: generates an edited transcript preview for a sample raw transcript.
   */
  public async testPromptPreview(
    promptText: string,
    sampleRawTranscript: string,
    client: ClientConfig,
    campaign?: CampaignConfig,
    lead?: CrmLeadItem
  ): Promise<string> {
    const { finalPrompt } = PromptBuilder.buildPrompt({
      client,
      campaign,
      lead,
      customClientPrompt: promptText,
      rawTranscript: {
        fullText: sampleRawTranscript,
        utterances: [],
        confidence: 1,
        languageCode: 'en-US',
        durationSeconds: 120,
      },
    });

    const { apiKey, model: configuredModel, temperature, maxTokens } = await credentialService.getGeminiCredentials();
    const candidateModels = buildCandidateModels(configuredModel);

    const errors: string[] = [];
    for (const modelName of candidateModels) {
      try {
        const genAI = new GoogleGenerativeAI(apiKey);
        const model = genAI.getGenerativeModel({
          model: modelName,
          generationConfig: {
            temperature: temperature ?? 0.2,
            maxOutputTokens: maxTokens || 4096,
          },
        });

        const result = await model.generateContent(finalPrompt);
        const responseText = sanitizeEditedTranscript(result.response.text());

        if (responseText.length > 0) {
          return responseText;
        }
      } catch (err: any) {
        errors.push(`${modelName}: ${err?.message || String(err)}`);
      }
    }

    const quotaError = errors.find((e) => e.includes('429') || e.toLowerCase().includes('quota'));
    const primaryError = quotaError || errors[0] || 'No response from Gemini API.';
    throw new Error(`Test Prompt Generation Failed: ${primaryError}`);
  }
}

export const geminiService = new GeminiService();
