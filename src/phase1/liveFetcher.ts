import { RawParsedReview } from './parsers/appStoreParser';

// Dynamic require since these are JS CommonJS modules
// eslint-disable-next-line @typescript-eslint/no-var-requires
const gplay = require('google-play-scraper').default;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const appStoreScraper = require('app-store-scraper');

export interface FetchOptions {
  lookbackWeeks: number;
}

/**
 * Fetches live Groww reviews from Google Play Store using google-play-scraper.
 * Paginates until the lookback window is exhausted.
 */
export async function fetchPlayStoreReviews(
  appId: string,
  options: FetchOptions
): Promise<RawParsedReview[]> {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - options.lookbackWeeks * 7);

  const allReviews: RawParsedReview[] = [];
  let nextToken: string | undefined;
  let page = 0;
  const MAX_PAGES = 20; // safety cap: 200 reviews max per page × 20 = up to 4000

  console.log(`  Fetching Play Store reviews for "${appId}" (cutoff: ${cutoffDate.toISOString().split('T')[0]})...`);

  while (page < MAX_PAGES) {
    try {
      const result = await gplay.reviews({
        appId,
        lang: 'en',
        country: 'in',
        sort: gplay.sort.NEWEST,
        num: 200,
        paginate: true,
        nextPaginationToken: nextToken,
      });

      const batch: any[] = result.data || [];
      if (batch.length === 0) break;

      let reachedCutoff = false;
      for (const review of batch) {
        // date from google-play-scraper can be a string or Date object
        const rawDate = review.date;
        const reviewDate = rawDate ? new Date(rawDate) : null;
        if (!reviewDate || isNaN(reviewDate.getTime()) || reviewDate < cutoffDate) {
          reachedCutoff = true;
          break;
        }

        allReviews.push({
          originalId: review.id || `gp_${Date.now()}_${Math.random()}`,
          platform: 'Play Store',
          rating: String(review.score),
          title: review.title || undefined,
          content: review.text || '',
          dateRaw: reviewDate.toISOString(),
        });
      }

      nextToken = result.nextPaginationToken;
      page++;
      console.log(`  Play Store: fetched page ${page} — running total: ${allReviews.length} reviews`);

      if (reachedCutoff || !nextToken) break;

    } catch (err) {
      console.error(`  Play Store fetch error on page ${page + 1}: ${(err as Error).message}`);
      break;
    }
  }

  console.log(`  ✓ Play Store: ${allReviews.length} reviews within lookback window.`);
  return allReviews;
}

/**
 * Fetches live Groww reviews from the Apple App Store using app-store-scraper.
 * Paginates until the lookback window is exhausted.
 */
export async function fetchAppStoreReviews(
  appId: string,
  country: string,
  options: FetchOptions
): Promise<RawParsedReview[]> {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - options.lookbackWeeks * 7);

  const allReviews: RawParsedReview[] = [];
  const MAX_PAGES = 10; // App Store RSS caps at 10 pages × 50 = 500 reviews

  console.log(`  Fetching App Store reviews for ID "${appId}" (cutoff: ${cutoffDate.toISOString().split('T')[0]})...`);

  for (let page = 1; page <= MAX_PAGES; page++) {
    try {
      const batch: any[] = await appStoreScraper.reviews({
        id: appId,
        country,
        sort: appStoreScraper.sort.RECENT,
        page,
      });

      if (!batch || batch.length === 0) break;

      let reachedCutoff = false;
      for (const review of batch) {
        const rawDate = review.date;
        const reviewDate = rawDate ? new Date(rawDate) : null;
        if (!reviewDate || isNaN(reviewDate.getTime()) || reviewDate < cutoffDate) {
          reachedCutoff = true;
          break;
        }

        allReviews.push({
          originalId: review.id || `as_${Date.now()}_${Math.random()}`,
          platform: 'App Store',
          rating: String(review.score),
          title: review.title || undefined,
          content: review.text || '',
          dateRaw: reviewDate.toISOString(),
        });
      }

      console.log(`  App Store: fetched page ${page} — running total: ${allReviews.length} reviews`);
      if (reachedCutoff) break;

    } catch (err) {
      console.error(`  App Store fetch error on page ${page}: ${(err as Error).message}`);
      break;
    }
  }

  if (allReviews.length === 0) {
    console.warn('  ⚠️  App Store: 0 reviews fetched (RSS endpoint may be unavailable).');
  } else {
    console.log(`  ✓ App Store: ${allReviews.length} reviews within lookback window.`);
  }
  return allReviews;
}
