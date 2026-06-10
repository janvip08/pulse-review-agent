import * as crypto from 'crypto';
import { NormalizedReview } from './types';
import { RawParsedReview } from './parsers/appStoreParser';
import { Phase1Config } from './config';

// ---------------------------------------------------------------------------
// Emoji detection — covers all major Unicode emoji blocks
// ---------------------------------------------------------------------------
const EMOJI_REGEX =
  /[\u{1F600}-\u{1F64F}|\u{1F300}-\u{1F5FF}|\u{1F680}-\u{1F6FF}|\u{1F700}-\u{1F77F}|\u{1F780}-\u{1F7FF}|\u{1F800}-\u{1F8FF}|\u{1F900}-\u{1F9FF}|\u{1FA00}-\u{1FA6F}|\u{1FA70}-\u{1FAFF}|\u{2600}-\u{26FF}|\u{2700}-\u{27BF}|\u{FE00}-\u{FE0F}|\u{1F1E0}-\u{1F1FF}|\u{231A}-\u{231B}|\u{23E9}-\u{23F3}|\u{23F8}-\u{23FA}|\u{25AA}-\u{25AB}|\u{25B6}|\u{25C0}|\u{25FB}-\u{25FE}|\u{2614}-\u{2615}|\u{2648}-\u{2653}|\u{267F}|\u{2693}|\u{26A1}|\u{26AA}-\u{26AB}|\u{26BD}-\u{26BE}|\u{26C4}-\u{26C5}|\u{26CE}|\u{26D4}|\u{26EA}|\u{26F2}-\u{26F3}|\u{26F5}|\u{26FA}|\u{26FD}|\u{2702}|\u{2705}|\u{2708}-\u{270D}|\u{270F}|\u{2712}|\u{2714}|\u{2716}|\u{271D}|\u{2721}|\u{2728}|\u{2733}-\u{2734}|\u{2744}|\u{2747}|\u{274C}|\u{274E}|\u{2753}-\u{2755}|\u{2757}|\u{2763}-\u{2764}|\u{2795}-\u{2797}|\u{27A1}|\u{27B0}|\u{27BF}|\u{2934}-\u{2935}|\u{2B05}-\u{2B07}|\u{2B1B}-\u{2B1C}|\u{2B50}|\u{2B55}|\u{3030}|\u{303D}|\u{3297}|\u{3299}]/u;

/**
 * Returns true if the text contains any emoji character.
 */
export function containsEmoji(text: string): boolean {
  return EMOJI_REGEX.test(text);
}

/**
 * Returns the number of words in a string.
 * Words are whitespace-delimited tokens with at least one alphanumeric character.
 */
export function countWords(text: string): number {
  const tokens = text.trim().split(/\s+/);
  return tokens.filter(t => /[a-zA-Z0-9]/.test(t)).length;
}

/**
 * Returns true if the text is predominantly English (Latin script).
 *
 * Strategy: count the ratio of non-ASCII letters in the alphabetic characters.
 * If more than 25% of letters are outside the basic ASCII range (a-z, A-Z),
 * the review is considered non-English.
 *
 * This reliably rejects Hindi (Devanagari), Tamil, Telugu, Bengali, Arabic,
 * Chinese, Japanese, Korean, etc., while accepting the occasional
 * French/German loanword that might appear in an English review.
 */
export function isEnglish(text: string): boolean {
  // Extract only alphabetic characters
  const letters = text.replace(/[^a-zA-Z\u00C0-\u024F]/g, ''); // keep ASCII + Latin Extended
  if (letters.length === 0) return false;

  // Count characters strictly outside basic ASCII letters (a-z A-Z)
  const nonAsciiLetters = (text.match(/[^\x00-\x7F]/g) || []).length;
  const ratio = nonAsciiLetters / letters.length;

  return ratio < 0.25; // allow up to 25% non-ASCII letters (leniency for mixed words)
}

// ---------------------------------------------------------------------------
// Core normalizer
// ---------------------------------------------------------------------------

/**
 * Normalizes a raw parsed review into the standard internal NormalizedReview schema.
 * Returns null if the review is structurally invalid (missing ID, bad rating, bad date).
 */
export function normalizeReview(raw: RawParsedReview): NormalizedReview | null {
  // 1. Generate deterministic internal ID (SHA-256 of platform + original ID)
  if (!raw.originalId) return null;

  const id = crypto
    .createHash('sha256')
    .update(`${raw.platform}:${raw.originalId}`)
    .digest('hex');

  // 2. Normalize and clamp rating to a 1–5 integer
  const rating = Math.max(1, Math.min(5, parseInt(String(raw.rating), 10)));
  if (isNaN(rating)) return null;

  // 3. Normalize Date to ISO 8601 UTC
  const parsedDate = new Date(raw.dateRaw);
  if (isNaN(parsedDate.getTime())) return null;
  const date = parsedDate.toISOString();

  // 4. Normalize text fields
  const content = raw.content ? raw.content.trim() : '';
  const title = raw.title ? raw.title.trim() : undefined;

  return { id, platform: raw.platform, rating, title, content, date };
}

// ---------------------------------------------------------------------------
// Date filter
// ---------------------------------------------------------------------------

/**
 * Filters normalized reviews to only those within the lookback window.
 */
export function filterReviewsByDate(
  reviews: NormalizedReview[],
  lookbackWeeks: number,
  referenceDate: Date = new Date()
): NormalizedReview[] {
  const cutoffTime = referenceDate.getTime() - lookbackWeeks * 7 * 24 * 60 * 60 * 1000;
  return reviews.filter(r => new Date(r.date).getTime() >= cutoffTime);
}

// ---------------------------------------------------------------------------
// Content quality filter
// ---------------------------------------------------------------------------

export interface QualityFilterResult {
  passed: NormalizedReview[];
  droppedTooShort: number;
  droppedEmoji: number;
  droppedNonEnglish: number;
}

/**
 * Applies content quality filters:
 *   1. Minimum word count  (>= config.minWordCount)
 *   2. No emoji characters (if config.removeEmojis is true)
 *   3. English-only        (if config.englishOnly is true)
 *
 * The combined content checked is: (title + " " + content).trim()
 */
export function filterReviewsByQuality(
  reviews: NormalizedReview[],
  config: Pick<Phase1Config, 'minWordCount' | 'removeEmojis' | 'englishOnly'>
): QualityFilterResult {
  const passed: NormalizedReview[] = [];
  let droppedTooShort = 0;
  let droppedEmoji = 0;
  let droppedNonEnglish = 0;

  for (const review of reviews) {
    const fullText = [review.title, review.content].filter(Boolean).join(' ').trim();

    // 1. Minimum word count
    if (countWords(fullText) < config.minWordCount) {
      droppedTooShort++;
      continue;
    }

    // 2. Emoji check (run on raw content; title rarely has emoji)
    if (config.removeEmojis && containsEmoji(fullText)) {
      droppedEmoji++;
      continue;
    }

    // 3. English language check
    if (config.englishOnly && !isEnglish(fullText)) {
      droppedNonEnglish++;
      continue;
    }

    passed.push(review);
  }

  return { passed, droppedTooShort, droppedEmoji, droppedNonEnglish };
}
