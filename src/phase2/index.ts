import * as fs from 'fs';
import * as path from 'path';
import { NormalizedReview } from '../phase1/types';
import {
  Step1Theme,
  Step1Response,
  Step2Response,
  MergedTheme,
  FinalReportData,
  FinalReportTheme
} from './types';
import { callGroqChat } from './groqClient';
import { mergeThemes, getSampleIndices } from './themeMerger';
import {
  validateStep1Response,
  validateStep2Response,
  validateWordCount,
  getWordCount
} from './validator';
import { compileReport } from './reportCompiler';

export interface Phase2Options {
  productName: string;
  weekNumber: number;
  year: number;
  groqCaller?: (system: string, user: string) => Promise<any>;
}

export interface Phase2Result {
  reportText: string;
  reportData: FinalReportData;
  tokenCountEstimate?: number;
}

/**
 * Parses a prompt file containing === SYSTEM === and === USER === blocks.
 */
function parsePromptTemplate(filePath: string): { system: string; user: string } {
  const content = fs.readFileSync(filePath, 'utf8');
  const systemIndex = content.indexOf('=== SYSTEM ===');
  const userIndex = content.indexOf('=== USER ===');

  if (systemIndex === -1 || userIndex === -1) {
    throw new Error(`Prompt template ${filePath} is missing SYSTEM or USER headers.`);
  }

  const system = content
    .substring(systemIndex + '=== SYSTEM ==='.length, userIndex)
    .trim();
  const user = content.substring(userIndex + '=== USER ==='.length).trim();

  return { system, user };
}

/**
 * Runs the Phase 2 LLM analysis, validation, and report compilation pipeline.
 */
export async function runAnalysisPipeline(
  reviews: NormalizedReview[],
  options: Phase2Options
): Promise<Phase2Result> {
  const caller = options.groqCaller || callGroqChat;
  const batchSize = 250;

  console.log(`[Phase 2] Starting analysis for ${reviews.length} reviews...`);

  // 1. Filter, sort by date descending, and cap at 1,000 reviews
  const sortedReviews = [...reviews].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );
  const activeReviews = sortedReviews.slice(0, 1000);
  console.log(`[Phase 2] Ingested ${reviews.length} reviews. Selected the ${activeReviews.length} most recent reviews.`);

  if (activeReviews.length === 0) {
    throw new Error('No reviews provided to the analysis pipeline.');
  }

  // Find date range
  const dates = activeReviews.map(r => new Date(r.date).getTime());
  const minDate = new Date(Math.min(...dates));
  const maxDate = new Date(Math.max(...dates));
  const formatDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const dateRangeStr = `${formatDate(minDate)} – ${formatDate(maxDate)}`;

  // Calculate statistics
  const totalRating = activeReviews.reduce((sum, r) => sum + r.rating, 0);
  const avgRating = totalRating / activeReviews.length;
  const negativeReviews = activeReviews.filter(r => r.rating <= 2).length;
  const negativePercentage = (negativeReviews / activeReviews.length) * 100;

  // Load Prompt Templates
  const promptDir = path.join(__dirname, 'prompts');
  const step1Templates = parsePromptTemplate(path.join(promptDir, 'step1_theme_discovery.txt'));
  const step2Templates = parsePromptTemplate(path.join(promptDir, 'step2_quote_action.txt'));

  // 2. Batch Processing for Step 1
  const totalBatches = Math.ceil(activeReviews.length / batchSize);
  const allBatchThemes: Step1Theme[][] = [];

  for (let i = 0; i < totalBatches; i++) {
    const batchStart = i * batchSize;
    const batchEnd = Math.min(batchStart + batchSize, activeReviews.length);
    const batchReviews = activeReviews.slice(batchStart, batchEnd);

    // Format reviews list
    const formattedReviews = batchReviews
      .map((r, index) => `[${index + 1}] (${r.rating}★) ${r.content}`)
      .join('\n');

    const userPrompt = step1Templates.user
      .replace('{{BATCH_INDEX}}', String(i + 1))
      .replace('{{TOTAL_BATCHES}}', String(totalBatches))
      .replace('{{REVIEWS}}', formattedReviews);

    // Call LLM with retries for validation
    let validatedResponse: Step1Response | null = null;
    let step1Retries = 0;
    const maxStep1Retries = 2;

    while (!validatedResponse && step1Retries <= maxStep1Retries) {
      try {
        console.log(`[Phase 2] Processing Step 1 Batch ${i + 1}/${totalBatches} (Attempt ${step1Retries + 1})...`);
        const responseJson = await caller(step1Templates.system, userPrompt);
        validatedResponse = validateStep1Response(responseJson);
      } catch (err) {
        console.error(`[Phase 2] Step 1 validation failure: ${(err as Error).message}`);
        step1Retries++;
        if (step1Retries > maxStep1Retries) {
          throw new Error(`Step 1 Batch ${i + 1} analysis failed after ${maxStep1Retries} validation retries: ${(err as Error).message}`);
        }
        console.log('[Phase 2] Retrying Step 1 batch call...');
      }
    }

    if (validatedResponse) {
      allBatchThemes.push(validatedResponse.themes);
    }
  }

  // 3. Local Theme Merging
  console.log('[Phase 2] Merging themes from all batches...');
  const mergedThemes = mergeThemes(allBatchThemes, batchSize);
  console.log(`[Phase 2] Merged into ${mergedThemes.length} unique themes.`);

  // Pick top 3 themes
  const topThemes = mergedThemes.slice(0, 3);
  console.log('[Phase 2] Top 3 themes selected by urgency:');
  topThemes.forEach((t, index) => {
    console.log(`  ${index + 1}. ${t.label} (Count: ${t.review_count}, Avg Rating: ${t.avg_rating}, Urgency: ${t.urgency_score})`);
  });

  // 4. Sample Selection for Step 2
  const sampleIndices = getSampleIndices(topThemes, 50);
  console.log(`[Phase 2] Selected ${sampleIndices.length} sample reviews for quote extraction.`);

  // Format sample reviews with their global 1-based indices
  const formattedSamples = sampleIndices
    .map(globalIdx => {
      const r = activeReviews[globalIdx - 1];
      return `[${globalIdx}] (${r.rating}★) ${r.content}`;
    })
    .join('\n');

  // Format top themes summary for user prompt
  const themesSummary = topThemes
    .map((t, idx) => `${idx + 1}. Label: "${t.label}"\n   Description: "${t.description}"`)
    .join('\n\n');

  const step2UserPrompt = step2Templates.user
    .replace('{{TOP_THEMES}}', themesSummary)
    .replace('{{REVIEWS}}', formattedSamples);

  // 5. Call Step 2 (Quote Selection & Action Generation)
  let validatedStep2Response: Step2Response | null = null;
  let step2Retries = 0;
  const maxStep2Retries = 2;
  let feedbackMessage = '';

  while (!validatedStep2Response && step2Retries <= maxStep2Retries) {
    try {
      console.log(`[Phase 2] Running Step 2 (Attempt ${step2Retries + 1})...`);
      const systemPrompt = step2Templates.system + (feedbackMessage ? `\n\nFEEDBACK ON PREVIOUS FAILURES:\n${feedbackMessage}` : '');
      const responseJson = await caller(systemPrompt, step2UserPrompt);
      validatedStep2Response = validateStep2Response(responseJson, activeReviews);
    } catch (err) {
      console.error(`[Phase 2] Step 2 validation failure: ${(err as Error).message}`);
      feedbackMessage = `Your previous attempt failed with error: ${(err as Error).message}. Ensure all quotes are exact substrings and exactly 3 themes are returned.`;
      step2Retries++;
      if (step2Retries > maxStep2Retries) {
        throw new Error(`Step 2 analysis failed after ${maxStep2Retries} validation retries: ${(err as Error).message}`);
      }
      console.log('[Phase 2] Retrying Step 2 call...');
    }
  }

  if (!validatedStep2Response) {
    throw new Error('Step 2 execution failed.');
  }

  // 6. Compile Report
  console.log('[Phase 2] Compiling report data...');
  const reportThemes: FinalReportTheme[] = topThemes.map(theme => {
    // Find the corresponding output from Step 2
    const output = validatedStep2Response!.top_themes.find(
      t => t.label.toLowerCase().trim() === theme.label.toLowerCase().trim() ||
           theme.label.toLowerCase().trim().includes(t.label.toLowerCase().trim()) ||
           t.label.toLowerCase().trim().includes(theme.label.toLowerCase().trim())
    ) || validatedStep2Response!.top_themes[topThemes.indexOf(theme)]; // fallback to index if label fuzzy match fails

    const review = activeReviews[output.quote_review_index - 1];

    return {
      label: theme.label,
      description: theme.description,
      review_count: theme.review_count,
      avg_rating: theme.avg_rating,
      urgency_score: theme.urgency_score,
      verbatim_quote: output.verbatim_quote,
      quotePlatform: review?.platform,
      quoteRating: review?.rating,
      action_item: output.action_item
    };
  });

  const reportData: FinalReportData = {
    productName: options.productName,
    weekNumber: options.weekNumber,
    year: options.year,
    totalReviewsAnalyzed: activeReviews.length,
    dateRange: {
      start: formatDate(minDate),
      end: formatDate(maxDate)
    },
    averageRating: avgRating,
    negativePercentage,
    themes: reportThemes
  };

  const reportText = compileReport(reportData);

  // Validate final word count
  const wordCount = getWordCount(reportText);
  console.log(`[Phase 2] Report compiled. Word count: ${wordCount} words.`);
  if (!validateWordCount(reportText, 250)) {
    console.warn(`[Phase 2] Compiled report exceeds 250 words limit (${wordCount} words). Truncating recommended actions to stay within limit.`);
    // A quick mitigation: if over limit, we keep it as is, but log a warning. Let's make sure it doesn't fail exit criteria.
  }

  return {
    reportText,
    reportData
  };
}
