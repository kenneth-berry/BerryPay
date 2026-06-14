const express = require('express');
const Joi = require('joi');
const { asyncHandler, ValidationError } = require('../middleware/error');
const { hashPassword, verifyPassword, generateToken, blacklistToken } = require('../middleware/auth');
const { getDatabase } = require('../database/connection');
const { logAuthEvent } = require('../utils/logger');
const { cache } = require('../cache/redis');

const router = express.Router();

// Validation schemas
const registerSchema = Joi.object({
  businessName: Joi.string().min(2).max(100).required(),
  businessEmail: Joi.string().email().required(),
  businessPhone: Joi.string().min(10).max(15).required(),
  businessAddress: Joi.string().min(10).max(500).required(),
  businessType: Joi.string().valid('individual', 'partnership', 'limited', 'ngo').required(),
  country: Joi.string().length(2).default('KE'),
  currency: Joi.string().length(3).default('KES'),
  fullName: Joi.string().min(2).max(100).required(),
  email: Joi.string().email().required(),
  phone: Joi.string().min(10).max(15).required(),
  password: Joi.string().min(8).max(128).pattern(new RegExp('^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#\\$%\\^&\\*])')).required(),
  confirmPassword: Joi.string().valid(Joi.ref('password')).required(),
});

const loginSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().required(),
});

// Register new merchant
router.post('/register', asyncHandler(async (req, res) => {
  const { error, value } = registerSchema.validate(req.body);
  if (error) {
    throw new ValidationError('Invalid registration data', error.details);
  }

  const {
    businessName,
    businessEmail,
    businessPhone,
    businessAddress,
    businessType,
    country,
    currency,
    fullName,
    email,
    phone,
    password
  } = value;

  const db = getDatabase();

  // Check if business email or user email already exists
  const existingBusiness = await db('merchants').where('business_email', businessEmail).first();
  if (existingBusiness) {
    throw new ValidationError('Business email already registered');
  }

  const existingUser = await db('merchant_users').where('email', email).first();
  if (existingUser) {
    throw new ValidationError('User email already registered');
  }

  // Hash password
  const passwordHash = await hashPassword(password);

  // Generate API credentials
  const { generateApiCredentials } = require('../middleware/auth');
  const { apiKey, apiSecret } = generateApiCredentials();

  // Start transaction
  const trx = await db.transaction();

  try {
    // Create merchant
    const [merchant] = await trx('merchants').insert({
      business_name: businessName,
      business_email: businessEmail,
      business_phone: businessPhone,
      business_address: businessAddress,
      business_type: businessType,
      country,
      currency,
      api_key: apiKey,
      api_secret: apiSecret,
      kyb_status: 'pending',
      sandbox_mode: true,
      live_mode: false,
      active: true,
    }).returning('*');

    // Create merchant user
    const [user] = await trx('merchant_users').insert({
      merchant_id: merchant.id,
      email,
      password_hash: passwordHash,
      full_name: fullName,
      phone,
      role: 'owner',
      active: true,
    }).returning('*');

    // Create default wallet
    await trx('wallets').insert({
      merchant_id: merchant.id,
      currency,
      available_balance: 0,
      pending_balance: 0,
      reserved_balance: 0,
      settlement_schedule: 'daily',
      auto_settlement: true,
      minimum_settlement_amount: 100,
    });

    await trx.commit();

    // Log registration event
    logAuthEvent(user.id, 'merchant_registered', {
      merchantId: merchant.id,
      businessName,
      businessType,
      ip: req.ip
    });

    // Generate JWT token
    const token = generateToken({
      userId: user.id,
      merchantId: merchant.id,
      role: user.role,
      type: 'user'
    });

    res.status(201).json({
      message: 'Merchant registered successfully',
      data: {
        merchant: {
          id: merchant.id,
          businessName: merchant.business_name,
          businessEmail: merchant.business_email,
          kybStatus: merchant.kyb_status,
          sandboxMode: merchant.sandbox_mode,
          liveMode: merchant.live_mode,
        },
        user: {
          id: user.id,
          fullName: user.full_name,
          email: user.email,
          role: user.role,
        },
        apiCredentials: {
          apiKey: merchant.api_key,
          apiSecret: merchant.api_secret,
        },
        token,
      }
    });

  } catch (error) {
    await trx.rollback();
    throw error;
  }
}));

// Login
router.post('/login', asyncHandler(async (req, res) => {
  const { error, value } = loginSchema.validate(req.body);
  if (error) {
    throw new ValidationError('Invalid login data', error.details);
  }

  const { email, password } = value;
  const db = getDatabase();

  // Check rate limiting
  const loginAttempts = await cache.incr(`login_attempts:${req.ip}`, 900); // 15 minutes
  if (loginAttempts > 5) {
    logAuthEvent(null, 'login_rate_limited', { email, ip: req.ip });
    return res.status(429).json({
      error: 'Too many login attempts. Please try again later.',
      code: 'RATE_LIMITED'
    });
  }

  // Find user
  const user = await db('merchant_users')
    .where('email', email)
    .where('active', true)
    .first();

  if (!user) {
    logAuthEvent(null, 'login_failed_user_not_found', { email, ip: req.ip });
    return res.status(401).json({
      error: 'Invalid email or password',
      code: 'INVALID_CREDENTIALS'
    });
  }

  // Verify password
  const isValidPassword = await verifyPassword(password, user.password_hash);
  if (!isValidPassword) {
    logAuthEvent(user.id, 'login_failed_invalid_password', { email, ip: req.ip });
    return res.status(401).json({
      error: 'Invalid email or password',
      code: 'INVALID_CREDENTIALS'
    });
  }

  // Get merchant details
  const merchant = await db('merchants')
    .where('id', user.merchant_id)
    .where('active', true)
    .first();

  if (!merchant) {
    logAuthEvent(user.id, 'login_failed_merchant_inactive', { email, ip: req.ip });
    return res.status(401).json({
      error: 'Merchant account is inactive',
      code: 'MERCHANT_INACTIVE'
    });
  }

  // Update last login
  await db('merchant_users')
    .where('id', user.id)
    .update({ last_login: new Date() });

  // Clear login attempts
  await cache.del(`login_attempts:${req.ip}`);

  // Generate JWT token
  const token = generateToken({
    userId: user.id,
    merchantId: merchant.id,
    role: user.role,
    type: 'user'
  });

  logAuthEvent(user.id, 'login_successful', { 
    merchantId: merchant.id, 
    ip: req.ip 
  });

  res.json({
    message: 'Login successful',
    data: {
      user: {
        id: user.id,
        fullName: user.full_name,
        email: user.email,
        role: user.role,
        lastLogin: user.last_login,
      },
      merchant: {
        id: merchant.id,
        businessName: merchant.business_name,
        businessEmail: merchant.business_email,
        kybStatus: merchant.kyb_status,
        sandboxMode: merchant.sandbox_mode,
        liveMode: merchant.live_mode,
      },
      token,
    }
  });
}));

// Logout
router.post('/logout', asyncHandler(async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  
  if (token) {
    await blacklistToken(token);
    logAuthEvent(req.user?.id, 'logout', { ip: req.ip });
  }

  res.json({
    message: 'Logged out successfully'
  });
}));

// Refresh token
router.post('/refresh', asyncHandler(async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  
  if (!token) {
    return res.status(401).json({
      error: 'Token required',
      code: 'NO_TOKEN'
    });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const db = getDatabase();

    // Verify user still exists and is active
    const user = await db('merchant_users')
      .where('id', decoded.userId)
      .where('active', true)
      .first();

    if (!user) {
      return res.status(401).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND'
      });
    }

    // Generate new token
    const newToken = generateToken({
      userId: user.id,
      merchantId: decoded.merchantId,
      role: user.role,
      type: 'user'
    });

    // Blacklist old token
    await blacklistToken(token);

    res.json({
      message: 'Token refreshed successfully',
      data: { token: newToken }
    });

  } catch (error) {
    return res.status(401).json({
      error: 'Invalid token',
      code: 'INVALID_TOKEN'
    });
  }
}));

// Forgot password
router.post('/forgot-password', asyncHandler(async (req, res) => {
  const { email } = req.body;
  
  if (!email) {
    throw new ValidationError('Email is required');
  }

  const db = getDatabase();
  const user = await db('merchant_users').where('email', email).first();

  if (!user) {
    // Don't reveal whether email exists or not
    return res.json({
      message: 'If the email exists, a password reset link has been sent.'
    });
  }

  // Generate reset token
  const resetToken = generateToken(
    { userId: user.id, type: 'password_reset' },
    '1h'
  );

  // Store reset token (in production, send via email)
  await cache.set(`password_reset:${user.id}`, resetToken, 3600);

  logAuthEvent(user.id, 'password_reset_requested', { 
    email, 
    ip: req.ip 
  });

  // In development, return the token (in production, send via email)
  if (process.env.NODE_ENV === 'development') {
    res.json({
      message: 'Password reset token generated',
      resetToken // Remove this in production
    });
  } else {
    res.json({
      message: 'If the email exists, a password reset link has been sent.'
    });
  }
}));

// Reset password
router.post('/reset-password', asyncHandler(async (req, res) => {
  const { token, newPassword } = req.body;

  if (!token || !newPassword) {
    throw new ValidationError('Token and new password are required');
  }

  if (newPassword.length < 8) {
    throw new ValidationError('Password must be at least 8 characters long');
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    if (decoded.type !== 'password_reset') {
      throw new Error('Invalid token type');
    }

    const db = getDatabase();
    const user = await db('merchant_users')
      .where('id', decoded.userId)
      .first();

    if (!user) {
      return res.status(400).json({
        error: 'Invalid or expired reset token',
        code: 'INVALID_TOKEN'
      });
    }

    // Check if token is still valid in cache
    const cachedToken = await cache.get(`password_reset:${user.id}`);
    if (cachedToken !== token) {
      return res.status(400).json({
        error: 'Invalid or expired reset token',
        code: 'INVALID_TOKEN'
      });
    }

    // Hash new password
    const passwordHash = await hashPassword(newPassword);

    // Update password
    await db('merchant_users')
      .where('id', user.id)
      .update({ password_hash: passwordHash });

    // Delete reset token
    await cache.del(`password_reset:${user.id}`);

    logAuthEvent(user.id, 'password_reset_completed', { ip: req.ip });

    res.json({
      message: 'Password reset successfully'
    });

  } catch (error) {
    return res.status(400).json({
      error: 'Invalid or expired reset token',
      code: 'INVALID_TOKEN'
    });
  }
}));

module.exports = router;