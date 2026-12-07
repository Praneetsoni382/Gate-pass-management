import { quotaDiagnosticsService } from './quotaDiagnosticsService';

const inFlightRequests = new Map<string, Promise<unknown>>();

/**
 * Coalesces identical concurrent async read requests into a single underlying
 * network promise and records savings in client quota diagnostics.
 */
export const requestDeduplicationService = {
  runDeduplicated<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    const existing = inFlightRequests.get(key) as Promise<T> | undefined;
    if (existing) {
      quotaDiagnosticsService.recordDeduplicatedRequest(key);
      return existing;
    }

    const promise = Promise.resolve()
      .then(() => fetcher())
      .finally(() => {
        if (inFlightRequests.get(key) === promise) {
          inFlightRequests.delete(key);
        }
      });

    inFlightRequests.set(key, promise);
    return promise;
  },

  isInFlight(key: string): boolean {
    return inFlightRequests.has(key);
  },

  getInFlightCount(): number {
    return inFlightRequests.size;
  },

  clear(): void {
    inFlightRequests.clear();
  },
};
