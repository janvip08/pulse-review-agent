/**
 * Phase 3 — Test Suite
 *
 * Tests the MCP client and report publisher using a mock HTTP server
 * so no real network calls are made during CI.
 */

import * as assert from 'assert';
import * as http from 'http';
import { McpClient } from '../../src/phase3/mcpClient';
import { publishReport } from '../../src/phase3/reportPublisher';
import { FinalReportData } from '../../src/phase2/types';

let passedTests = 0;
let failedTests = 0;

function test(name: string, fn: () => void | Promise<void>) {
  const res = fn();
  if (res instanceof Promise) {
    res
      .then(() => {
        console.log(`  ✓ ${name}`);
        passedTests++;
      })
      .catch((err) => {
        console.error(`  ✗ ${name}`);
        console.error(`    Error: ${(err as Error).message}`);
        failedTests++;
      });
  } else {
    try {
      console.log(`  ✓ ${name}`);
      passedTests++;
    } catch (err) {
      console.error(`  ✗ ${name}`);
      console.error(`    Error: ${(err as Error).message}`);
      failedTests++;
    }
  }
}

// ── Mock Server Setup ─────────────────────────────────────────────────────────

interface MockRequest {
  path: string;
  body: Record<string, unknown>;
}

function startMockServer(
  responses: Record<string, unknown>
): Promise<{ server: http.Server; port: number; requests: MockRequest[] }> {
  const requests: MockRequest[] = [];

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const parsed = body ? JSON.parse(body) : {};
        requests.push({ path: req.url || '/', body: parsed });

        const responseKey = req.url?.replace(/\//g, '') || 'root';
        const responseBody = responses[responseKey] ?? responses['default'] ?? { status: 'ok' };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responseBody));
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, port: addr.port, requests });
    });
  });
}

// ── Report Data Fixture ───────────────────────────────────────────────────────

const mockReportData: FinalReportData = {
  productName: 'TestApp',
  weekNumber: 23,
  year: 2026,
  totalReviewsAnalyzed: 100,
  dateRange: { start: 'Jun 1, 2026', end: 'Jun 7, 2026' },
  averageRating: 2.8,
  negativePercentage: 52,
  themes: [
    {
      label: 'Technical Glitches',
      description: 'App crashes on launch',
      review_count: 30,
      avg_rating: 1.5,
      urgency_score: 135,
      verbatim_quote: 'app crashes every time',
      quotePlatform: 'Play Store',
      quoteRating: 1,
      action_item: 'Fix crash on launch',
    },
  ],
};

const mockReportText = `# Weekly Pulse — TestApp — Week 23, 2026\n\n100 reviews analyzed\n\n## Top Themes\n1. **Technical Glitches** (Urgency: 135.0)`;

// ── Tests ─────────────────────────────────────────────────────────────────────

async function runTests() {
  console.log('Running Weekly Pulse Agent - Phase 3 Test Suite...\n');

  // ── McpClient Tests ───────────────────────────────────────────────────────

  console.log('--- McpClient ---');

  await test('should call /tools and return tool list', async () => {
    const { server, port, requests } = await startMockServer({
      tools: [{ name: 'append_to_doc', description: 'Append to doc' }],
    });

    const client = new McpClient({ serverUrl: `http://127.0.0.1:${port}`, timeoutMs: 5000 });
    const tools = await client.listTools();

    server.close();
    assert.strictEqual(tools.length, 1);
    assert.strictEqual(tools[0].name, 'append_to_doc');
    assert.strictEqual(requests[0].path, '/tools');
  });

  await test('should POST correct payload to /append_to_doc', async () => {
    const { server, port, requests } = await startMockServer({
      append_to_doc: { status: 'ok', message: 'Appended successfully' },
    });

    const client = new McpClient({ serverUrl: `http://127.0.0.1:${port}`, timeoutMs: 5000 });
    const result = await client.appendToDoc('DOC123', 'Hello, world!');

    server.close();
    assert.strictEqual(result.status, 'ok');
    assert.strictEqual(requests[0].path, '/append_to_doc');
    assert.strictEqual((requests[0].body as any).doc_id, 'DOC123');
    assert.strictEqual((requests[0].body as any).content, 'Hello, world!');
  });

  await test('should POST correct payload to /create_email_draft', async () => {
    const { server, port, requests } = await startMockServer({
      create_email_draft: { status: 'ok', message: 'Draft created' },
    });

    const client = new McpClient({ serverUrl: `http://127.0.0.1:${port}`, timeoutMs: 5000 });
    const result = await client.createEmailDraft('test@example.com', 'Subject', 'Body text');

    server.close();
    assert.strictEqual(result.status, 'ok');
    assert.strictEqual(requests[0].path, '/create_email_draft');
    assert.strictEqual((requests[0].body as any).to, 'test@example.com');
    assert.strictEqual((requests[0].body as any).subject, 'Subject');
    assert.strictEqual((requests[0].body as any).body, 'Body text');
  });

  await test('should return false on ping when server is down', async () => {
    const client = new McpClient({
      serverUrl: 'http://127.0.0.1:19999', // nothing listening here
      timeoutMs: 1000,
    });
    const alive = await client.ping();
    assert.strictEqual(alive, false);
  });

  // ── Report Publisher Tests ────────────────────────────────────────────────

  console.log('\n--- Report Publisher ---');

  await test('should publish report to both doc and email successfully', async () => {
    const { server, port } = await startMockServer({
      append_to_doc: { status: 'ok', message: 'Appended' },
      create_email_draft: { status: 'ok', message: 'Draft created' },
    });

    const client = new McpClient({ serverUrl: `http://127.0.0.1:${port}`, timeoutMs: 5000 });
    const result = await publishReport(client, {
      docId: 'MY_DOC_ID',
      recipientEmail: 'pm@company.com',
      reportText: mockReportText,
      reportData: mockReportData,
    });

    server.close();
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.errors.length, 0);
    assert.strictEqual(result.docResult.status, 'ok');
    assert.strictEqual(result.emailResult.status, 'ok');
  });

  await test('should report errors when server returns rejected status', async () => {
    const { server, port } = await startMockServer({
      append_to_doc: { status: 'rejected', message: 'User rejected' },
      create_email_draft: { status: 'rejected', message: 'User rejected' },
    });

    const client = new McpClient({ serverUrl: `http://127.0.0.1:${port}`, timeoutMs: 5000 });
    const result = await publishReport(client, {
      docId: 'MY_DOC_ID',
      recipientEmail: 'pm@company.com',
      reportText: mockReportText,
      reportData: mockReportData,
    });

    server.close();
    assert.strictEqual(result.success, false);
    assert.ok(result.errors.some(e => e.includes('rejected')));
  });

  await test('should build email subject with product name and week number', async () => {
    const { server, port, requests } = await startMockServer({
      append_to_doc: { status: 'ok' },
      create_email_draft: { status: 'ok' },
    });

    const client = new McpClient({ serverUrl: `http://127.0.0.1:${port}`, timeoutMs: 5000 });
    await publishReport(client, {
      docId: 'DOC',
      recipientEmail: 'x@y.com',
      reportText: mockReportText,
      reportData: mockReportData,
    });

    server.close();
    const emailRequest = requests.find(r => r.path === '/create_email_draft');
    assert.ok(emailRequest);
    assert.ok((emailRequest!.body as any).subject.includes('TestApp'));
    assert.ok((emailRequest!.body as any).subject.includes('Week 23'));
    assert.ok((emailRequest!.body as any).subject.includes('2026'));
  });

  // Final results
  setTimeout(() => {
    console.log(`\nTest results: ${passedTests} passed, ${failedTests} failed.`);
    process.exit(failedTests > 0 ? 1 : 0);
  }, 500);
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
