export interface Phase1Config {
  lookbackWeeks: number;   // Lookback window in weeks
  productName: string;
  minWordCount: number;    // Minimum word count for a review to be kept
  removeEmojis: boolean;   // Drop reviews that contain emoji characters
  englishOnly: boolean;    // Drop reviews that are not in English
}

export const defaultConfig: Phase1Config = {
  lookbackWeeks: 12,
  productName: 'Weekly Pulse App',
  minWordCount: 6,         // Keep only reviews with at least 6 words
  removeEmojis: true,      // Strip emoji-containing reviews
  englishOnly: true,       // Keep only English-language reviews
};
