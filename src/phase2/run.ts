import * as fs from 'fs';
import * as path from 'path';
import { runAnalysisPipeline } from './index';

async function main() {
  const args = process.argv.slice(2);

  const getArg = (flag: string, defaultVal: string) => {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : defaultVal;
  };

  const inputPath = getArg('--input', path.join(__dirname, '../../data/reviews_clean.json'));
  const outputPath = getArg('--output', path.join(__dirname, '../../data/report_draft.md'));
  const productName = getArg('--product', 'Groww');
  const weekNumber = parseInt(getArg('--week', '23'), 10);
  const year = parseInt(getArg('--year', '2026'), 10);

  console.log('==================================================');
  console.log('    Weekly Pulse Agent — Phase 2: LLM Engine      ');
  console.log('==================================================');
  console.log(`Input Path    : ${inputPath}`);
  console.log(`Output Path   : ${outputPath}`);
  console.log(`Product Name  : ${productName}`);
  console.log(`Week Number   : ${weekNumber}`);
  console.log(`Year          : ${year}`);
  console.log('==================================================\n');

  if (!fs.existsSync(inputPath)) {
    console.error(`Error: Ingested review file not found at ${inputPath}. Please run Phase 1 first.`);
    process.exit(1);
  }

  const rawData = fs.readFileSync(inputPath, 'utf8');
  const reviews = JSON.parse(rawData);

  if (!Array.isArray(reviews) || reviews.length === 0) {
    console.error('Error: Ingested reviews file is empty or not an array.');
    process.exit(1);
  }

  try {
    const result = await runAnalysisPipeline(reviews, {
      productName,
      weekNumber,
      year
    });

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, result.reportText, 'utf8');

    console.log('\n==================================================');
    console.log('                Analysis Complete                 ');
    console.log('==================================================');
    console.log(`Report draft successfully compiled!`);
    console.log(`Saved to: ${outputPath}`);
    console.log('==================================================\n');
  } catch (error) {
    console.error('Fatal error during analysis:', error);
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Unhandled fatal exception:', err);
  process.exit(1);
});
