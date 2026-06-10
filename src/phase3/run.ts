/**
 * Phase 3 — CLI Entry Point
 *
 * Reads the Phase 2 report draft and publishes it via the MCP server.
 *
 * Usage:
 *   ts-node src/phase3/run.ts \
 *     --doc-id    <GOOGLE_DOC_ID>          \
 *     --email     <RECIPIENT_EMAIL>        \
 *     [--input    path/to/report_draft.md] \
 *     [--report-data path/to/report_data.json]
 *
 * Environment Variables (optional overrides):
 *   MCP_SERVER_URL  — defaults to https://saksham-mcp-server-870h.onrender.com
 *   GOOGLE_DOC_ID   — Google Doc ID (if not passed via --doc-id)
 *   RECIPIENT_EMAIL — Recipient email (if not passed via --email)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { McpClient } from './mcpClient';
import { publishReport } from './reportPublisher';
import { FinalReportData } from '../phase2/types';

dotenv.config();

// ── Argument Parser ──────────────────────────────────────────────────────────

function getArg(args: string[], flag: string, fallback?: string): string {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required argument: ${flag}`);
}

/**
 * Extracts a clean Google Doc ID from a copy-pasted URL or a URL containing edit suffixes.
 */
function cleanDocId(id: string): string {
  // Try to match standard Google Doc URL format: /document/d/DOC_ID/edit
  const urlMatch = id.match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch) return urlMatch[1];

  // Try to match simple edit suffix: DOC_ID/edit...
  const slashMatch = id.match(/^([a-zA-Z0-9-_]+)/);
  if (slashMatch) return slashMatch[1];

  return id.trim();
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);

  const serverUrl =
    process.env.MCP_SERVER_URL ||
    'https://saksham-mcp-server-870h.onrender.com';

  const rawDocId =
    args.includes('--doc-id')
      ? getArg(args, '--doc-id')
      : process.env.GOOGLE_DOC_ID || '';
  const docId = cleanDocId(rawDocId);

  const recipientEmail =
    args.includes('--email')
      ? getArg(args, '--email')
      : process.env.RECIPIENT_EMAIL || '';

  const inputPath = args.includes('--input')
    ? getArg(args, '--input')
    : path.join(__dirname, '../../data/report_draft.md');

  const reportDataPath = args.includes('--report-data')
    ? getArg(args, '--report-data')
    : path.join(__dirname, '../../data/report_data.json');

  // ── Validate ───────────────────────────────────────────────────────────────
  if (!docId) {
    console.error('Error: Google Doc ID is required. Pass --doc-id or set GOOGLE_DOC_ID env var.');
    process.exit(1);
  }
  if (!recipientEmail) {
    console.error('Error: Recipient email is required. Pass --email or set RECIPIENT_EMAIL env var.');
    process.exit(1);
  }
  if (!fs.existsSync(inputPath)) {
    console.error(`Error: Report draft not found at ${inputPath}. Run Phase 2 first.`);
    process.exit(1);
  }

  // ── Load Inputs ────────────────────────────────────────────────────────────
  const reportText = fs.readFileSync(inputPath, 'utf8');

  // Try to load structured report data; fall back to minimal defaults
  let reportData: FinalReportData;
  if (fs.existsSync(reportDataPath)) {
    reportData = JSON.parse(fs.readFileSync(reportDataPath, 'utf8')) as FinalReportData;
  } else {
    console.warn(`[Phase 3] report_data.json not found at ${reportDataPath}. Using defaults for email subject.`);
    const now = new Date();
    reportData = {
      productName: 'Groww',
      weekNumber: Math.ceil((now.getTime() - new Date(now.getFullYear(), 0, 1).getTime()) / 604800000),
      year: now.getFullYear(),
      totalReviewsAnalyzed: 0,
      dateRange: { start: '', end: '' },
      averageRating: 0,
      negativePercentage: 0,
      themes: [],
    };
  }

  // ── Banner ─────────────────────────────────────────────────────────────────
  console.log('==================================================');
  console.log('   Weekly Pulse Agent — Phase 3: MCP Publisher   ');
  console.log('==================================================');
  console.log(`MCP Server    : ${serverUrl}`);
  console.log(`Input Report  : ${inputPath}`);
  console.log(`Google Doc ID : ${docId}`);
  console.log(`Recipient     : ${recipientEmail}`);
  console.log('==================================================\n');

  // ── Instantiate Client ────────────────────────────────────────────────────
  const client = new McpClient({ serverUrl });

  // ── Health Check (with warning for cold starts) ───────────────────────────
  console.log('[Phase 3] Checking MCP server health...');
  console.log('[Phase 3] Note: Render free-tier may take ~50s to wake up on first request.');
  const isAlive = await client.ping();
  if (!isAlive) {
    console.error('[Phase 3] MCP server health check failed. Aborting.');
    process.exit(1);
  }
  console.log('[Phase 3] MCP server is healthy ✅\n');

  // ── List Available Tools ──────────────────────────────────────────────────
  const tools = await client.listTools();
  console.log(`[Phase 3] Available tools: ${tools.map(t => t.name).join(', ')}`);

  // ── Publish ────────────────────────────────────────────────────────────────
  const result = await publishReport(client, {
    docId,
    recipientEmail,
    reportText,
    reportData,
  });

  // ── Summary ────────────────────────────────────────────────────────────────
  console.log('\n==================================================');
  console.log('               Publishing Complete                ');
  console.log('==================================================');

  if (result.success) {
    console.log('✅ Report successfully published!');
    console.log(`   • Google Doc: appended to doc ID ${docId}`);
    console.log(`   • Gmail: draft created for ${recipientEmail}`);
  } else {
    console.warn('⚠️  Publishing completed with errors:');
    result.errors.forEach(e => console.warn(`   - ${e}`));
  }

  console.log('\nGoogle Docs result:', result.docResult);
  console.log('Gmail result      :', result.emailResult);
  console.log('==================================================\n');

  if (!result.success) process.exit(1);
}

main().catch(err => {
  console.error('[Phase 3] Fatal error:', err.message || err);
  process.exit(1);
});
