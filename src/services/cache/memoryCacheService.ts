export interface MemoryCacheEntry<T = unknown> {
  key: string;
  value: T;
  namespace: string;
  uidScope: string;
  cachedAt: number;
  staleAt: number;
  expiresAt: number;
  lastAccessedAt: number;
  bytesEstimate: number;
}

export interface MemoryCacheSetOptions {
  namespace: string;
  uidScope?: string;
  ttlMs: number;
  swrMs?: number;
  bytesEstimate?: number;
}

export interface MemoryCacheStats {
  entryCount: number;
  maxEntries: number;
  estimatedBytes: number;
  namespaces: Record<string, number>;
}

const DEFAULT_MAX_ENTRIES = 350;

function estimatePayloadBytes(value: unknown): number {
  if (value === null || value === undefined) return 8;
  if (typeof value === 'string') return value.length * 2;
  try {
    return JSON.stringify(value).length * 2;
  } catch {
    return 512;
  }
}

export class MemoryCacheStore {
  private readonly entries = new Map<string, MemoryCacheEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  getEntry<T>(key: string, now = Date.now()): {
    entry: MemoryCacheEntry<T>;
    freshness: 'fresh' | 'stale' | 'expired';
  } | null {
    const existing = this.entries.get(key) as MemoryCacheEntry<T> | undefined;
    if (!existing) return null;

    // Refresh LRU order on read
    this.entries.delete(key);
    existing.lastAccessedAt = now;
    this.entries.set(key, existing);

    if (now <= existing.staleAt) {
      return { entry: existing, freshness: 'fresh' };
    }
    if (now <= existing.expiresAt) {
      return { entry: existing, freshness: 'stale' };
    }
    return { entry: existing, freshness: 'expired' };
  }

  get<T>(key: string, now = Date.now()): {
    entry: MemoryCacheEntry<T>;
    freshness: 'fresh' | 'stale' | 'expired';
  } | null {
    return this.getEntry<T>(key, now);
  }

  set<T>(key: string, value: T, options: MemoryCacheSetOptions, now = Date.now()): MemoryCacheEntry<T> {
    if (!key) {
      throw new Error('Memory cache key cannot be empty.');
    }
    const swrMs = Math.max(0, options.swrMs ?? options.ttlMs);
    const ttlMs = Math.max(1000, options.ttlMs);
    const totalLifetimeMs = Math.max(ttlMs, swrMs);
    const entry: MemoryCacheEntry<T> = {
      key,
      value,
      namespace: options.namespace,
      uidScope: options.uidScope || 'global',
      cachedAt: now,
      staleAt: now + ttlMs,
      expiresAt: now + totalLifetimeMs,
      lastAccessedAt: now,
      bytesEstimate: options.bytesEstimate ?? estimatePayloadBytes(value),
    };

    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, entry);
    this.evictIfNeeded();
    return entry;
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  invalidateNamespace(namespace: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.namespace === namespace) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  invalidateByUid(uid: string): number {
    if (!uid) return 0;
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.uidScope === uid || key.includes(`:${uid}:`) || key.endsWith(`:${uid}`)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
  }

  getStats(): MemoryCacheStats {
    let estimatedBytes = 0;
    const namespaces: Record<string, number> = {};
    for (const entry of this.entries.values()) {
      estimatedBytes += entry.bytesEstimate;
      namespaces[entry.namespace] = (namespaces[entry.namespace] || 0) + 1;
    }
    return {
      entryCount: this.entries.size,
      maxEntries: this.maxEntries,
      estimatedBytes,
      namespaces,
    };
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }
}

export const memoryCacheService = new MemoryCacheStore();
