import { AppStoreFeed, AppStoreEntry } from '../types';

export interface RawParsedReview {
  originalId: string;
  platform: 'App Store' | 'Play Store';
  rating: string | number;
  title?: string;
  content: string;
  dateRaw: string;
}

/**
 * Parses raw JSON string or object from the App Store Customer Reviews RSS feed.
 * @param rawData The raw JSON string or pre-parsed AppStoreFeed object.
 * @returns Array of raw parsed review objects.
 */
export function parseAppStoreReviews(rawData: string | AppStoreFeed): RawParsedReview[] {
  let feedObj: AppStoreFeed;

  if (typeof rawData === 'string') {
    try {
      feedObj = JSON.parse(rawData) as AppStoreFeed;
    } catch (error) {
      throw new Error(`Failed to parse App Store raw JSON content: ${(error as Error).message}`);
    }
  } else {
    feedObj = rawData;
  }

  if (!feedObj || !feedObj.feed) {
    throw new Error('Invalid App Store feed structure: missing "feed" key.');
  }

  const entries = feedObj.feed.entry;
  if (!entries) {
    return [];
  }

  // feed.entry can be a single object or an array of objects
  const entryList = Array.isArray(entries) ? entries : [entries];
  const reviews: RawParsedReview[] = [];

  for (const entry of entryList) {
    // RSS feeds include app metadata or other entries that do not represent reviews.
    // We check for the presence of 'im:rating' to identify review entries.
    if (!entry['im:rating']) {
      continue;
    }

    const originalId = entry.id?.label;
    const ratingRaw = entry['im:rating']?.label;
    const title = entry.title?.label;
    const content = entry.content?.label;
    
    // Apple RSS feed entries can have updated date
    const dateRaw = entry.updated?.label || feedObj.feed.updated?.label || new Date().toISOString();

    if (!originalId) {
      // Skip if there's no unique identifier
      continue;
    }

    reviews.push({
      originalId,
      platform: 'App Store',
      rating: ratingRaw,
      title: title || undefined,
      content: content || '',
      dateRaw
    });
  }

  return reviews;
}
