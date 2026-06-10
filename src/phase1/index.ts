import * as fs from 'fs';
import { parseAppStoreReviews } from './parsers/appStoreParser';
import { parsePlayStoreReviews } from './parsers/playStoreParser';
import { normalizeReview, filterReviewsByDate, filterReviewsByQuality } from './normalizer';
import { sanitizeReviews } from './piiSanitizer';
import { NormalizedReview, SanitizedReviewResult } from './types';
import { defaultConfig, Phase1Config } from './config';

export interface IngestionOptions {
  appStoreFilePath?: string;
  playStoreFilePath?: string;
  config?: Partial<Phase1Config>;
  referenceDate?: Date; // primarily for testing consistency
}

/**
 * Runs the Phase 1 ingestion, normalization, and sanitization pipeline.
 */
export function runIngestionPipeline(options: IngestionOptions): SanitizedReviewResult {
  const activeConfig = { ...defaultConfig, ...options.config };
  const rawReviews = [];

  // 1. Apple App Store Parsing
  if (options.appStoreFilePath) {
    if (fs.existsSync(options.appStoreFilePath)) {
      const content = fs.readFileSync(options.appStoreFilePath, 'utf8');
      try {
        rawReviews.push(...parseAppStoreReviews(content));
      } catch (err) {
        console.error(`Error parsing App Store reviews: ${(err as Error).message}`);
      }
    } else {
      console.warn(`App Store review file not found: ${options.appStoreFilePath}`);
    }
  }

  // 2. Google Play Store Parsing
  if (options.playStoreFilePath) {
    if (fs.existsSync(options.playStoreFilePath)) {
      const content = fs.readFileSync(options.playStoreFilePath, 'utf8');
      try {
        rawReviews.push(...parsePlayStoreReviews(content));
      } catch (err) {
        console.error(`Error parsing Play Store reviews: ${(err as Error).message}`);
      }
    } else {
      console.warn(`Play Store review file not found: ${options.playStoreFilePath}`);
    }
  }

  // 3. Schema Normalization
  const normalizedReviews: NormalizedReview[] = [];
  for (const raw of rawReviews) {
    const norm = normalizeReview(raw);
    if (norm) normalizedReviews.push(norm);
  }

  // 4. Deduplication (keep first occurrence per deterministic ID)
  const seenIds = new Set<string>();
  const uniqueReviews = normalizedReviews.filter(r => {
    if (seenIds.has(r.id)) return false;
    seenIds.add(r.id);
    return true;
  });

  // 5. Date Filtering
  const dateFiltered = filterReviewsByDate(
    uniqueReviews,
    activeConfig.lookbackWeeks,
    options.referenceDate || new Date()
  );

  // 6. Content Quality Filtering (word count, emoji, language)
  const { passed: qualityFiltered } = filterReviewsByQuality(dateFiltered, activeConfig);

  // 7. PII Sanitization
  return sanitizeReviews(qualityFiltered);
}
