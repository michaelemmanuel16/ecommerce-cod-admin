import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import logger from '../utils/logger';

interface CacheEntry {
  data: any;
  timestamp: number;
}

const cache = new Map<string, CacheEntry>();
const DEFAULT_TTL = 300;

function getCacheKey(req: Request): string {
  const query = JSON.stringify(req.query);
  const user = (req as AuthRequest).user;
  const tenantId = user?.tenantId || 'no-tenant';
  // The full path (baseUrl + path), so clearCache('/api/analytics') finds the keys. The user too: the analytics answers
  // are scoped to the person (a delivery agent sees only their own row), so two people must never share an entry.
  return req.method + ':' + req.baseUrl + req.path + ':' + tenantId + ':' + (user?.id ?? 'anon') + ':' + query;
}

export function cacheMiddleware(ttl: number = DEFAULT_TTL) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET') {
      return next();
    }

    const cacheKey = getCacheKey(req);
    const cached = cache.get(cacheKey);

    if (cached && Date.now() - cached.timestamp < ttl * 1000) {
      logger.debug('Cache HIT: ' + cacheKey);
      return res.json(cached.data);
    }

    const originalJson = res.json.bind(res);

    res.json = function (data: any) {
      cache.set(cacheKey, { data, timestamp: Date.now() });
      logger.debug('Cache SET: ' + cacheKey);
      return originalJson(data);
    };

    next();
  };
}

// TODO: the cache is per process. With more than one backend instance, clearing it on one leaves the others stale; use a shared store (Redis).
export function clearCache(pattern?: string) {
  if (pattern) {
    const keys = Array.from(cache.keys());
    keys.forEach(key => {
      if (key.includes(pattern)) {
        cache.delete(key);
      }
    });
  } else {
    cache.clear();
  }
}

export default cacheMiddleware;
