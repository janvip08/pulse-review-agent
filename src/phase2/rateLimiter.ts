/**
 * Utility to enforce a minimum delay between asynchronous calls.
 * Used to stay under Groq API rate limits (e.g. 1 RPM or TPM limits).
 */
export class RateLimiter {
  private lastCallTime: number = 0;
  private minIntervalMs: number;

  constructor(minIntervalMs: number = 60000) {
    this.minIntervalMs = minIntervalMs;
  }

  /**
   * Resolves after sleeping if the elapsed time since the last call is less than the configured interval.
   */
  async throttle(): Promise<void> {
    const now = Date.now();
    if (this.lastCallTime === 0) {
      this.lastCallTime = now;
      return;
    }
    const elapsed = now - this.lastCallTime;
    if (elapsed < this.minIntervalMs) {
      const waitTime = this.minIntervalMs - elapsed;
      console.log(`[RateLimiter] Enforcing rate limit: waiting ${(waitTime / 1000).toFixed(1)} seconds...`);
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }
    this.lastCallTime = Date.now();
  }

  /**
   * Resets or manually updates the last call time.
   */
  reset() {
    this.lastCallTime = Date.now();
  }
}
