import * as assert from 'assert';
import { areThemesSimilar, mergeThemes, getSampleIndices } from '../../src/phase2/themeMerger';
import { validateStep1Response, validateStep2Response, validateWordCount, getWordCount } from '../../src/phase2/validator';
import { compileReport } from '../../src/phase2/reportCompiler';
import { runAnalysisPipeline } from '../../src/phase2/index';
import { NormalizedReview } from '../../src/phase1/types';

let passedTests = 0;
let failedTests = 0;

function test(name: string, fn: () => void | Promise<void>) {
  try {
    const res = fn();
    if (res instanceof Promise) {
      res.then(() => {
        console.log(`  ✓ ${name}`);
        passedTests++;
      }).catch(err => {
        console.error(`  ✗ ${name}`);
        console.error(`    Error: ${(err as Error).message}`);
        failedTests++;
      });
    } else {
      console.log(`  ✓ ${name}`);
      passedTests++;
    }
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    Error: ${(err as Error).message}`);
    failedTests++;
  }
}

async function runTests() {
  console.log('Running Weekly Pulse Agent - Phase 2 Test Suite...\n');

  // 1. Theme Merger Heuristics
  console.log('--- Theme Merger ---');
  test('should detect similar themes by keyword overlap', () => {
    assert.strictEqual(areThemesSimilar('Technical Glitches During Transactions', 'App Glitches & Transaction issues'), true);
    assert.strictEqual(areThemesSimilar('User Interface and Experience Feedback', 'UI/UX Feedback'), true);
    assert.strictEqual(areThemesSimilar('Customer Support Response Delay', 'Slow Support Responses'), true);
    assert.strictEqual(areThemesSimilar('Stock Trading Orders', 'Completely Unrelated Subject'), false);
  });

  test('should merge themes across batches with weighted ratings and summed counts', () => {
    const batchThemes = [
      [
        {
          label: 'Technical Glitches',
          description: 'Failed transactions',
          review_count: 10,
          avg_rating: 1.5,
          review_indices: [1, 2]
        }
      ],
      [
        {
          label: 'App Glitches',
          description: 'Errors during transaction',
          review_count: 5,
          avg_rating: 2.0,
          review_indices: [1]
        }
      ]
    ];

    const merged = mergeThemes(batchThemes, 250);
    assert.strictEqual(merged.length, 1);
    assert.strictEqual(merged[0].review_count, 15);
    // Weighted avg: (1.5 * 10 + 2.0 * 5) / 15 = 25 / 15 = 1.67
    assert.strictEqual(merged[0].avg_rating, 1.67);
    assert.deepStrictEqual(merged[0].review_indices, [1, 2, 251]); // mapped correctly
  });

  test('should calculate correct urgency score and prioritize top 3', () => {
    const batchThemes = [
      [
        { label: 'Theme A', description: 'desc A', review_count: 20, avg_rating: 4.0, review_indices: [1] },
        { label: 'Theme B', description: 'desc B', review_count: 12, avg_rating: 1.5, review_indices: [2] },
        { label: 'Theme C', description: 'desc C', review_count: 15, avg_rating: 2.0, review_indices: [3] },
        { label: 'Theme D', description: 'desc D', review_count: 5, avg_rating: 1.0, review_indices: [4] }
      ]
    ];

    const merged = mergeThemes(batchThemes, 250);
    // Theme B: 12 * (6 - 1.5) = 54
    // Theme C: 15 * (6 - 2.0) = 60
    // Theme A: 20 * (6 - 4.0) = 40
    // Theme D: 5 * (6 - 1.0) = 25 -> gets urgency 0 because count is < 10 (mitigation)
    assert.strictEqual(merged[0].label, 'Theme C');
    assert.strictEqual(merged[0].urgency_score, 60.0);
    assert.strictEqual(merged[1].label, 'Theme B');
    assert.strictEqual(merged[1].urgency_score, 54.0);
    assert.strictEqual(merged[2].label, 'Theme A');
    assert.strictEqual(merged[2].urgency_score, 40.0);
    assert.strictEqual(merged[3].label, 'Theme D');
    assert.strictEqual(merged[3].urgency_score, 0.0);
  });

  test('should choose up to 50 sample indices from top themes', () => {
    const themes = [
      { label: 'A', description: 'd', review_count: 20, avg_rating: 2.0, review_indices: Array.from({ length: 30 }, (_, i) => i + 1), urgency_score: 80 },
      { label: 'B', description: 'd', review_count: 15, avg_rating: 2.5, review_indices: Array.from({ length: 20 }, (_, i) => i + 31), urgency_score: 52 },
      { label: 'C', description: 'd', review_count: 12, avg_rating: 3.0, review_indices: Array.from({ length: 15 }, (_, i) => i + 51), urgency_score: 36 }
    ];
    const samples = getSampleIndices(themes, 50);
    assert.ok(samples.length <= 50);
    // Ensure it took from all themes
    assert.ok(samples.includes(1));
    assert.ok(samples.includes(31));
    assert.ok(samples.includes(51));
  });

  // 2. Validator Checks
  console.log('\n--- Validator ---');
  test('should validate Step 1 response structure and throw on invalid schemas', () => {
    const validJson = {
      themes: [
        { label: 'Theme 1', description: 'desc', review_count: 10, avg_rating: 3.5, review_indices: [1, 2] }
      ]
    };
    const validated = validateStep1Response(validJson);
    assert.strictEqual(validated.themes.length, 1);
    assert.strictEqual(validated.themes[0].label, 'Theme 1');

    assert.throws(() => validateStep1Response({}), /missing the "themes" array/);
    assert.throws(() => validateStep1Response({ themes: [{ label: '', description: 'd', review_count: 1, avg_rating: 1 }] }), /missing a valid label/);
  });

  test('should validate Step 2 response and match quotes verbatim', () => {
    const corpus: NormalizedReview[] = [
      { id: '1', platform: 'Play Store', rating: 1, content: 'the app crashed when placing intraday trade', date: '2026-06-01T10:00:00Z' },
      { id: '2', platform: 'Play Store', rating: 2, content: 'customer care did not resolve my problem', date: '2026-06-02T10:00:00Z' },
      { id: '3', platform: 'App Store', rating: 5, content: 'best interface ever, love the simple UI', date: '2026-06-03T10:00:00Z' }
    ];

    const validStep2 = {
      top_themes: [
        { label: 'Theme 1', verbatim_quote: 'app crashed when', quote_review_index: 1, action_item: 'fix crash' },
        { label: 'Theme 2', verbatim_quote: 'customer care did not', quote_review_index: 2, action_item: 'improve support' },
        { label: 'Theme 3', verbatim_quote: 'best interface ever', quote_review_index: 3, action_item: 'keep UI simple' }
      ]
    };

    const validated = validateStep2Response(validStep2, corpus);
    assert.strictEqual(validated.top_themes.length, 3);
    assert.strictEqual(validated.top_themes[0].quote_review_index, 1);

    // Test quote correcting index if index was wrong but quote matches elsewhere
    const offIndexStep2 = {
      top_themes: [
        { label: 'Theme 1', verbatim_quote: 'app crashed when', quote_review_index: 2, action_item: 'fix crash' }, // index is 2, but quote is in 1
        { label: 'Theme 2', verbatim_quote: 'customer care did not', quote_review_index: 2, action_item: 'improve support' },
        { label: 'Theme 3', verbatim_quote: 'best interface ever', quote_review_index: 3, action_item: 'keep UI simple' }
      ]
    };
    const corrected = validateStep2Response(offIndexStep2, corpus);
    assert.strictEqual(corrected.top_themes[0].quote_review_index, 1); // corrected!

    // Test failure when quote does not match anywhere
    const invalidStep2 = {
      top_themes: [
        { label: 'Theme 1', verbatim_quote: 'not in corpus quote', quote_review_index: 1, action_item: 'action' },
        { label: 'Theme 2', verbatim_quote: 'customer care did not', quote_review_index: 2, action_item: 'improve support' },
        { label: 'Theme 3', verbatim_quote: 'best interface ever', quote_review_index: 3, action_item: 'keep UI simple' }
      ]
    };
    assert.throws(() => validateStep2Response(invalidStep2, corpus), /Quote not found verbatim in any review/);
  });

  test('should validate word counts correctly', () => {
    assert.strictEqual(getWordCount('hello world word count'), 4);
    assert.strictEqual(validateWordCount('hello world', 3), true);
    assert.strictEqual(validateWordCount('hello world how are you', 3), false);
  });

  // 3. E2E Pipeline with Mocked LLM
  console.log('\n--- E2E Orchestrated Pipeline ---');
  test('should run entire Phase 2 pipeline with mocked LLM calls', async () => {
    const corpus: NormalizedReview[] = [
      { id: '1', platform: 'Play Store', rating: 1, content: 'the app crashed when placing intraday trade', date: '2026-06-01T10:00:00Z' },
      { id: '2', platform: 'Play Store', rating: 2, content: 'customer care did not resolve my problem', date: '2026-06-02T10:00:00Z' },
      { id: '3', platform: 'App Store', rating: 5, content: 'best interface ever, love the simple UI', date: '2026-06-03T10:00:00Z' },
      { id: '4', platform: 'Play Store', rating: 1, content: 'the app crashed when placing intraday trade', date: '2026-06-04T10:00:00Z' },
      { id: '5', platform: 'Play Store', rating: 2, content: 'customer care did not resolve my problem', date: '2026-06-05T10:00:00Z' },
      { id: '6', platform: 'App Store', rating: 5, content: 'best interface ever, love the simple UI', date: '2026-06-06T10:00:00Z' },
      { id: '7', platform: 'Play Store', rating: 1, content: 'the app crashed when placing intraday trade', date: '2026-06-07T10:00:00Z' },
      { id: '8', platform: 'Play Store', rating: 2, content: 'customer care did not resolve my problem', date: '2026-06-08T10:00:00Z' },
      { id: '9', platform: 'App Store', rating: 5, content: 'best interface ever, love the simple UI', date: '2026-06-09T10:00:00Z' },
      { id: '10', platform: 'Play Store', rating: 1, content: 'the app crashed when placing intraday trade', date: '2026-06-10T10:00:00Z' }
    ];

    const mockGroqCaller = async (system: string, user: string): Promise<any> => {
      // Step 1 Discovery
      if (system.includes('identify up to 5 main feedback themes')) {
        return {
          themes: [
            { label: 'Technical Glitches', description: 'Failed transactions and crashes', review_count: 4, avg_rating: 1.0, review_indices: [1, 4, 7, 10] },
            { label: 'Customer Support', description: 'Poor care responses', review_count: 3, avg_rating: 2.0, review_indices: [2, 5, 8] },
            { label: 'UI and Experience', description: 'Best app dashboard interface', review_count: 3, avg_rating: 5.0, review_indices: [3, 6, 9] }
          ]
        };
      }
      // Step 2 Quotes & Actions
      if (system.includes('top 3 themes aggregated')) {
        return {
          top_themes: [
            { label: 'Technical Glitches', verbatim_quote: 'app crashed when placing', quote_review_index: 4, action_item: 'Optimize order execution performance and resolve crashes.' },
            { label: 'Customer Support', verbatim_quote: 'customer care did not', quote_review_index: 5, action_item: 'Train support agents to avoid generic template replies.' },
            { label: 'UI and Experience', verbatim_quote: 'best interface ever', quote_review_index: 6, action_item: 'Ensure simplicity is retained in upcoming redesigns.' }
          ]
        };
      }
      throw new Error('Unknown mock call');
    };

    const result = await runAnalysisPipeline(corpus, {
      productName: 'Groww',
      weekNumber: 23,
      year: 2026,
      groqCaller: mockGroqCaller
    });

    assert.ok(result.reportText);
    assert.strictEqual(result.reportData.totalReviewsAnalyzed, 10);
    assert.strictEqual(result.reportData.themes.length, 3);
    assert.strictEqual(result.reportData.themes[0].label, 'Technical Glitches');
    assert.strictEqual(result.reportData.themes[0].verbatim_quote, 'app crashed when placing');

    console.log('\nSample Generated Report:\n');
    console.log(result.reportText);
  });

  // Delay slightly to let outputs finish printing
  setTimeout(() => {
    console.log(`\nTest results: ${passedTests} passed, ${failedTests} failed.`);
    if (failedTests > 0) {
      process.exit(1);
    } else {
      process.exit(0);
    }
  }, 100);
}

runTests().catch(err => {
  console.error('Fatal test execution error:', err);
  process.exit(1);
});
