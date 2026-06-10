/**
 * Phase 4 — CLI Entry Point  (`npm run pulse`)
 *
 * Reads all configuration from .env (with optional CLI arg overrides),
 * runs the end-to-end pipeline, and prints a final summary.
 *
 * Usage:
 *   npm run pulse
 *   npm run pulse -- --product Groww --lookback 12
 *
 * Environment Variables (.env):
 *   GROQ_API_KEY       — required by Phase 2
 *   MCP_SERVER_URL     — MCP server base URL (default: Render URL)
 *   GOOGLE_DOC_ID      — target Google Doc ID or URL
 *   RECIPIENT_EMAIL    — email address for Gmail draft
 *
 *   # Optional overrides
 *   PRODUCT_NAME       — e.g. "Groww"      (default: Groww)
 *   PLAY_PACKAGE       — e.g. "com.nextbillion.groww"
 *   APP_STORE_ID       — e.g. "1404857501"
 *   APP_COUNTRY        — e.g. "in"
 *   LOOKBACK_WEEKS     — e.g. "12"
 */

import * as dotenv from 'dotenv';
import { runPipeline, getWeekNumber, PipelineContext } from './pipeline';

dotenv.config();

// ── Argument Parser ───────────────────────────────────────────────────────────

function getArg(args: string[], flag: string, fallback: string): string {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const now = new Date();

  // Build context from .env + CLI args
  const context: PipelineContext = {
    productName:    getArg(args, '--product',  process.env.PRODUCT_NAME   || 'Groww'),
    playPackage:    getArg(args, '--play',     process.env.PLAY_PACKAGE   || 'com.nextbillion.groww'),
    appStoreId:     getArg(args, '--appId',    process.env.APP_STORE_ID   || '1404857501'),
    appCountry:     getArg(args, '--country',  process.env.APP_COUNTRY    || 'in'),
    lookbackWeeks:  parseInt(getArg(args, '--lookback', process.env.LOOKBACK_WEEKS || '12'), 10),
    weekNumber:     parseInt(getArg(args, '--week', String(getWeekNumber(now))), 10),
    year:           parseInt(getArg(args, '--year', String(now.getFullYear())), 10),
    docId:          getArg(args, '--doc-id',   process.env.GOOGLE_DOC_ID  || ''),
    recipientEmail: getArg(args, '--email',    process.env.RECIPIENT_EMAIL || ''),
    mcpServerUrl:   getArg(args, '--mcp',      process.env.MCP_SERVER_URL || 'https://saksham-mcp-server-870h.onrender.com'),
  };

  // ── Validate Required Config ───────────────────────────────────────────────
  if (!context.docId) {
    console.error('❌ Error: GOOGLE_DOC_ID is required. Set it in .env or pass --doc-id.');
    process.exit(1);
  }
  if (!context.recipientEmail) {
    console.error('❌ Error: RECIPIENT_EMAIL is required. Set it in .env or pass --email.');
    process.exit(1);
  }
  if (!process.env.GROQ_API_KEY) {
    console.error('❌ Error: GROQ_API_KEY is required. Set it in .env.');
    process.exit(1);
  }

  // ── Banner ─────────────────────────────────────────────────────────────────
  console.log('');
  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║      Weekly Pulse Agent — Full Pipeline Run      ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`  Product      : ${context.productName}`);
  console.log(`  Week         : Week ${context.weekNumber}, ${context.year}`);
  console.log(`  Lookback     : ${context.lookbackWeeks} weeks`);
  console.log(`  Play Package : ${context.playPackage}`);
  console.log(`  App Store ID : ${context.appStoreId} [${context.appCountry.toUpperCase()}]`);
  console.log(`  MCP Server   : ${context.mcpServerUrl}`);
  console.log(`  Google Doc   : ${context.docId}`);
  console.log(`  Recipient    : ${context.recipientEmail}`);
  console.log('══════════════════════════════════════════════════');
  console.log('');

  // ── Run Pipeline ──────────────────────────────────────────────────────────
  const result = await runPipeline({ context });

  // ── Final Summary ─────────────────────────────────────────────────────────
  const durationSec = (result.totalDurationMs / 1000).toFixed(1);
  console.log('');
  console.log('╔══════════════════════════════════════════════════╗');
  console.log(`║          Pipeline ${result.success ? 'Complete ✅' : 'Failed ❌'}                     ║`);
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`  Duration     : ${durationSec}s`);
  console.log('');

  // Stage-by-stage table
  console.log('  Stage Results:');
  result.stages.forEach(s => {
    const icon = s.status === 'PASS' ? '✅' : s.status === 'FAIL' ? '❌' : '⏭️';
    console.log(`    ${icon} ${s.stage.padEnd(10)} ${s.status.padEnd(8)} (${(s.durationMs / 1000).toFixed(1)}s) ${s.detail ? `— ${s.detail}` : ''}`);
  });

  if (result.reviewStats) {
    console.log('');
    console.log('  Review Stats:');
    console.log(`    Fetched          : ${result.reviewStats.fetched}`);
    console.log(`    After date filter: ${result.reviewStats.afterDateFilter}`);
    console.log(`    After quality    : ${result.reviewStats.afterQualityFilter}`);
    console.log(`    After PII        : ${result.reviewStats.afterPii}`);
  }

  if (result.outputs) {
    console.log('');
    console.log('  Outputs:');
    console.log(`    📄 Google Doc  : https://docs.google.com/document/d/${result.outputs.googleDocId}/edit`);
    if (result.outputs.gmailDraftId) {
      console.log(`    📧 Gmail Draft : ${result.outputs.gmailDraftId}`);
    }
  }

  if (result.errors.length > 0) {
    console.log('');
    console.log('  Errors:');
    result.errors.forEach(e => console.error(`    ⚠️  ${e}`));
  }

  console.log('══════════════════════════════════════════════════');
  console.log('');

  process.exit(result.success ? 0 : 1);
}

main().catch(err => {
  console.error('Fatal error:', err.message || err);
  process.exit(1);
});
