import { Step1Response, Step2Response, Step2ThemeOutput } from './types';
import { NormalizedReview } from '../phase1/types';
import { sanitizeText } from '../phase1/piiSanitizer';

/**
 * Validates the output structure of Step 1 (Theme Discovery).
 */
export function validateStep1Response(responseJson: any): Step1Response {
  if (!responseJson || typeof responseJson !== 'object') {
    throw new Error('Step 1 response is not an object.');
  }

  if (!Array.isArray(responseJson.themes)) {
    throw new Error('Step 1 response is missing the "themes" array.');
  }

  const validatedThemes = responseJson.themes.map((theme: any, idx: number) => {
    if (typeof theme.label !== 'string' || !theme.label.trim()) {
      throw new Error(`Theme at index ${idx} is missing a valid label.`);
    }
    if (typeof theme.description !== 'string' || !theme.description.trim()) {
      throw new Error(`Theme "${theme.label}" is missing a description.`);
    }
    const count = Number(theme.review_count);
    if (isNaN(count) || count < 0) {
      throw new Error(`Theme "${theme.label}" has an invalid review_count: ${theme.review_count}`);
    }
    const rating = Number(theme.avg_rating);
    if (isNaN(rating) || rating < 1 || rating > 5) {
      throw new Error(`Theme "${theme.label}" has an invalid avg_rating: ${theme.avg_rating}`);
    }
    if (!Array.isArray(theme.review_indices)) {
      throw new Error(`Theme "${theme.label}" is missing review_indices.`);
    }

    const indices = theme.review_indices
      .map((i: any) => Number(i))
      .filter((i: number) => !isNaN(i) && i > 0);

    return {
      label: theme.label.trim(),
      description: theme.description.trim(),
      review_count: count,
      avg_rating: Number(rating.toFixed(2)),
      review_indices: indices
    };
  });

  return { themes: validatedThemes };
}

/**
 * Validates the output of Step 2 (Quote Selection & Action Generation).
 * Verifies that the quotes are verbatim substrings of the source corpus.
 */
export function validateStep2Response(
  responseJson: any,
  corpus: NormalizedReview[]
): Step2Response {
  if (!responseJson || typeof responseJson !== 'object') {
    throw new Error('Step 2 response is not an object.');
  }

  if (!Array.isArray(responseJson.top_themes)) {
    throw new Error('Step 2 response is missing the "top_themes" array.');
  }

  if (responseJson.top_themes.length !== 3) {
    throw new Error(`Step 2 response must contain exactly 3 themes, got ${responseJson.top_themes.length}.`);
  }

  const validatedTopThemes = responseJson.top_themes.map((theme: any, idx: number) => {
    if (typeof theme.label !== 'string' || !theme.label.trim()) {
      throw new Error(`Theme output at index ${idx} is missing a label.`);
    }
    if (typeof theme.verbatim_quote !== 'string' || !theme.verbatim_quote.trim()) {
      throw new Error(`Theme "${theme.label}" is missing a verbatim_quote.`);
    }
    if (typeof theme.action_item !== 'string' || !theme.action_item.trim()) {
      throw new Error(`Theme "${theme.label}" is missing an action_item.`);
    }

    const quoteIndex = Number(theme.quote_review_index);
    let matchedReviewIndex = -1;
    const cleanQuote = theme.verbatim_quote.trim();

    // 1. Check if the specified index is correct
    if (!isNaN(quoteIndex) && quoteIndex > 0 && quoteIndex <= corpus.length) {
      const targetReview = corpus[quoteIndex - 1];
      if (targetReview.content.includes(cleanQuote)) {
        matchedReviewIndex = quoteIndex;
      }
    }

    // 2. If specified index didn't contain the quote, search the entire corpus
    if (matchedReviewIndex === -1) {
      const foundIdx = corpus.findIndex(r => r.content.includes(cleanQuote));
      if (foundIdx !== -1) {
        console.warn(`[Validator] Quote for theme "${theme.label}" found at corpus index ${foundIdx + 1} instead of specified index ${quoteIndex}. Correcting index.`);
        matchedReviewIndex = foundIdx + 1;
      } else {
        throw new Error(`Quote not found verbatim in any review in the corpus: "${cleanQuote}"`);
      }
    }

    // PII Post-check/sanitize on action items and descriptions
    const auditLog = { emails: 0, phones: 0, handles: 0, urls: 0 };
    const sanitizedAction = sanitizeText(theme.action_item, auditLog);
    if (auditLog.emails > 0 || auditLog.phones > 0 || auditLog.handles > 0 || auditLog.urls > 0) {
      console.warn(`[Validator] Redacted PII from action item for theme "${theme.label}".`);
    }

    return {
      label: theme.label.trim(),
      verbatim_quote: cleanQuote,
      quote_review_index: matchedReviewIndex,
      action_item: sanitizedAction
    };
  });

  return { top_themes: validatedTopThemes };
}

/**
 * Returns the word count of a given text.
 */
export function getWordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Verifies that the compiled report is within the 250-word constraint.
 */
export function validateWordCount(reportText: string, maxWords: number = 250): boolean {
  const count = getWordCount(reportText);
  return count <= maxWords;
}
