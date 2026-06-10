import * as fs from 'fs';
import * as path from 'path';
import { normalizeReview, filterReviewsByDate, filterReviewsByQuality } from './normalizer';
import { sanitizeReviews } from './piiSanitizer';
import { NormalizedReview } from './types';
import { fetchPlayStoreReviews, fetchAppStoreReviews } from './liveFetcher';
import { defaultConfig } from './config';

async function main() {
  const args = process.argv.slice(2);

  const getArg = (flag: string, defaultVal: string) => {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : defaultVal;
  };

  const playPackage   = getArg('--playPackage',  'com.nextbillion.groww');
  const appStoreId    = getArg('--appId',        '1404857501');
  const appCountry    = getArg('--appCountry',   'in');
  const outputPath    = getArg('--output', path.join(__dirname, '../../data/reviews_clean.json'));
  const lookbackWeeks = parseInt(getArg('--lookback',   String(defaultConfig.lookbackWeeks)), 10);
  const minWords      = parseInt(getArg('--minWords',   String(defaultConfig.minWordCount)), 10);
  const removeEmojis  = getArg('--removeEmojis', 'true') !== 'false';
  const englishOnly   = getArg('--englishOnly',  'true') !== 'false';

  console.log('==================================================');
  console.log('   Weekly Pulse Agent — Phase 1: Data Ingestion   ');
  console.log('==================================================');
  console.log(`App (Play Store)  : ${playPackage}`);
  console.log(`App (App Store)   : ${appStoreId} [${appCountry.toUpperCase()}]`);
  console.log(`Lookback Window   : ${lookbackWeeks} weeks`);
  console.log(`Min Word Count    : ${minWords}`);
  console.log(`Remove Emojis     : ${removeEmojis}`);
  console.log(`English Only      : ${englishOnly}`);
  console.log(`Output            : ${outputPath}`);
  console.log('==================================================\n');

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  // ------------------------------------------------------------------
  // 1. LIVE FETCH: Google Play Store
  // ------------------------------------------------------------------
  console.log('[1/5] Fetching Google Play Store reviews...');
  const playRaw = await fetchPlayStoreReviews(playPackage, { lookbackWeeks });

  // ------------------------------------------------------------------
  // 2. LIVE FETCH: Apple App Store
  // ------------------------------------------------------------------
  console.log('\n[2/5] Fetching Apple App Store reviews...');
  const appStoreRaw = await fetchAppStoreReviews(appStoreId, appCountry, { lookbackWeeks });

  const allRaw = [...playRaw, ...appStoreRaw];

  // ------------------------------------------------------------------
  // 3. NORMALIZE + DEDUPLICATE + DATE-FILTER
  // ------------------------------------------------------------------
  console.log(`\n[3/5] Normalizing ${allRaw.length} raw reviews...`);
  const normalized: NormalizedReview[] = [];
  const seenIds = new Set<string>();

  for (const raw of allRaw) {
    const norm = normalizeReview(raw);
    if (!norm) continue;
    if (seenIds.has(norm.id)) continue;
    seenIds.add(norm.id);
    normalized.push(norm);
  }

  const filtered = filterReviewsByDate(normalized, lookbackWeeks);
  console.log(`  After dedup & date filter: ${filtered.length} reviews`);

  // ------------------------------------------------------------------
  // 4. CONTENT QUALITY FILTER (word count ≥ minWords, no emoji, English)
  // ------------------------------------------------------------------
  console.log('\n[4/5] Applying content quality filters...');
  const { passed: qualityPassed, droppedTooShort, droppedEmoji, droppedNonEnglish } =
    filterReviewsByQuality(filtered, { minWordCount: minWords, removeEmojis, englishOnly });

  console.log(`  ✓ Kept             : ${qualityPassed.length} reviews`);
  console.log(`  ✗ Too short        : ${droppedTooShort}`);
  console.log(`  ✗ Contains emoji   : ${droppedEmoji}`);
  console.log(`  ✗ Non-English      : ${droppedNonEnglish}`);

  // ------------------------------------------------------------------
  // 5. PII SANITIZATION
  // ------------------------------------------------------------------
  console.log('\n[5/5] Running PII sanitization...');
  const { reviews, redactionAuditLog } = sanitizeReviews(qualityPassed);

  fs.writeFileSync(outputPath, JSON.stringify(reviews, null, 2), 'utf8');

  // ------------------------------------------------------------------
  // SUMMARY
  // ------------------------------------------------------------------
  const asCount = reviews.filter(r => r.platform === 'App Store').length;
  const psCount = reviews.filter(r => r.platform === 'Play Store').length;

  console.log('\n==================================================');
  console.log('                 Ingestion Summary                ');
  console.log('==================================================');
  console.log(`Total Clean Reviews          : ${reviews.length}`);
  console.log(`  › Play Store (Android)     : ${psCount}`);
  console.log(`  › App Store (iOS)          : ${asCount}`);
  console.log(`\nQuality Filters (dropped):`);
  console.log(`  Too short (< ${minWords} words)    : ${droppedTooShort}`);
  console.log(`  Contained emoji            : ${droppedEmoji}`);
  console.log(`  Non-English                : ${droppedNonEnglish}`);
  console.log(`\nPII Redaction Audit Log:`);
  console.log(`  Emails redacted            : ${redactionAuditLog.emails}`);
  console.log(`  Phones redacted            : ${redactionAuditLog.phones}`);
  console.log(`  Social handles redacted    : ${redactionAuditLog.handles}`);
  console.log(`  Sensitive URLs redacted    : ${redactionAuditLog.urls}`);
  console.log('==================================================');
  console.log(`✓ Dataset saved → ${outputPath}\n`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
