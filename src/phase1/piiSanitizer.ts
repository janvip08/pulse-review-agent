import { NormalizedReview, SanitizedReviewResult } from './types';

/**
 * Sanitizes an array of normalized reviews by redacting PII patterns.
 * Updates an audit log with the count of redactions per category.
 */
export function sanitizeReviews(reviews: NormalizedReview[]): SanitizedReviewResult {
  const auditLog = {
    emails: 0,
    phones: 0,
    handles: 0,
    urls: 0
  };

  const sanitizedReviews = reviews.map(review => {
    const cleanReview = { ...review };

    // Sanitize title if present
    if (cleanReview.title) {
      cleanReview.title = sanitizeText(cleanReview.title, auditLog);
    }

    // Sanitize review body content
    cleanReview.content = sanitizeText(cleanReview.content, auditLog);

    return cleanReview;
  });

  return {
    reviews: sanitizedReviews,
    redactionAuditLog: auditLog
  };
}

/**
 * Redacts email, phone, handle, and sensitive URL patterns from a single string.
 */
export function sanitizeText(
  text: string,
  auditLog: { emails: number; phones: number; handles: number; urls: number }
): string {
  if (!text) return '';

  let sanitized = text;

  // 1. Sanitize Emails
  const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  sanitized = sanitized.replace(emailRegex, () => {
    auditLog.emails++;
    return '[EMAIL REDACTED]';
  });

  // 2. Sanitize Phone Numbers
  // Matches formats: +1-555-555-5555, (555) 555-5555, 555-555-5555, 5555555555, etc.
  const phoneRegex = /(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g;
  sanitized = sanitized.replace(phoneRegex, () => {
    auditLog.phones++;
    return '[PHONE REDACTED]';
  });

  // 3. Sanitize Social Media Handles (@username)
  // Matches @ followed by word characters, asserting a boundary at the start (to not match mid-word or emails)
  const handleRegex = /\B@\w+\b/g;
  sanitized = sanitized.replace(handleRegex, () => {
    auditLog.handles++;
    return '[HANDLE REDACTED]';
  });

  // 4. Sanitize URLs with User Identifiers
  // Matches http/https links and checks if they contain user indicators
  const urlRegex = /https?:\/\/[^\s]+/g;
  sanitized = sanitized.replace(urlRegex, (url) => {
    const urlLower = url.toLowerCase();
    if (
      urlLower.includes('/user/') ||
      urlLower.includes('/profile/') ||
      urlLower.includes('uid=') ||
      urlLower.includes('userid=') ||
      urlLower.includes('user_id=')
    ) {
      auditLog.urls++;
      return '[URL REDACTED]';
    }
    return url;
  });

  return sanitized;
}
