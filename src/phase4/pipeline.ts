/**
 * Phase 4 — End-to-End Pipeline Orchestrator
 *
 * Chains Phase 1 (ingest) → Phase 2 (analyze) → Phase 3 (publish) into a
 * single automated run. Maintains a PipelineContext for cross-stage state,
 * logs each stage result, and writes a structured JSON run log to data/logs/.
 */

import * as fs from 'fs';
import * as path from 'path';

// Phase 1 imports
import { fetchPlayStoreReviews, fetchAppStoreReviews } from '../phase1/liveFetcher';
import { normalizeReview, filterReviewsByDate, filterReviewsByQuality } from '../phase1/normalizer';
import { sanitizeReviews } from '../phase1/piiSanitizer';
import { NormalizedReview } from '../phase1/types';
import { defaultConfig } from '../phase1/config';

// Phase 2 imports
import { runAnalysisPipeline } from '../phase2/index';
import { FinalReportData } from '../phase2/types';

// Phase 3 imports
import { McpClient } from '../phase3/mcpClient';
import { publishReport, PublishResult } from '../phase3/reportPublisher';

// ── Types ──────────────────────────────────────────────────────────────────────

export type StageStatus = 'PASS' | 'FAIL' | 'SKIPPED';

export interface StageLog {
  stage: string;
  status: StageStatus;
  durationMs: number;
  detail?: string;
}

export interface PipelineContext {
  productName: string;
  playPackage: string;
  appStoreId: string;
  appCountry: string;
  lookbackWeeks: number;
  weekNumber: number;
  year: number;
  docId: string;
  recipientEmail: string;
  mcpServerUrl: string;
}

export interface PipelineResult {
  success: boolean;
  startedAt: string;
  completedAt: string;
  totalDurationMs: number;
  stages: StageLog[];
  reviewStats?: {
    fetched: number;
    afterDateFilter: number;
    afterQualityFilter: number;
    afterPii: number;
  };
  llmStats?: {
    retries: number;
  };
  outputs?: {
    googleDocId: string;
    gmailDraftId?: string;
  };
  errors: string[];
}

export interface PipelineOptions {
  context: PipelineContext;
  /** Override fetcher for testing */
  playFetcher?: typeof fetchPlayStoreReviews;
  appFetcher?: typeof fetchAppStoreReviews;
  /** Override analysis pipeline for testing */
  analysisPipeline?: typeof runAnalysisPipeline;
  /** Override MCP client for testing */
  mcpClient?: McpClient;
}

// ── Helper Utilities ───────────────────────────────────────────────────────────

/** Extracts a clean Google Doc ID from copy-pasted URLs or raw IDs */
function cleanDocId(id: string): string {
  const urlMatch = id.match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch) return urlMatch[1];
  const slashMatch = id.match(/^([a-zA-Z0-9-_]+)/);
  if (slashMatch) return slashMatch[1];
  return id.trim();
}

/** Computes ISO week number for a given date */
export function getWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

// ── Stage Runner ───────────────────────────────────────────────────────────────

function makeStageLog(stage: string, status: StageStatus, startMs: number, detail?: string): StageLog {
  return { stage, status, durationMs: Date.now() - startMs, detail };
}

// ── Pipeline Runner ────────────────────────────────────────────────────────────

/**
 * Runs the full Weekly Pulse Agent pipeline end-to-end.
 * Returns a structured PipelineResult regardless of success or failure.
 */
export async function runPipeline(options: PipelineOptions): Promise<PipelineResult> {
  const { context } = options;
  const docId = cleanDocId(context.docId);
  const startedAt = new Date().toISOString();
  const pipelineStart = Date.now();
  const stages: StageLog[] = [];
  const errors: string[] = [];

  const result: PipelineResult = {
    success: false,
    startedAt,
    completedAt: '',
    totalDurationMs: 0,
    stages,
    errors,
  };

  // ── STAGE 1: Ingest ────────────────────────────────────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(' Stage 1 / 3 — Ingest & Sanitize Reviews');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  let sanitizedReviews: NormalizedReview[] = [];
  let reviewStats: PipelineResult['reviewStats'];

  {
    const stageStart = Date.now();
    try {
      const playFetcher = options.playFetcher ?? fetchPlayStoreReviews;
      const appFetcher = options.appFetcher ?? fetchAppStoreReviews;

      console.log('[1/5] Fetching Play Store reviews...');
      const playRaw = await playFetcher(context.playPackage, { lookbackWeeks: context.lookbackWeeks });

      console.log('[2/5] Fetching App Store reviews...');
      const appRaw = await appFetcher(context.appStoreId, context.appCountry, { lookbackWeeks: context.lookbackWeeks });

      const allRaw = [...playRaw, ...appRaw];
      const fetched = allRaw.length;
      console.log(`[3/5] Normalizing ${fetched} raw reviews...`);

      const normalized: NormalizedReview[] = [];
      const seenIds = new Set<string>();
      for (const raw of allRaw) {
        const norm = normalizeReview(raw);
        if (!norm || seenIds.has(norm.id)) continue;
        seenIds.add(norm.id);
        normalized.push(norm);
      }

      const dateFiltered = filterReviewsByDate(normalized, context.lookbackWeeks);
      console.log(`[4/5] Date filter: ${fetched} → ${dateFiltered.length} reviews`);

      const { passed: qualityFiltered, droppedTooShort, droppedEmoji, droppedNonEnglish } =
        filterReviewsByQuality(dateFiltered, {
          minWordCount: defaultConfig.minWordCount,
          removeEmojis: defaultConfig.removeEmojis,
          englishOnly: defaultConfig.englishOnly,
        });
      console.log(`[5/5] Quality filter: kept ${qualityFiltered.length} (dropped ${droppedTooShort} short, ${droppedEmoji} emoji, ${droppedNonEnglish} non-English)`);

      const { reviews, redactionAuditLog } = sanitizeReviews(qualityFiltered);
      sanitizedReviews = reviews;

      reviewStats = {
        fetched,
        afterDateFilter: dateFiltered.length,
        afterQualityFilter: qualityFiltered.length,
        afterPii: reviews.length,
      };
      result.reviewStats = reviewStats;

      console.log(`\n✅ Ingestion complete: ${reviews.length} clean reviews ready.`);
      console.log(`   PII redactions — emails: ${redactionAuditLog.emails}, phones: ${redactionAuditLog.phones}, handles: ${redactionAuditLog.handles}`);

      stages.push(makeStageLog('Ingest', 'PASS', stageStart, `${reviews.length} clean reviews`));
    } catch (err) {
      const msg = (err as Error).message;
      errors.push(`Ingest error: ${msg}`);
      stages.push(makeStageLog('Ingest', 'FAIL', stageStart, msg));
      console.error(`\n❌ Ingest stage failed: ${msg}`);
      result.completedAt = new Date().toISOString();
      result.totalDurationMs = Date.now() - pipelineStart;
      return result;
    }
  }

  // Abort if no reviews
  if (sanitizedReviews.length === 0) {
    const msg = 'Zero reviews ingested — nothing to report this week.';
    errors.push(msg);
    stages.push(makeStageLog('Ingest', 'FAIL', pipelineStart, msg));
    console.error(`\n❌ ${msg}`);
    result.completedAt = new Date().toISOString();
    result.totalDurationMs = Date.now() - pipelineStart;
    return result;
  }

  // ── STAGE 2: Analyze ───────────────────────────────────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(' Stage 2 / 3 — LLM Theme Analysis');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  let reportText = '';
  let reportData: FinalReportData | undefined;

  {
    const stageStart = Date.now();
    try {
      const analysisPipeline = options.analysisPipeline ?? runAnalysisPipeline;

      const phase2Result = await analysisPipeline(sanitizedReviews, {
        productName: context.productName,
        weekNumber: context.weekNumber,
        year: context.year,
      });

      reportText = phase2Result.reportText;
      reportData = phase2Result.reportData;

      // Save report draft to disk for reference
      const draftPath = path.join(__dirname, '../../data/report_draft.md');
      fs.mkdirSync(path.dirname(draftPath), { recursive: true });
      fs.writeFileSync(draftPath, reportText, 'utf8');
      console.log(`\n✅ Analysis complete. Report draft saved → data/report_draft.md`);

      stages.push(makeStageLog('Analyze', 'PASS', stageStart, `${reportData.themes.length} themes identified`));
    } catch (err) {
      const msg = (err as Error).message;
      errors.push(`Analyze error: ${msg}`);
      stages.push(makeStageLog('Analyze', 'FAIL', stageStart, msg));
      console.error(`\n❌ Analyze stage failed: ${msg}`);
      result.completedAt = new Date().toISOString();
      result.totalDurationMs = Date.now() - pipelineStart;
      return result;
    }
  }

  // ── STAGE 3: Publish ───────────────────────────────────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(' Stage 3 / 3 — Publish to Google Docs & Gmail');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  {
    const stageStart = Date.now();
    try {
      const client = options.mcpClient ?? new McpClient({
        serverUrl: context.mcpServerUrl,
        timeoutMs: 90_000,
      });

      console.log('[1/3] Checking MCP server health (Render may need ~50s to wake up)...');
      const isAlive = await client.ping();
      if (!isAlive) {
        throw new Error(`MCP server at ${context.mcpServerUrl} is not responding.`);
      }
      console.log('[1/3] MCP server is healthy ✅');

      const tools = await client.listTools();
      console.log(`[2/3] Available tools: ${tools.map(t => t.name).join(', ')}`);

      console.log('[3/3] Publishing report...');
      const publishResult: PublishResult = await publishReport(client, {
        docId,
        recipientEmail: context.recipientEmail,
        reportText,
        reportData: reportData!,
      });

      const gmailDraftId = (publishResult.emailResult as any).draft_id as string | undefined;

      result.outputs = {
        googleDocId: docId,
        gmailDraftId,
      };

      if (!publishResult.success) {
        publishResult.errors.forEach(e => errors.push(`Publish: ${e}`));
        stages.push(makeStageLog('Publish', 'FAIL', stageStart, publishResult.errors.join('; ')));
        console.error('\n❌ Publish stage completed with errors:');
        publishResult.errors.forEach(e => console.error(`   - ${e}`));
      } else {
        console.log(`\n✅ Report published to Google Doc: ${docId}`);
        console.log(`✅ Gmail draft created${gmailDraftId ? ` (ID: ${gmailDraftId})` : ''} for ${context.recipientEmail}`);
        stages.push(makeStageLog('Publish', 'PASS', stageStart, `Doc: ${docId}, Draft: ${gmailDraftId ?? 'created'}`));
      }
    } catch (err) {
      const msg = (err as Error).message;
      errors.push(`Publish error: ${msg}`);
      stages.push(makeStageLog('Publish', 'FAIL', stageStart, msg));
      console.error(`\n❌ Publish stage failed: ${msg}`);
    }
  }

  // ── Finalize ───────────────────────────────────────────────────────────────
  result.completedAt = new Date().toISOString();
  result.totalDurationMs = Date.now() - pipelineStart;
  result.success = errors.length === 0;

  // Write structured JSON run log to data/logs/
  try {
    const logsDir = path.join(__dirname, '../../data/logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const logFile = path.join(logsDir, `pulse_${result.startedAt.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(logFile, JSON.stringify(result, null, 2), 'utf8');
    console.log(`\n📋 Run log saved → data/logs/${path.basename(logFile)}`);
  } catch {
    // non-fatal — log writing failure should not fail the pipeline
    console.warn('⚠️  Could not write run log file.');
  }

  return result;
}
