import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import {
  createAppQueryClient,
  MAX_TRANSIENT_RETRIES,
  shouldRetryApiError,
  TRANSIENT_RETRY_DELAY_MS,
} from './query-client';

describe('query-client retry policy', () => {
  it('retries transient gateway and network errors up to 5 times', () => {
    for (const status of [408, 429, 502, 503, 504]) {
      const error = new ApiError(status, `Request failed (${status})`);
      for (let attempt = 0; attempt < MAX_TRANSIENT_RETRIES; attempt += 1) {
        expect(shouldRetryApiError(attempt, error)).toBe(true);
      }
      expect(shouldRetryApiError(MAX_TRANSIENT_RETRIES, error)).toBe(false);
    }

    const networkError = new TypeError('Failed to fetch');
    expect(shouldRetryApiError(0, networkError)).toBe(true);
    expect(shouldRetryApiError(4, networkError)).toBe(true);
    expect(shouldRetryApiError(5, networkError)).toBe(false);
  });

  it('does not retry non-transient client or internal errors', () => {
    for (const status of [400, 401, 403, 404, 409, 500]) {
      expect(shouldRetryApiError(0, new ApiError(status, `Request failed (${status})`))).toBe(false);
    }
  });

  it('configures default retry delay to 1000ms and disables query focus refetches', () => {
    const client = createAppQueryClient();
    const defaults = client.getDefaultOptions();
    const retryDelay = defaults.queries?.retryDelay;

    expect(typeof retryDelay).toBe('function');
    if (typeof retryDelay === 'function') {
      expect(retryDelay(0, new Error('502'))).toBe(TRANSIENT_RETRY_DELAY_MS);
    }
    expect(defaults.queries?.refetchOnWindowFocus).toBe(false);
    expect(defaults.mutations?.retry).toBe(0);
  });
});
