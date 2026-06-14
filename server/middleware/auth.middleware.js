const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

// Security middleware
const securityMiddleware = (req, res, next) => {
    // Add security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');

    // Generate request ID for tracking
    req.requestId = crypto.randomUUID();
    res.setHeader('X-Request-ID', req.requestId);

    // Add PCI DSS compliance headers
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    
    next();
};

// API Key authentication middleware
const apiKeyAuth = (req, res, next) => {
    const apiKey = req.headers['x-api-key'] || req.query.api_key;

    if (!apiKey) {
        return res.status(401).json({
            error: 'API key required',
            message: 'Please provide a valid API key in the X-API-Key header'
        });
    }

    // Validate API key format
    if (!apiKey.startsWith('pk_') && !apiKey.startsWith('sk_')) {
        return res.status(401).json({
            error: 'Invalid API key format',
            message: 'API key must start with pk_ (publishable) or sk_ (secret)'
        });
    }

    // Mock API key validation (in production, validate against database)
    req.apiKey = {
        key: apiKey,
        type: apiKey.startsWith('pk_') ? 'publishable' : 'secret',
        merchantId: 'merchant_' + crypto.createHash('md5').update(apiKey).digest('hex').substring(0, 8)
    };

    next();
};

// JWT authentication middleware
const jwtAuth = (req, res, next) => {
    const token = req.headers.authorization?.replace('Bearer ', '');

    if (!token) {
        return res.status(401).json({
            error: 'Authentication required',
            message: 'Please provide a valid JWT token'
        });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'berrypay-secret-key');
        req.user = decoded;
        next();
    } catch (error) {
        return res.status(401).json({
            error: 'Invalid token',
            message: 'The provided token is invalid or expired'
        });
    }
};

// Role-based access control
const requireRole = (roles) => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                error: 'Authentication required',
                message: 'Please authenticate first'
            });
        }

        if (!roles.includes(req.user.role)) {
            return res.status(403).json({
                error: 'Insufficient permissions',
                message: `Required role: ${roles.join(' or ')}`
            });
        }

        next();
    };
};

// Payment-specific rate limiting
const paymentRateLimit = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: (req) => {
        // Different limits based on API key type
        if (req.apiKey?.type === 'secret') {
            return 300; // Higher limit for server-side calls
        }
        return 60; // Lower limit for client-side calls
    },
    keyGenerator: (req) => {
        return req.apiKey?.merchantId || req.ip;
    },
    message: {
        error: 'Rate limit exceeded',
        message: 'Too many payment requests. Please try again later.',
        retryAfter: 60
    }
});

// Idempotency middleware
const idempotencyMiddleware = (req, res, next) => {
    const idempotencyKey = req.headers['x-idempotency-key'];

    if (req.method === 'POST' && !idempotencyKey) {
        return res.status(400).json({
            error: 'Idempotency key required',
            message: 'Please provide an X-Idempotency-Key header for POST requests'
        });
    }

    if (idempotencyKey) {
        // In production, check if this key was already used
        // For now, just attach it to the request
        req.idempotencyKey = idempotencyKey;
    }

    next();
};

// Request validation middleware
const validateRequest = (schema) => {
    return (req, res, next) => {
        const { error } = schema.validate(req.body);
        
        if (error) {
            return res.status(400).json({
                error: 'Validation failed',
                message: error.details[0].message,
                details: error.details
            });
        }

        next();
    };
};

// PCI DSS compliance middleware
const pciComplianceMiddleware = (req, res, next) => {
    // Mask sensitive data in logs
    if (req.body.card && req.body.card.number) {
        req.maskedBody = {
            ...req.body,
            card: {
                ...req.body.card,
                number: req.body.card.number.replace(/\d(?=\d{4})/g, '*'),
                cvv: '***'
            }
        };
    }

    // Ensure HTTPS in production
    if (process.env.NODE_ENV === 'production' && !req.secure) {
        return res.status(400).json({
            error: 'HTTPS required',
            message: 'All payment requests must use HTTPS'
        });
    }

    next();
};

// Webhook signature verification
const verifyWebhookSignature = (req, res, next) => {
    const signature = req.headers['x-berrypay-signature'];
    const timestamp = req.headers['x-berrypay-timestamp'];

    if (!signature || !timestamp) {
        return res.status(400).json({
            error: 'Missing webhook signature',
            message: 'Webhook signature and timestamp headers are required'
        });
    }

    // Verify timestamp is recent (within 5 minutes)
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - parseInt(timestamp)) > 300) {
        return res.status(400).json({
            error: 'Invalid timestamp',
            message: 'Webhook timestamp is too old'
        });
    }

    // Verify signature
    const payload = JSON.stringify(req.body);
    const expectedSignature = crypto
        .createHmac('sha256', process.env.WEBHOOK_SECRET || 'webhook-secret')
        .update(timestamp + payload)
        .digest('hex');

    if (signature !== expectedSignature) {
        return res.status(400).json({
            error: 'Invalid signature',
            message: 'Webhook signature verification failed'
        });
    }

    next();
};

// Error handling middleware
const errorHandler = (err, req, res, next) => {
    // Log error
    console.error('Error:', {
        error: err.message,
        stack: err.stack,
        requestId: req.requestId,
        url: req.url,
        method: req.method
    });

    // Don't leak error details in production
    const isDevelopment = process.env.NODE_ENV !== 'production';

    res.status(err.status || 500).json({
        error: 'Internal Server Error',
        message: isDevelopment ? err.message : 'Something went wrong',
        requestId: req.requestId,
        ...(isDevelopment && { stack: err.stack })
    });
};

module.exports = {
    securityMiddleware,
    apiKeyAuth,
    jwtAuth,
    requireRole,
    paymentRateLimit,
    idempotencyMiddleware,
    validateRequest,
    pciComplianceMiddleware,
    verifyWebhookSignature,
    errorHandler
};