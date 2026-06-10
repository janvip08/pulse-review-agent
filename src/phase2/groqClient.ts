import Groq from 'groq-sdk';
import * as dotenv from 'dotenv';
import { RateLimiter } from './rateLimiter';

dotenv.config();

const limiter = new RateLimiter(60000);

/**
 * Sends a chat completion request to the Groq API with rate limiting and exponential backoff for 429s.
 */
export async function callGroqChat(
  systemPrompt: string,
  userPrompt: string,
  retryCount: number = 0
): Promise<any> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error('Missing GROQ_API_KEY environment variable. Please add it to your .env file.');
  }

  // Enforce 60s spacing between calls
  await limiter.throttle();

  const groq = new Groq({ apiKey });

  try {
    console.log(`[GroqClient] Calling llama-3.3-70b-versatile (attempt ${retryCount + 1})...`);
    const completion = await groq.chat.completions.create({
      model: 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1 // lower temperature for more consistent and structured outputs
    });

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      throw new Error('Received empty response content from Groq API.');
    }

    try {
      return JSON.parse(content);
    } catch (parseErr) {
      throw new Error(`Failed to parse Groq response as JSON. Error: ${(parseErr as Error).message}. Raw content: ${content}`);
    }
  } catch (err: any) {
    console.error(`[GroqClient] API error: ${err.message}`);

    const is429 = err.status === 429 || 
                  err.statusCode === 429 || 
                  (err.message && err.message.includes('429')) ||
                  (err.message && err.message.toLowerCase().includes('rate limit'));

    if (is429) {
      const maxBackoffAttempts = 2; // total 3 attempts (initial + 2 retries)
      if (retryCount < maxBackoffAttempts) {
        const backoffMs = retryCount === 0 ? 120000 : 240000;
        console.warn(`[GroqClient] 429 Rate Limit. Sleeping for ${(backoffMs / 1000).toFixed(0)}s before retry...`);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        limiter.reset(); // reset limiter after waiting to avoid double-throttling
        return callGroqChat(systemPrompt, userPrompt, retryCount + 1);
      } else {
        throw new Error(`Groq API rate limit retries exhausted. Failed after ${retryCount} retries.`);
      }
    }

    throw err;
  }
}
