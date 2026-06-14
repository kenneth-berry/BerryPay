const securityMiddleware = require('./auth.middleware').securityMiddleware;
const validationMiddleware = (req, res, next) => {
    // Basic validation middleware
    if (req.method === 'POST' && req.body) {
        // Validate required fields based on endpoint
        if (req.path.includes('/payment-intents')) {
            if (!req.body.amount || !req.body.currency || !req.body.paymentMethod) {
                return res.status(400).json({
                    error: 'Validation failed',
                    message: 'Missing required fields: amount, currency, paymentMethod'
                });
            }
        }
    }
    next();
};

const rateLimitMiddleware = require('./auth.middleware').paymentRateLimit;

module.exports = {
    securityMiddleware,
    validationMiddleware,
    rateLimitMiddleware
};