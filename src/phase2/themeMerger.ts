import { Step1Theme, MergedTheme } from './types';

/**
 * Tokenizes a string and removes common stop words to extract keywords.
 */
function getKeywords(label: string): Set<string> {
  const stopwords = new Set([
    'and', 'the', 'in', 'of', 'to', 'for', 'with', 'app', 'issues', 'issue',
    'reviews', 'users', 'report', 'on', 'from', 'about', 'a', 'an', 'is', 'are',
    'was', 'were', 'by', 'at', 'theme', 'feedback', 'customer', 'support', 'user'
  ]);
  return new Set(
    label.toLowerCase()
      .replace(/[^\w\s]/g, '')
      .split(/\s+/)
      .filter(w => w.length > 2 && !stopwords.has(w))
  );
}

/**
 * Computes Levenshtein Distance between two strings.
 */
function getLevenshteinDistance(a: string, b: string): number {
  const matrix = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,      // deletion
        matrix[i][j - 1] + 1,      // insertion
        matrix[i - 1][j - 1] + cost // substitution
      );
    }
  }
  return matrix[a.length][b.length];
}

/**
 * Heuristic to determine if two theme labels are similar enough to merge.
 */
export function areThemesSimilar(label1: string, label2: string): boolean {
  const kw1 = getKeywords(label1);
  const kw2 = getKeywords(label2);
  
  if (kw1.size > 0 && kw2.size > 0) {
    let intersectionCount = 0;
    for (const w of kw1) {
      if (kw2.has(w)) {
        intersectionCount++;
      }
    }
    const overlap1 = intersectionCount / kw1.size;
    const overlap2 = intersectionCount / kw2.size;
    if (overlap1 >= 0.5 || overlap2 >= 0.5) {
      return true;
    }
  }

  // Fallback to Levenshtein distance
  const l1 = label1.toLowerCase().trim();
  const l2 = label2.toLowerCase().trim();
  const dist = getLevenshteinDistance(l1, l2);
  const maxLen = Math.max(l1.length, l2.length);
  if (maxLen === 0) return true;
  return dist / maxLen <= 0.3;
}

/**
 * Merges themes from all batches and selects the top 3 by urgency score.
 * 
 * @param batchThemes Array of theme list per batch
 * @param batchSize The size of each batch (default 250)
 */
export function mergeThemes(
  batchThemes: Step1Theme[][],
  batchSize: number = 250
): MergedTheme[] {
  const merged: MergedTheme[] = [];

  batchThemes.forEach((themes, batchIdx) => {
    const batchStartIndex = batchIdx * batchSize;

    themes.forEach(incoming => {
      // Map 1-based batch-relative indices to 1-based corpus-relative indices
      const mappedIndices = incoming.review_indices.map(idx => batchStartIndex + idx);

      const match = merged.find(m => areThemesSimilar(m.label, incoming.label));

      if (match) {
        // Compute new weighted average rating
        const totalCount = match.review_count + incoming.review_count;
        const newAvgRating = totalCount > 0 
          ? (match.avg_rating * match.review_count + incoming.avg_rating * incoming.review_count) / totalCount
          : 0;

        match.review_count = totalCount;
        match.avg_rating = Number(newAvgRating.toFixed(2));
        match.review_indices = Array.from(new Set([...match.review_indices, ...mappedIndices]));
        // Keep the description of the larger theme
        if (incoming.review_count > match.review_count - incoming.review_count) {
          match.description = incoming.description;
        }
      } else {
        merged.push({
          label: incoming.label,
          description: incoming.description,
          review_count: incoming.review_count,
          avg_rating: incoming.avg_rating,
          review_indices: mappedIndices,
          urgency_score: 0
        });
      }
    });
  });

  // Calculate urgency score: count * (6 - rating)
  // Mitigation: Cap review_count minimum at 10 to avoid ranking low-volume themes too high.
  // We apply the threshold, but fallback if no theme meets the threshold.
  const hasSubstantialThemes = merged.some(m => m.review_count >= 10);

  merged.forEach(m => {
    const meetThreshold = !hasSubstantialThemes || m.review_count >= 10;
    m.urgency_score = meetThreshold ? m.review_count * (6 - m.avg_rating) : 0;
    m.urgency_score = Number(m.urgency_score.toFixed(2));
  });

  // Rank by urgency score descending
  merged.sort((a, b) => b.urgency_score - a.urgency_score);

  return merged;
}

/**
 * Collects a subset of up to 50 sample reviews across the top 3 themes (up to 17 reviews per theme).
 */
export function getSampleIndices(topThemes: MergedTheme[], maxTotal: number = 50): number[] {
  const selectedIndices = new Set<number>();
  if (topThemes.length === 0) return [];

  const maxPerTheme = Math.ceil(maxTotal / topThemes.length);

  topThemes.forEach(theme => {
    let count = 0;
    for (const idx of theme.review_indices) {
      if (count >= maxPerTheme) break;
      if (!selectedIndices.has(idx)) {
        selectedIndices.add(idx);
        count++;
      }
    }
  });

  // If we haven't reached maxTotal (due to overlap or short lists), fill up from remaining indices
  if (selectedIndices.size < maxTotal) {
    for (const theme of topThemes) {
      for (const idx of theme.review_indices) {
        if (selectedIndices.size >= maxTotal) break;
        selectedIndices.add(idx);
      }
    }
  }

  return Array.from(selectedIndices).sort((a, b) => a - b);
}
