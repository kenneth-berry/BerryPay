const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { getDatabase } = require('../database/connection');
const { cache } = require('../cache/redis');
const { logAuthEvent } = require('../utils/logger');

const authenticateToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

    if (!token) {
      return res.status(401).json({
        error: 'Access token required',
        code: 'NO_TOKEN'
      });
    }

    // Check if token is blacklisted
    const isBlacklisted = await cache.exists(`blacklist_token:${token}`);
    if (isBlacklisted) {
      return res.status(401).json({
        error: 'Token has been revoked',
        code: 'TOKEN_REVOKED'
      });
    }

    // Verify JWT token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    // Check if this is an API key authentication (for payment endpoints)
    if (decoded.type === 'api_key') {
      const db = getDatabase();
      const merchant = await db('merchants')
        .where('id', decoded.merchantId)
        .where('active', true)
        .first();

      if (!merchant) {
        return res.status(401).json({
          error: 'Invalid API key',
          code: 'INVALID_API_KEY'
        });
      }

      req.merchant = merchant;
      req.user = { id: decoded.merchantId, type: 'merchant' };
    } 
    // User authentication (for dashboard access)
    else {
      const db = getDatabase();
      const user = await db('merchant_users')
        .where('id', decoded.userId)
        .where('active', true)
        .first();

      if (!user) {
        return res.status(401).json({
          error: 'User not found or inactive',
          code: 'USER_NOT_FOUND'
        });
      }

      // Get merchant details
      const merchant = await db('merchants')
        .where('id', user.merchant_id)
        .where('active', true)
        .first();

      if (!merchant) {
        return res.status(401).json({
          error: 'Merchant not found or inactive',
          code: 'MERCHANT_NOT_FOUND'
        });
      }

      req.user = user;
      req.merchant = merchant;
    }

    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        error: 'Invalid token',
        code: 'INVALID_TOKEN'
      });
    }

    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        error: 'Token expired',
        code: 'TOKEN_EXPIRED'
      });
    }

    console.error('Authentication error:', error);
    return res.status(500).json({
      error: 'Authentication failed',
      code: 'AUTH_ERROR'
    });
  }
};

// Middleware for API key authentication (for payment processing)
const authenticateApiKey = async (req, res, next) => {
  try {
    const apiKey = req.headers['x-api-key'];
    
    if (!apiKey) {
      return res.status(401).json({
        error: 'API key required',
        code: 'NO_API_KEY'
      });
    }

    // Check cache first
    let merchant = await cache.get(`api_key:${apiKey}`);
    
    if (!merchant) {
      // Fetch from database
      const db = getDatabase();
      merchant = await db('merchants')
        .where('api_key', apiKey)
        .where('active', true)
        .first();

      if (!merchant) {
        logAuthEvent(null, 'invalid_api_key', { apiKey, ip: req.ip });
        return res.status(401).json({
          error: 'Invalid API key',
          code: 'INVALID_API_KEY'
        });
      }

      // Cache for 5 minutes
      await cache.set(`api_key:${apiKey}`, merchant, 300);
    }

    // Check if merchant is in sandbox mode and request is for live endpoint
    if (merchant.sandbox_mode && req.path.includes('/live/')) {
      return res.status(403).json({
        error: 'Merchant in sandbox mode cannot access live endpoints',
        code: 'SANDBOX_MODE'
      });
    }

    req.merchant = merchant;
    req.user = { id: merchant.id, type: 'merchant' };

    logAuthEvent(merchant.id, 'api_key_used', { 
      endpoint: req.path, 
      ip: req.ip 
    });

    next();
  } catch (error) {
    console.error('API key authentication error:', error);
    return res.status(500).json({
      error: 'Authentication failed',
      code: 'AUTH_ERROR'
    });
  }
};

// Role-based access control
const requireRole = (roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
        code: 'NO_AUTH'
      });
    }

    const userRole = req.user.role || 'owner';
    const allowedRoles = Array.isArray(roles) ? roles : [roles];

    if (!allowedRoles.includes(userRole)) {
      logAuthEvent(req.user.id, 'access_denied', { 
        requiredRoles: allowedRoles, 
        userRole,
        endpoint: req.path 
      });

      return res.status(403).json({
        error: 'Insufficient permissions',
        code: 'INSUFFICIENT_PERMISSIONS'
      });
    }

    next();
  };
};

// Admin access middleware
const requireAdmin = (req, res, next) => {
  if (!req.user || req.user.type !== 'admin') {
    return res.status(403).json({
      error: 'Admin access required',
      code: 'ADMIN_REQUIRED'
    });
  }
  next();
};

// Generate JWT token
const generateToken = (payload, expiresIn = '24h') => {
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn });
};

// Generate API key and secret
const generateApiCredentials = () => {
  const apiKey = 'bp_' + require('crypto').randomBytes(16).toString('hex');
  const apiSecret = require('crypto').randomBytes(32).toString('hex');
  return { apiKey, apiSecret };
};

// Hash password
const hashPassword = async (password) => {
  const saltRounds = parseInt(process.env.BCRYPT_ROUNDS) || 12;
  return bcrypt.hash(password, saltRounds);
};

// Verify password
const verifyPassword = async (password, hash) => {
  return bcrypt.compare(password, hash);
};

// Blacklist token (for logout)
const blacklistToken = async (token) => {
  try {
    const decoded = jwt.decode(token);
    if (decoded && decoded.exp) {
      const ttl = decoded.exp - Math.floor(Date.now() / 1000);
      if (ttl > 0) {
        await cache.set(`blacklist_token:${token}`, true, ttl);
      }
    }
  } catch (error) {
    console.error('Error blacklisting token:', error);
  }
};

module.exports = {
  authenticateToken,
  authenticateApiKey,
  requireRole,
  requireAdmin,
  generateToken,
  generateApiCredentials,
  hashPassword,
  verifyPassword,
  blacklistToken,
};