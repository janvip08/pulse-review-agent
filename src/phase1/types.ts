export interface NormalizedReview {
  id: string;           // deterministic hash of platform + original ID
  platform: 'App Store' | 'Play Store';
  rating: number;       // 1-5 integer
  title?: string;
  content: string;
  date: string;         // ISO 8601 UTC (YYYY-MM-DDTHH:mm:ss.sssZ)
}

export interface SanitizedReviewResult {
  reviews: NormalizedReview[];
  redactionAuditLog: {
    emails: number;
    phones: number;
    handles: number;
    urls: number;
  };
}

// Apple App Store RSS JSON structures
export interface AppStoreAuthor {
  name: { label: string };
  uri?: { label: string };
}

export interface AppStoreEntry {
  author?: AppStoreAuthor;
  'im:version'?: { label: string };
  'im:rating': { label: string };
  id: { label: string };
  title: { label: string };
  content: {
    label: string;
    attributes?: { type: string };
  };
  'im:contentType'?: { attributes: { term: string; label: string } };
  updated?: { label: string };
}

export interface AppStoreFeed {
  feed: {
    author?: AppStoreAuthor;
    entry?: AppStoreEntry | AppStoreEntry[];
    updated?: { label: string };
    [key: string]: any;
  };
}

// Google Play Store CSV Parsed Column Mapping
export interface RawPlayStoreRow {
  [key: string]: string | undefined;
}
