import { NextResponse } from 'next/server';
import { dbStore } from '../../../../lib/db/store';
import { pushQaResultToCrm } from '../../../../lib/crm/crmWriteback';
import { jobWorker } from '../../../../lib/jobs/jobWorker';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const job = (await dbStore.ensureJobLoaded(id)) || dbStore.getOrSynthesizeStoredJob(id);

    if (!job) {
      return NextResponse.json({ success: false, error: 'Job not found' }, { status: 404 });
    }

    const auditLogs = job.id.startsWith('stored_') ? [] : dbStore.getAuditLogs(job.id);

    return NextResponse.json({
      success: true,
      job,
      auditLogs,
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await req.json().catch(() => ({} as Record<string, any>));
    const action = body?.action || 'process';

    if (action === 'retry') {
      const retriedJob = await jobWorker.retryJob(id);
      return NextResponse.json({ success: true, job: retriedJob });
    }

    if (action === 'skip') {
      const result = body?.restore ? await jobWorker.restoreSkippedJob(id) : await jobWorker.skipJob(id);
      return NextResponse.json({ success: true, job: result });
    }

    const result = body?.restart ? await jobWorker.restartJob(id) : await jobWorker.processSingleJob(id);
    return NextResponse.json({ success: true, job: result });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await req.json();
    const job = (await dbStore.ensureJobLoaded(id)) || dbStore.materializeJobForLead(id);

    if (!job) {
      return NextResponse.json({ success: false, error: 'Job not found' }, { status: 404 });
    }

    const { manualOverrideStatus, manualOverrideNotes, editedTranscript, reviewedBy } = body;

    // 1. Manual transcript correction — sync both editedTranscript and verifiedTranscript
    if (
      editedTranscript !== undefined &&
      (editedTranscript !== job.editedTranscript || editedTranscript !== job.verifiedTranscript)
    ) {
      const editorName = (reviewedBy || 'Admin').trim() || 'Admin';
      const editedAt = new Date().toISOString();
      job.editedTranscript = editedTranscript;
      job.verifiedTranscript = editedTranscript;
      job.verificationResult = {
        status: job.verificationResult?.status || 'VERIFIED_WITH_CORRECTIONS',
        hasCorrections: job.verificationResult?.hasCorrections ?? false,
        hasAssetMismatch: job.verificationResult?.hasAssetMismatch ?? false,
        corrections: job.verificationResult?.corrections || [],
        detectedLeadDetails: job.verificationResult?.detectedLeadDetails,
        verifiedAt: job.verificationResult?.verifiedAt || editedAt,
        manuallyEdited: true,
        manuallyEditedBy: editorName,
        manuallyEditedAt: editedAt,
        summary: `Manually edited by ${editorName} on ${new Date(editedAt).toLocaleString()}.`,
      };
      dbStore.addAuditLog(
        job.id,
        'MANUALLY_EDITED',
        `Transcript manually edited by ${editorName} and synced to Verified Transcript.`
      );
    }

    // 2. Manual QA override decision
    if (manualOverrideStatus) {
      job.manualOverrideStatus = manualOverrideStatus;
      job.manualOverrideNotes = manualOverrideNotes || '';
      job.reviewedBy = reviewedBy || 'Admin';
      job.reviewedAt = new Date().toISOString();

      dbStore.addAuditLog(
        job.id,
        'QA_MANUAL_OVERRIDE',
        `QA Qualification status manually set to '${manualOverrideStatus}' by ${job.reviewedBy}. Notes: ${job.manualOverrideNotes || 'None'}`
      );
    }

    dbStore.saveJob(job);
    if (manualOverrideStatus) {
      await pushQaResultToCrm(job, job.lead);
    }
    const updatedJob = dbStore.getJobById(job.id);
    const auditLogs = dbStore.getAuditLogs(job.id);

    return NextResponse.json({
      success: true,
      job: updatedJob ? { ...updatedJob, auditLogs } : updatedJob,
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
