import { RawParsedReview } from './appStoreParser';

/**
 * Parses a raw CSV string conforming to RFC 4180.
 * Handles double quotes, embedded commas, and multiline cells.
 */
export function parseCSV(csvText: string): string[][] {
  const result: string[][] = [];
  let row: string[] = [];
  let entry = '';
  let inQuotes = false;

  // Strip UTF-8 BOM if present
  let startIdx = 0;
  if (csvText.charCodeAt(0) === 0xFEFF) {
    startIdx = 1;
  }

  for (let i = startIdx; i < csvText.length; i++) {
    const c = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (c === '"') {
        if (next === '"') {
          // Escaped quote
          entry += '"';
          i++; // skip next quote
        } else {
          // End of quote
          inQuotes = false;
        }
      } else {
        entry += c;
      }
    } else {
      if (c === '"') {
        inQuotes = true;
      } else if (c === ',') {
        row.push(entry);
        entry = '';
      } else if (c === '\r' || c === '\n') {
        row.push(entry);
        entry = '';
        // Only push non-empty rows
        if (row.length > 1 || (row.length === 1 && row[0] !== '')) {
          result.push(row);
        }
        row = [];
        if (c === '\r' && next === '\n') {
          i++; // skip \n
        }
      } else {
        entry += c;
      }
    }
  }

  // Push remaining elements
  if (entry !== '' || row.length > 0) {
    row.push(entry);
    if (row.length > 1 || (row.length === 1 && row[0] !== '')) {
      result.push(row);
    }
  }

  return result;
}

/**
 * Parses raw CSV review exports from Google Play Store.
 * @param csvContent Raw CSV text content.
 * @returns Array of raw parsed review objects.
 */
export function parsePlayStoreReviews(csvContent: string): RawParsedReview[] {
  const rows = parseCSV(csvContent);
  if (rows.length < 2) {
    // Need at least header + 1 row
    return [];
  }

  const headers = rows[0].map(h => h.trim().toLowerCase());

  // Find column indices with flexible matching
  const dateIdx = headers.findIndex(h => h.includes('date') || h.includes('submit'));
  const ratingIdx = headers.findIndex(h => h.includes('rating') || h.includes('star'));
  const titleIdx = headers.findIndex(h => h.includes('title'));
  const textIdx = headers.findIndex(h => h.includes('text') || h.includes('body') || h.includes('content'));
  const linkIdx = headers.findIndex(h => h.includes('link') || h.includes('id'));

  if (dateIdx === -1 || ratingIdx === -1 || textIdx === -1) {
    throw new Error(
      `Invalid CSV format. Missing required columns. Headers found: ${rows[0].join(', ')}`
    );
  }

  const reviews: RawParsedReview[] = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    
    // Skip rows that don't match the header column count or are empty
    if (row.length < Math.max(dateIdx, ratingIdx, textIdx) + 1) {
      continue;
    }

    const dateRaw = row[dateIdx]?.trim();
    const ratingRaw = row[ratingIdx]?.trim();
    const textRaw = row[textIdx]?.trim() || '';
    const titleRaw = titleIdx !== -1 ? row[titleIdx]?.trim() : undefined;
    const linkRaw = linkIdx !== -1 ? row[linkIdx]?.trim() : undefined;

    if (!dateRaw || !ratingRaw) {
      continue; // Skip invalid records
    }

    // Extract original ID from Link or construct one deterministically
    let originalId = '';
    if (linkRaw) {
      // Look for GP review ID format inside link, e.g. reviewId=gp:AOqpTO...
      const match = linkRaw.match(/[?&]reviewId=([^&]+)/);
      originalId = match ? match[1] : linkRaw;
    } else {
      // Fallback: Use simple deterministic composite of date, rating, and slice of text
      originalId = `${dateRaw}_${ratingRaw}_${textRaw.substring(0, 20)}`;
    }

    reviews.push({
      originalId,
      platform: 'Play Store',
      rating: ratingRaw,
      title: titleRaw || undefined,
      content: textRaw,
      dateRaw
    });
  }

  return reviews;
}
