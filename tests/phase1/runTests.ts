import * as assert from 'assert';
import * as path from 'path';
import { parseAppStoreReviews } from '../../src/phase1/parsers/appStoreParser';
import { parsePlayStoreReviews, parseCSV } from '../../src/phase1/parsers/playStoreParser';
import { normalizeReview, filterReviewsByDate } from '../../src/phase1/normalizer';
import { sanitizeText, sanitizeReviews } from '../../src/phase1/piiSanitizer';
import { runIngestionPipeline } from '../../src/phase1';

let passedTests = 0;
let failedTests = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    Error: ${(err as Error).message}`);
    failedTests++;
  }
}

console.log('Running Weekly Pulse Agent - Phase 1 Test Suite...\n');

// 1. App Store Parser Tests
console.log('--- App Store Parser ---');
test('should parse valid multiple entries from App Store RSS feed', () => {
  const mockFeed: any = {
    feed: {
      entry: [
        {
          id: { label: 'meta1' }
          // No rating, should be ignored
        },
        {
          id: { label: 'rev1' },
          'im:rating': { label: '5' },
          title: { label: 'Awesome' },
          content: { label: 'Best app ever!' },
          updated: { label: '2026-06-01T10:00:00Z' }
        }
      ]
    }
  };
  const result = parseAppStoreReviews(mockFeed);
  assert.strictEqual(result.length, 1);
  assert.strictEqual(result[0].originalId, 'rev1');
  assert.strictEqual(result[0].rating, '5');
  assert.strictEqual(result[0].title, 'Awesome');
  assert.strictEqual(result[0].content, 'Best app ever!');
  assert.strictEqual(result[0].dateRaw, '2026-06-01T10:00:00Z');
});

test('should handle single entry (object instead of array)', () => {
  const mockFeed: any = {
    feed: {
      entry: {
        id: { label: 'rev_single' },
        'im:rating': { label: '3' },
        title: { label: 'Okay' },
        content: { label: 'Average experience' },
        updated: { label: '2026-05-20T12:00:00Z' }
      }
    }
  };
  const result = parseAppStoreReviews(mockFeed);
  assert.strictEqual(result.length, 1);
  assert.strictEqual(result[0].originalId, 'rev_single');
  assert.strictEqual(result[0].rating, '3');
});

// 2. Play Store CSV Parser Tests
console.log('\n--- Play Store CSV Parser ---');
test('should parse CSV format including quotes and commas', () => {
  const csv = 'HeaderA,HeaderB,HeaderC\n"value,A",valueB,"value""C"\n';
  const parsed = parseCSV(csv);
  assert.strictEqual(parsed.length, 2);
  assert.strictEqual(parsed[1][0], 'value,A');
  assert.strictEqual(parsed[1][1], 'valueB');
  assert.strictEqual(parsed[1][2], 'value"C');
});

test('should handle multiline CSV cells correctly', () => {
  const csv = 'Col1,Col2\n"line 1\nline 2",valueB';
  const parsed = parseCSV(csv);
  assert.strictEqual(parsed.length, 2);
  assert.strictEqual(parsed[1][0], 'line 1\nline 2');
  assert.strictEqual(parsed[1][1], 'valueB');
});

test('should parse Play Store reviews CSV with flexible headers', () => {
  const csv = `Review Submit Date,Star Rating,Review Title,Review Text,Review Link,App Version
2026-06-03 14:00:00,4,Cool app,"Really neat product.",https://play.google.com/store?reviewId=gp:112233,1.2.0`;
  const result = parsePlayStoreReviews(csv);
  assert.strictEqual(result.length, 1);
  assert.strictEqual(result[0].originalId, 'gp:112233');
  assert.strictEqual(result[0].rating, '4');
  assert.strictEqual(result[0].content, 'Really neat product.');
});

test('should throw error when required headers are missing in Play Store CSV', () => {
  const csv = 'Review Title,Review Text,Review Link\nCool app,"Really neat.",https://play.google.com';
  assert.throws(() => {
    parsePlayStoreReviews(csv);
  }, /Missing required columns/);
});

// 3. Normalizer Tests
console.log('\n--- Normalizer ---');
test('should normalize raw review and hash ID deterministically', () => {
  const raw = {
    originalId: '12345',
    platform: 'App Store' as const,
    rating: ' 5 ',
    title: '  Good  ',
    content: 'Nice implementation. ',
    dateRaw: '2026-06-04T10:00:00Z'
  };
  const result = normalizeReview(raw);
  assert.ok(result);
  // Hash check: SHA-256 of "App Store:12345"
  const expectedHash = '0755ff623eb220a2ac8c5f218af06e127e4235d6ee46e49d0bb69ac56124dd9e';
  assert.strictEqual(result.id, expectedHash);
  assert.strictEqual(result.rating, 5);
  assert.strictEqual(result.title, 'Good');
  assert.strictEqual(result.content, 'Nice implementation.');
  assert.strictEqual(result.date, '2026-06-04T10:00:00.000Z');
});

test('should clamp ratings between 1 and 5 and reject invalid ratings', () => {
  const r1 = normalizeReview({ originalId: 'a', platform: 'Play Store', rating: '10', content: 'x', dateRaw: '2026-06-04T10:00:00Z' });
  assert.strictEqual(r1?.rating, 5);

  const r2 = normalizeReview({ originalId: 'b', platform: 'Play Store', rating: '0', content: 'x', dateRaw: '2026-06-04T10:00:00Z' });
  assert.strictEqual(r2?.rating, 1);

  const r3 = normalizeReview({ originalId: 'c', platform: 'Play Store', rating: 'not-a-number', content: 'x', dateRaw: '2026-06-04T10:00:00Z' });
  assert.strictEqual(r3, null);
});

test('should filter reviews correctly based on lookback window', () => {
  const referenceDate = new Date('2026-06-04T10:00:00Z');
  const reviewInWindow = {
    id: '1',
    platform: 'Play Store' as const,
    rating: 4,
    content: 'Fresh feedback',
    date: '2026-05-15T00:00:00Z' // ~3 weeks old
  };
  const reviewOutWindow = {
    id: '2',
    platform: 'Play Store' as const,
    rating: 5,
    content: 'Old feedback',
    date: '2026-02-01T00:00:00Z' // ~18 weeks old
  };

  const filtered = filterReviewsByDate([reviewInWindow, reviewOutWindow], 12, referenceDate);
  assert.strictEqual(filtered.length, 1);
  assert.strictEqual(filtered[0].id, '1');
});

// 4. PII Sanitizer Tests
console.log('\n--- PII Sanitizer ---');
test('should redact emails, phone numbers, and social handles correctly', () => {
  const audit = { emails: 0, phones: 0, handles: 0, urls: 0 };
  const text = 'Hello, email me at john.doe@site.co.uk or text +1-555-019-9988. Follow me @john_handle!';
  const sanitized = sanitizeText(text, audit);
  assert.strictEqual(
    sanitized,
    'Hello, email me at [EMAIL REDACTED] or text [PHONE REDACTED]. Follow me [HANDLE REDACTED]!'
  );
  assert.strictEqual(audit.emails, 1);
  assert.strictEqual(audit.phones, 1);
  assert.strictEqual(audit.handles, 1);
});

test('should redact sensitive URLs but preserve regular URLs', () => {
  const audit = { emails: 0, phones: 0, handles: 0, urls: 0 };
  const text = 'Visit profile http://myapp.com/user/john?uid=998877 or doc https://myapp.com/faq for info.';
  const sanitized = sanitizeText(text, audit);
  assert.strictEqual(
    sanitized,
    'Visit profile [URL REDACTED] or doc https://myapp.com/faq for info.'
  );
  assert.strictEqual(audit.urls, 1);
});

// 5. E2E Integration Pipeline Test
console.log('\n--- E2E Ingestion Pipeline ---');
test('should run the end-to-end Phase 1 pipeline on sample mock files', () => {
  const appStoreFilePath = path.join(__dirname, '../../data/samples/appstore_mock.json');
  const playStoreFilePath = path.join(__dirname, '../../data/samples/playstore_mock.csv');

  // We set lookbackWeeks to 12. Reference date is 2026-06-04T10:00:00Z.
  // Reviews in appstore_mock.json:
  // - as_rev_001 (2026-05-10T14:22:00Z) - within 12 weeks. Has email, handle.
  // - as_rev_002 (2026-06-02T09:15:30Z) - within 12 weeks. Has profile URL, phone.
  // - as_rev_old (2025-12-25T00:00:00Z) - outside 12 weeks. Filtered.
  // Reviews in playstore_mock.csv:
  // - gp:AOqpTOF12345 (2026-05-20) - within 12 weeks. Has email, phone, handle.
  // - gp:AOqpTOF54321 (2026-06-03) - within 12 weeks. Has profile URL, phone, handle.
  // - gp:AOqpTOFmultiline (2026-05-25) - within 12 weeks. Has phone, multiline.
  // - gp:AOqpTOFold (2025-10-01) - outside 12 weeks. Filtered.
  const result = runIngestionPipeline({
    appStoreFilePath,
    playStoreFilePath,
    config: { lookbackWeeks: 12 },
    referenceDate: new Date('2026-06-04T10:00:00Z')
  });

  // Expected counts:
  // App Store: 2 reviews
  // Play Store: 3 reviews
  // Total = 5 reviews
  assert.strictEqual(result.reviews.length, 5);

  // Check that all reviews have the correct platform and structural fields
  for (const review of result.reviews) {
    assert.ok(review.id);
    assert.strictEqual(review.id.length, 64); // SHA-256
    assert.ok(review.platform === 'App Store' || review.platform === 'Play Store');
    assert.ok(review.rating >= 1 && review.rating <= 5);
    assert.ok(review.content);
    assert.ok(review.date);
    
    // Verify zero PII survived
    assert.ok(!review.content.includes('alice.dev@example.com'));
    assert.ok(!review.content.includes('@alicedev'));
    assert.ok(!review.content.includes('bob123?uid='));
    assert.ok(!review.content.includes('555-019-2834'));
  }

  // Verify redactions were logged
  assert.ok(result.redactionAuditLog.emails > 0);
  assert.ok(result.redactionAuditLog.phones > 0);
  assert.ok(result.redactionAuditLog.handles > 0);
  assert.ok(result.redactionAuditLog.urls > 0);

  console.log('\nRedaction Audit Log from E2E Run:');
  console.log(JSON.stringify(result.redactionAuditLog, null, 2));
});

console.log(`\nTest results: ${passedTests} passed, ${failedTests} failed.`);
if (failedTests > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
