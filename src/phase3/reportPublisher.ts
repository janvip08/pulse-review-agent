/**
 * Phase 3 — Report Publisher
 *
 * Orchestrates publishing the Phase 2 report to:
 *   1. A Google Document (via append_to_doc MCP tool)
 *   2. A Gmail draft (via create_email_draft MCP tool)
 */

import { McpClient, McpToolResult } from './mcpClient';
import { FinalReportData } from '../phase2/types';

export interface PublishOptions {
  /** Target Google Doc ID (from the URL: /d/<DOC_ID>/edit) */
  docId: string;
  /** Recipient email address for the Gmail draft */
  recipientEmail: string;
  /** The compiled Markdown report text from Phase 2 */
  reportText: string;
  /** Structured report data for building the email subject */
  reportData: FinalReportData;
}

export interface PublishResult {
  docResult: McpToolResult;
  emailResult: McpToolResult;
  success: boolean;
  errors: string[];
}

/**
 * Converts a Markdown report into plain text suitable for an email body.
 * Strips Markdown syntax while preserving structure.
 */
function markdownToEmailBody(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+/gm, '')           // remove heading markers
    .replace(/\*\*([^*]+)\*\*/g, '$1')      // bold → plain
    .replace(/\*([^*]+)\*/g, '$1')          // italic → plain
    .replace(/^-\s+/gm, '• ')              // list items → bullet
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // links → text only
    .trim();
}

/**
 * Publishes the Phase 2 report to Google Docs and Gmail via the MCP server.
 */
export async function publishReport(
  client: McpClient,
  options: PublishOptions
): Promise<PublishResult> {
  const errors: string[] = [];

  const emailSubject = `Weekly Pulse Report — ${options.reportData.productName} — Week ${options.reportData.weekNumber}, ${options.reportData.year}`;
  const emailBody = markdownToEmailBody(options.reportText);

  // ── 1. Append to Google Doc ───────────────────────────────────────────────
  let docResult: McpToolResult;
  try {
    console.log('\n[Phase 3] Publishing report to Google Docs...');
    docResult = await client.appendToDoc(options.docId, options.reportText);

    if (docResult.status === 'rejected') {
      errors.push(`Google Docs: action was rejected by the server.`);
    }
  } catch (err) {
    const msg = (err as Error).message;
    errors.push(`Google Docs error: ${msg}`);
    docResult = { status: 'error', message: msg };
  }

  // ── 2. Create Gmail Draft ─────────────────────────────────────────────────
  let emailResult: McpToolResult;
  try {
    console.log('\n[Phase 3] Creating Gmail draft...');
    emailResult = await client.createEmailDraft(
      options.recipientEmail,
      emailSubject,
      emailBody
    );

    if (emailResult.status === 'rejected') {
      errors.push(`Gmail: draft creation was rejected by the server.`);
    }
  } catch (err) {
    const msg = (err as Error).message;
    errors.push(`Gmail error: ${msg}`);
    emailResult = { status: 'error', message: msg };
  }

  return {
    docResult,
    emailResult,
    success: errors.length === 0,
    errors,
  };
}
