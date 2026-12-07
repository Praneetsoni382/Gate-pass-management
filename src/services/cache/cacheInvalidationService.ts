import { memoryCacheService } from './memoryCacheService';
import { indexedDbService, type AppCacheStoreName } from './indexedDbService';
import { crossTabSyncService } from './crossTabSyncService';
import { quotaDiagnosticsService } from './quotaDiagnosticsService';

export type CacheDomain =
  | 'batches'
  | 'tgDirectory'
  | 'students'
  | 'tgs'
  | 'guards'
  | 'hodCounts'
  | 'studentProfiles'
  | 'tgProfiles'
  | 'requests'
  | 'notifications'
  | 'photos'
  | 'recoveryStatus'
  | 'uiPrefs'
  | 'all';

interface DomainTarget {
  prefixes: string[];
  stores: AppCacheStoreName[];
}

const DOMAIN_TARGETS: Record<Exclude<CacheDomain, 'all'>, DomainTarget> = {
  batches: {
    prefixes: ['batches:', 'batch:', 'students:roster:'],
    stores: ['directories'],
  },
  tgDirectory: {
    prefixes: ['tgDirectory:'],
    stores: ['directories'],
  },
  students: {
    prefixes: ['students:', 'batchCounts:', 'hodCounts:', 'tgStudentCount:'],
    stores: ['profiles', 'directories'],
  },
  tgs: {
    prefixes: ['tgs:', 'tgDirectory:', 'hodCounts:'],
    stores: ['profiles', 'directories'],
  },
  guards: {
    prefixes: ['guards:'],
    stores: ['profiles'],
  },
  hodCounts: {
    prefixes: ['hodCounts:', 'batchCounts:', 'staleHodUsers:'],
    stores: ['directories'],
  },
  studentProfiles: {
    prefixes: ['studentProfile:', 'students:', 'tgStudentCount:'],
    stores: ['profiles', 'directories'],
  },
  tgProfiles: {
    prefixes: ['tgProfile:', 'tgs:', 'tgDirectory:'],
    stores: ['profiles', 'directories'],
  },
  requests: {
    prefixes: ['requests:', 'historyPage:'],
    stores: ['historyPages'],
  },
  notifications: {
    prefixes: ['notifications:', 'pushPrefs:', 'pushDevices:'],
    stores: ['profiles', 'uiPrefs'],
  },
  photos: {
    prefixes: ['photo:'],
    stores: ['photos'],
  },
  recoveryStatus: {
    prefixes: ['recoveryBackendStatus:'],
    stores: ['directories'],
  },
  uiPrefs: {
    prefixes: ['uiPref:'],
    stores: ['uiPrefs'],
  },
};

type InvalidationListener = (event: {
  domains: CacheDomain[];
  uid?: string;
  fromSiblingTab: boolean;
}) => void;

const domainListeners = new Set<InvalidationListener>();

async function evictDomainLocally(
  domain: CacheDomain,
  exactKeys?: string[]
): Promise<void> {
  if (domain === 'all') {
    memoryCacheService.clear();
    await indexedDbService.clearAllAppCache();
    return;
  }

  const target = DOMAIN_TARGETS[domain];
  if (!target) return;

  for (const prefix of target.prefixes) {
    memoryCacheService.invalidatePrefix(prefix);
    for (const store of target.stores) {
      await indexedDbService.deleteByPrefix(store, prefix);
    }
  }

  if (exactKeys && exactKeys.length > 0) {
    for (const key of exactKeys) {
      memoryCacheService.delete(key);
      for (const store of target.stores) {
        await indexedDbService.delete(store, key);
      }
    }
  }
}

let crossTabSubscribed = false;
function ensureCrossTabInvalidationBridge(): void {
  if (crossTabSubscribed) return;
  crossTabSubscribed = true;
  crossTabSyncService.subscribe((msg) => {
    if (msg.type === 'CACHE_INVALIDATE' || msg.type === 'DATA_MUTATED') {
      const domains = (msg.domains && msg.domains.length > 0
        ? msg.domains
        : ['all']) as CacheDomain[];
      void Promise.all(domains.map((d) => evictDomainLocally(d, msg.keys))).then(() => {
        domainListeners.forEach((cb) => {
          try {
            cb({ domains, uid: msg.uid, fromSiblingTab: true });
          } catch {
            // Ignore listener errors
          }
        });
      });
    }
  });
}

export const cacheInvalidationService = {
  async invalidate(
    domains: CacheDomain | CacheDomain[],
    options?: {
      uid?: string;
      broadcast?: boolean;
      exactKeys?: string[];
      entityId?: string;
    }
  ): Promise<void> {
    ensureCrossTabInvalidationBridge();
    const list = Array.isArray(domains) ? domains : [domains];
    if (list.length === 0) return;

    await Promise.all(list.map((d) => evictDomainLocally(d, options?.exactKeys)));
    quotaDiagnosticsService.recordInvalidation(list.join(','));

    if (options?.broadcast !== false) {
      crossTabSyncService.post('CACHE_INVALIDATE', {
        domains: list,
        keys: options?.exactKeys,
        uid: options?.uid,
        entityId: options?.entityId,
      });
    }

    domainListeners.forEach((cb) => {
      try {
        cb({ domains: list, uid: options?.uid, fromSiblingTab: false });
      } catch {
        // Ignore UI callback failures
      }
    });
  },

  async clearUserSession(
    uid?: string,
    options?: { broadcast?: boolean; clearSharedPhotos?: boolean }
  ): Promise<void> {
    ensureCrossTabInvalidationBridge();
    if (uid) {
      memoryCacheService.invalidateByUid(uid);
      await indexedDbService.clearUserScope(uid);
    }
    // Always clear role/directory caches so switching accounts (e.g. Student -> HOD -> TG)
    // never renders stale cross-role data.
    for (const domain of [
      'batches',
      'tgDirectory',
      'students',
      'tgs',
      'guards',
      'hodCounts',
      'studentProfiles',
      'tgProfiles',
      'requests',
      'notifications',
    ] as CacheDomain[]) {
      await evictDomainLocally(domain);
    }

    if (options?.clearSharedPhotos) {
      await evictDomainLocally('photos');
    }

    quotaDiagnosticsService.recordInvalidation('session-logout');

    if (options?.broadcast !== false) {
      crossTabSyncService.post('SESSION_LOGOUT', { uid });
    }
  },

  subscribe(listener: InvalidationListener): () => void {
    ensureCrossTabInvalidationBridge();
    domainListeners.add(listener);
    return () => {
      domainListeners.delete(listener);
    };
  },
};
