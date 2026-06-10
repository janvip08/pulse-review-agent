import { FinalReportData } from './types';

/**
 * Compiles the structured report data into a Markdown report string.
 * Keeps formatting clean, concise, and structured.
 */
export function compileReport(data: FinalReportData): string {
  const lines: string[] = [];

  // Header
  lines.push(`# Weekly Pulse — ${data.productName} — Week ${data.weekNumber}, ${data.year}`);
  lines.push('');

  // Summary Line
  const dateStr = `${data.dateRange.start} – ${data.dateRange.end}`;
  lines.push(
    `${data.totalReviewsAnalyzed} reviews analyzed | ${dateStr} | avg rating: ${data.averageRating.toFixed(1)}★ | ${data.negativePercentage.toFixed(0)}% negative`
  );
  lines.push('');

  // Section 1: Top Themes
  lines.push('## Top Themes');
  data.themes.forEach((t, idx) => {
    lines.push(
      `${idx + 1}. **${t.label}** (Urgency: ${t.urgency_score.toFixed(1)})`
    );
    lines.push(
      `   ${t.description} (${t.review_count} reviews | ${t.avg_rating.toFixed(2)}★)`
    );
  });
  lines.push('');

  // Section 2: User Voices
  lines.push('## User Voices');
  data.themes.forEach(t => {
    const platform = t.quotePlatform || 'Store';
    const rating = t.quoteRating !== undefined ? `${t.quoteRating}★` : '';
    const tag = [platform, rating].filter(Boolean).join(', ');
    lines.push(`- *"${t.verbatim_quote}"* (${tag}) — ${t.label}`);
  });
  lines.push('');

  // Section 3: Recommended Actions
  lines.push('## Recommended Actions');
  data.themes.forEach((t, idx) => {
    lines.push(`${idx + 1}. **[${t.label}]** ${t.action_item}`);
  });
  lines.push('');

  // Footer
  const now = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  lines.push(`*Generated on ${now}. Source: App Store & Play Store.*`);

  return lines.join('\n');
}
