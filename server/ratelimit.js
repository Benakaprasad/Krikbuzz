/**
 * Sliding-window rate limiter.
 * Stores request timestamps per key and evicts timestamps outside `windowMs`.
 * Guarantees exact enforcement (e.g., max 5 chat messages per 10 seconds per user).
 */
export class SlidingWindowRateLimiter {
  constructor({ maxRequests = 5, windowMs = 10_000 } = {}) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.buckets = new Map();
    this.sweepTimer = setInterval(() => this.sweep(), Math.max(windowMs, 30_000));
    this.sweepTimer.unref?.();
  }

  consume(key, now = Date.now()) {
    const cutoff = now - this.windowMs;
    let timestamps = this.buckets.get(key);
    if (!timestamps) {
      timestamps = [];
      this.buckets.set(key, timestamps);
    }

    // Evict expired hits
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }

    if (timestamps.length >= this.maxRequests) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(100, oldest + this.windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        limit: this.maxRequests,
        windowMs: this.windowMs,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      };
    }

    timestamps.push(now);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      limit: this.maxRequests,
      windowMs: this.windowMs,
      retryAfterSec: 0,
    };
  }

  sweep() {
    const cutoff = Date.now() - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      while (timestamps.length > 0 && timestamps[0] <= cutoff) timestamps.shift();
      if (timestamps.length === 0) this.buckets.delete(key);
    }
  }

  close() {
    clearInterval(this.sweepTimer);
    this.buckets.clear();
  }
}
