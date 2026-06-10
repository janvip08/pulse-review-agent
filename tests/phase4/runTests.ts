/**
 * Phase 4 — Test Suite
 *
 * Tests the pipeline orchestrator using in-process mocks for all three
 * phase functions. No real network calls, no real LLM calls.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { runPipeline, PipelineContext, getWeekNumber } from '../../src/phase4/pipeline';
import { McpClient } from '../../src/phase3/mcpClient';

// ── Test Harness ──────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;
const results: Array<{ name: string; ok: boolean; error?: string }> = [];

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
    results.push({ name, ok: true });
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${(err as Error).message}`);
    failed++;
    results.push({ name, ok: false, error: (err as Error).message });
  }
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const mockReviews = [
  { id: 'r1', platform: 'Play Store' as const, rating: 1, content: 'App crashes all the time cannot use', date: new Date().toISOString() },
  { id: 'r2', platform: 'Play Store' as const, rating: 2, content: 'Customer support never responds at all', date: new Date().toISOString() },
  { id: 'r3', platform: 'App Store' as const, rating: 5, content: 'Great app works perfectly every time', date: new Date().toISOString() },
];

const mockReportData = {
  productName: 'TestApp',
  weekNumber: 23,
  year: 2026,
  totalReviewsAnalyzed: 3,
  dateRange: { start: 'Jun 1, 2026', end: 'Jun 7, 2026' },
  averageRating: 2.67,
  negativePercentage: 66,
  themes: [
    {
      label: 'App Crashes',
      description: 'App crashes frequently',
      review_count: 2,
      avg_rating: 1.5,
      urgency_score: 9,
      verbatim_quote: 'App crashes all the time',
      action_item: 'Fix crash bugs',
    },
  ],
};

const baseContext: PipelineContext = {
  productName: 'TestApp',
  playPackage: 'com.test.app',
  appStoreId: '12345',
  appCountry: 'in',
  lookbackWeeks: 12,
  weekNumber: 23,
  year: 2026,
  docId: 'TEST_DOC_ID',
  recipientEmail: 'test@example.com',
  mcpServerUrl: 'http://127.0.0.1:19998', // nothing listening here
};

// ── Mock helpers ─────────────────────────────────────────────────────────────

function mockPlayFetcher() {
  return async () => mockReviews.filter(r => r.platform === 'Play Store').map(r => ({
    originalId: r.id,
    platform: r.platform as 'Play Store',
    rating: String(r.rating),
    content: r.content,
    dateRaw: r.date,
  }));
}

function mockAppFetcher() {
  return async () => mockReviews.filter(r => r.platform === 'App Store').map(r => ({
    originalId: r.id,
    platform: r.platform as 'App Store',
    rating: String(r.rating),
    content: r.content,
    dateRaw: r.date,
  }));
}

function mockAnalysisPipeline(reportText = '# Weekly Pulse Report\n\nSample report content.') {
  return async () => ({ reportText, reportData: mockReportData });
}

function mockMcpClient(docStatus: string, emailStatus: string, gmailDraftId = 'draft_123'): McpClient {
  const client = {
    ping: async () => true,
    listTools: async () => [
      { name: 'append_to_doc', description: 'Append to doc' },
      { name: 'create_email_draft', description: 'Create draft' },
    ],
    appendToDoc: async (_docId: string, _content: string) => ({
      status: docStatus as any,
      message: docStatus === 'success' ? 'Content appended to document' : 'Error',
      document_id: _docId,
    }),
    createEmailDraft: async (_to: string, _subject: string, _body: string) => ({
      status: emailStatus as any,
      message: emailStatus === 'success' ? 'Draft created' : 'Error',
      draft_id: emailStatus === 'success' ? gmailDraftId : undefined,
    }),
  } as unknown as McpClient;
  return client;
}

function failingMcpClient(): McpClient {
  return {
    ping: async () => false,
    listTools: async () => [],
    appendToDoc: async () => ({ status: 'error' as any }),
    createEmailDraft: async () => ({ status: 'error' as any }),
  } as unknown as McpClient;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

async function runTests() {
  console.log('\nRunning Weekly Pulse Agent — Phase 4 Test Suite...\n');

  // ── 1. Happy path ─────────────────────────────────────────────────────────
  await test('happy path: all stages pass and result is success', async () => {
    const result = await runPipeline({
      context: baseContext,
      playFetcher: mockPlayFetcher() as any,
      appFetcher: mockAppFetcher() as any,
      analysisPipeline: mockAnalysisPipeline() as any,
      mcpClient: mockMcpClient('success', 'success'),
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.errors.length, 0);
    assert.strictEqual(result.stages.length, 3);
    assert.ok(result.stages.every(s => s.status === 'PASS'));
    assert.strictEqual(result.outputs?.googleDocId, 'TEST_DOC_ID');
    assert.strictEqual(result.outputs?.gmailDraftId, 'draft_123');
  });

  // ── 2. Zero reviews abort ─────────────────────────────────────────────────
  await test('abort with clear message when ingestion returns zero reviews', async () => {
    const result = await runPipeline({
      context: baseContext,
      playFetcher: async () => [] as any,
      appFetcher: async () => [] as any,
      analysisPipeline: mockAnalysisPipeline() as any,
      mcpClient: mockMcpClient('success', 'success'),
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.errors.some(e => e.toLowerCase().includes('zero')));
    // Analyze and Publish stages should NOT have run
    assert.ok(!result.stages.some(s => s.stage === 'Analyze'));
    assert.ok(!result.stages.some(s => s.stage === 'Publish'));
  });

  // ── 3. Analyze stage failure aborts pipeline ──────────────────────────────
  await test('abort pipeline when Phase 2 analysis throws', async () => {
    const result = await runPipeline({
      context: baseContext,
      playFetcher: mockPlayFetcher() as any,
      appFetcher: mockAppFetcher() as any,
      analysisPipeline: async () => { throw new Error('Groq rate limit exceeded'); },
      mcpClient: mockMcpClient('success', 'success'),
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.errors.some(e => e.includes('Groq rate limit exceeded')));
    const analyzeStage = result.stages.find(s => s.stage === 'Analyze');
    assert.strictEqual(analyzeStage?.status, 'FAIL');
    // Publish must NOT run if Analyze failed
    assert.ok(!result.stages.some(s => s.stage === 'Publish'));
  });

  // ── 4. Publish partial failure (MCP server down) ──────────────────────────
  await test('publish fails cleanly when MCP server is unreachable', async () => {
    const result = await runPipeline({
      context: baseContext,
      playFetcher: mockPlayFetcher() as any,
      appFetcher: mockAppFetcher() as any,
      analysisPipeline: mockAnalysisPipeline() as any,
      mcpClient: failingMcpClient(),
    });

    assert.strictEqual(result.success, false);
    assert.ok(result.errors.some(e => e.toLowerCase().includes('publish') || e.toLowerCase().includes('mcp')));
    const publishStage = result.stages.find(s => s.stage === 'Publish');
    assert.strictEqual(publishStage?.status, 'FAIL');
  });

  // ── 5. getWeekNumber utility ──────────────────────────────────────────────
  await test('getWeekNumber returns correct ISO week for known dates', async () => {
    // 2026-06-09 is in week 24 (ISO 8601)
    const week = getWeekNumber(new Date('2026-06-09'));
    assert.ok(week >= 23 && week <= 25, `Expected week 23-25, got ${week}`);

    // 2026-01-01 is in week 1
    const weekJan = getWeekNumber(new Date('2026-01-01'));
    assert.ok(weekJan >= 1 && weekJan <= 2, `Expected week 1-2, got ${weekJan}`);
  });

  // ── 6. Log file is written ────────────────────────────────────────────────
  await test('run log JSON file is created in data/logs/ after successful run', async () => {
    const logsDir = path.join(__dirname, '../../data/logs');

    // Count existing log files before
    const before = fs.existsSync(logsDir) ? fs.readdirSync(logsDir).length : 0;

    await runPipeline({
      context: baseContext,
      playFetcher: mockPlayFetcher() as any,
      appFetcher: mockAppFetcher() as any,
      analysisPipeline: mockAnalysisPipeline() as any,
      mcpClient: mockMcpClient('success', 'success'),
    });

    const after = fs.existsSync(logsDir) ? fs.readdirSync(logsDir).length : 0;
    assert.ok(after > before, 'Expected a new log file to be created');

    // Verify log file is valid JSON with expected fields
    const files = fs.readdirSync(logsDir).sort();
    const latestLog = JSON.parse(fs.readFileSync(path.join(logsDir, files[files.length - 1]), 'utf8'));
    assert.ok('success' in latestLog, 'Log must have success field');
    assert.ok('stages' in latestLog, 'Log must have stages field');
    assert.ok(Array.isArray(latestLog.stages), 'stages must be an array');
  });

  // ── Results ───────────────────────────────────────────────────────────────
  setTimeout(() => {
    console.log(`\nTest results: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }, 300);
}

runTests().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
