import { NormalizedReview } from '../phase1/types';

export interface Step1Theme {
  label: string;
  description: string;
  review_count: number;
  avg_rating: number;
  review_indices: number[]; // 1-based indices relative to the batch reviews
}

export interface Step1Response {
  themes: Step1Theme[];
}

export interface MergedTheme {
  label: string;
  description: string;
  review_count: number;
  avg_rating: number;
  review_indices: number[]; // 1-based indices relative to the full corpus
  urgency_score: number;
}

export interface Step2ThemeOutput {
  label: string;
  verbatim_quote: string;
  quote_review_index: number; // 1-based index relative to the full corpus
  action_item: string;
}

export interface Step2Response {
  top_themes: Step2ThemeOutput[];
}

export interface FinalReportTheme {
  label: string;
  description: string;
  review_count: number;
  avg_rating: number;
  urgency_score: number;
  verbatim_quote: string;
  quotePlatform?: 'App Store' | 'Play Store';
  quoteRating?: number;
  action_item: string;
}

export interface FinalReportData {
  productName: string;
  weekNumber: number;
  year: number;
  totalReviewsAnalyzed: number;
  dateRange: { start: string; end: string };
  averageRating: number;
  negativePercentage: number;
  themes: FinalReportTheme[];
}
