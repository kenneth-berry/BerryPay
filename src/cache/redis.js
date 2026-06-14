const redis = require('redis');
const { logger } = require('../utils/logger');

let redisClient;

const initializeRedis = async () => {
  try {
    redisClient = redis.createClient({
      url: process.env.REDIS_URL,
      retry_strategy: (options) => {
        if (options.error && options.error.code === 'ECONNREFUSED') {
          logger.error('Redis server refused connection');
        }
        if (options.total_retry_time > 1000 * 60 * 60) {
          logger.error('Redis retry time exhausted');
          return new Error('Retry time exhausted');
        }
        if (options.attempt > 10) {
          logger.error('Redis max attempts reached');
          return undefined;
        }
        return Math.min(options.attempt * 100, 3000);
      }
    });

    redisClient.on('error', (err) => {
      logger.error('Redis Client Error:', err);
    });

    redisClient.on('connect', () => {
      logger.info('Redis client connected');
    });

    redisClient.on('ready', () => {
      logger.info('Redis client ready');
    });

    await redisClient.connect();
    return redisClient;
  } catch (error) {
    logger.error('Redis connection failed:', error);
    throw error;
  }
};

const getRedisClient = () => {
  if (!redisClient) {
    throw new Error('Redis client not initialized. Call initializeRedis() first.');
  }
  return redisClient;
};

const closeRedis = async () => {
  if (redisClient) {
    await redisClient.quit();
    logger.info('Redis connection closed');
  }
};

// Cache helper functions
const cache = {
  // Set a value with expiration (TTL in seconds)
  set: async (key, value, ttl = 3600) => {
    try {
      const client = getRedisClient();
      const serializedValue = JSON.stringify(value);
      await client.setEx(key, ttl, serializedValue);
      return true;
    } catch (error) {
      logger.error('Cache set error:', error);
      return false;
    }
  },

  // Get a value from cache
  get: async (key) => {
    try {
      const client = getRedisClient();
      const value = await client.get(key);
      return value ? JSON.parse(value) : null;
    } catch (error) {
      logger.error('Cache get error:', error);
      return null;
    }
  },

  // Delete a key from cache
  del: async (key) => {
    try {
      const client = getRedisClient();
      await client.del(key);
      return true;
    } catch (error) {
      logger.error('Cache delete error:', error);
      return false;
    }
  },

  // Check if key exists
  exists: async (key) => {
    try {
      const client = getRedisClient();
      const result = await client.exists(key);
      return result === 1;
    } catch (error) {
      logger.error('Cache exists error:', error);
      return false;
    }
  },

  // Increment a counter
  incr: async (key, ttl = 3600) => {
    try {
      const client = getRedisClient();
      const value = await client.incr(key);
      if (value === 1) {
        await client.expire(key, ttl);
      }
      return value;
    } catch (error) {
      logger.error('Cache increment error:', error);
      return 0;
    }
  },

  // Store API rate limit data
  rateLimit: async (key, limit, windowMs) => {
    try {
      const client = getRedisClient();
      const current = await client.incr(key);
      
      if (current === 1) {
        await client.pExpire(key, windowMs);
      }
      
      return {
        current,
        limit,
        remaining: Math.max(0, limit - current),
        resetTime: Date.now() + windowMs
      };
    } catch (error) {
      logger.error('Rate limit error:', error);
      return { current: 0, limit, remaining: limit, resetTime: Date.now() + windowMs };
    }
  },

  // Store session data
  session: {
    set: async (sessionId, data, ttl = 86400) => {
      const key = `session:${sessionId}`;
      return cache.set(key, data, ttl);
    },

    get: async (sessionId) => {
      const key = `session:${sessionId}`;
      return cache.get(key);
    },

    delete: async (sessionId) => {
      const key = `session:${sessionId}`;
      return cache.del(key);
    }
  },

  // Store transaction state during processing
  transaction: {
    set: async (transactionId, state, ttl = 1800) => {
      const key = `transaction:${transactionId}`;
      return cache.set(key, state, ttl);
    },

    get: async (transactionId) => {
      const key = `transaction:${transactionId}`;
      return cache.get(key);
    },

    delete: async (transactionId) => {
      const key = `transaction:${transactionId}`;
      return cache.del(key);
    }
  },

  // Store fraud detection data
  fraud: {
    recordAttempt: async (identifier, ttl = 3600) => {
      const key = `fraud:${identifier}`;
      return cache.incr(key, ttl);
    },

    getAttempts: async (identifier) => {
      const key = `fraud:${identifier}`;
      const value = await cache.get(key);
      return value || 0;
    },

    blacklist: async (identifier, reason, ttl = 86400 * 7) => {
      const key = `blacklist:${identifier}`;
      return cache.set(key, { reason, timestamp: Date.now() }, ttl);
    },

    isBlacklisted: async (identifier) => {
      const key = `blacklist:${identifier}`;
      return cache.exists(key);
    }
  }
};

module.exports = {
  initializeRedis,
  getRedisClient,
  closeRedis,
  cache,
};