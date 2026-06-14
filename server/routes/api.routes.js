const express = require('express');
const { v4: uuidv4 } = require('uuid');
const moment = require('moment');
const Joi = require('joi');

const paymentService = require('../services/payment.service');
const fraudService = require('../services/fraud.service');
const { 
    apiKeyAuth, 
    paymentRateLimit, 
    idempotencyMiddleware, 
    validateRequest, 
    pciComplianceMiddleware 
} = require('../middleware/auth.middleware');

const router = express.Router();

// Apply common middleware
router.use(apiKeyAuth);
router.use(pciComplianceMiddleware);

// Validation schemas
const paymentIntentSchema = Joi.object({
    amount: Joi.number().positive().required(),
    currency: Joi.string().length(3).uppercase().required(),
    paymentMethod: Joi.string().valid('CARD', 'MOBILE_MONEY', 'DIGITAL_WALLET', 'BANK_TRANSFER', 'QR_CODE', 'BNPL').required(),
    description: Joi.string().optional(),
    customerId: Joi.string().optional(),
    customerEmail: Joi.string().email().optional(),
    metadata: Joi.object().optional(),
    savePaymentMethod: Joi.boolean().default(false),
    card: Joi.when('paymentMethod', {
        is: 'CARD',
        then: Joi.object({
            number: Joi.string().creditCard().required(),
            expiryMonth: Joi.number().min(1).max(12).required(),
            expiryYear: Joi.number().min(new Date().getFullYear()).required(),
            cvv: Joi.string().length(3).required(),
            holderName: Joi.string().required()
        }).required(),
        otherwise: Joi.forbidden()
    }),
    mobileMoney: Joi.when('paymentMethod', {
        is: 'MOBILE_MONEY',
        then: Joi.object({
            phoneNumber: Joi.string().required(),
            provider: Joi.string().valid('mpesa', 'airtel_money', 'mtn_money', 'orange_money', 'tigo_pesa').required()
        }).required(),
        otherwise: Joi.forbidden()
    }),
    digitalWallet: Joi.when('paymentMethod', {
        is: 'DIGITAL_WALLET',
        then: Joi.object({
            provider: Joi.string().valid('apple_pay', 'google_pay', 'samsung_pay', 'paypal', 'amazon_pay').required(),
            token: Joi.string().required()
        }).required(),
        otherwise: Joi.forbidden()
    }),
    bankTransfer: Joi.when('paymentMethod', {
        is: 'BANK_TRANSFER',
        then: Joi.object({
            type: Joi.string().valid('ach', 'sepa', 'rtgs', 'swift', 'faster_payments', 'instant_eft').required(),
            accountNumber: Joi.string().required(),
            routingNumber: Joi.string().optional(),
            iban: Joi.string().optional()
        }).required(),
        otherwise: Joi.forbidden()
    }),
    bnpl: Joi.when('paymentMethod', {
        is: 'BNPL',
        then: Joi.object({
            provider: Joi.string().valid('klarna', 'afterpay', 'affirm', 'sezzle', 'zip').required(),
            installments: Joi.number().valid(3, 4, 6, 12).default(4),
            frequency: Joi.string().valid('weekly', 'biweekly', 'monthly').default('monthly')
        }).required(),
        otherwise: Joi.forbidden()
    })
});

const refundSchema = Joi.object({
    paymentIntentId: Joi.string().required(),
    amount: Joi.number().positive().optional(),
    reason: Joi.string().valid('duplicate', 'fraudulent', 'requested_by_customer', 'expired_uncaptured').optional(),
    metadata: Joi.object().optional()
});

const subscriptionSchema = Joi.object({
    customerId: Joi.string().required(),
    planId: Joi.string().required(),
    paymentMethodId: Joi.string().required(),
    trialPeriodDays: Joi.number().min(0).optional(),
    metadata: Joi.object().optional()
});

// Payment Intents API
router.post('/payment-intents', 
    paymentRateLimit,
    idempotencyMiddleware,
    validateRequest(paymentIntentSchema),
    async (req, res) => {
        try {
            const paymentIntent = {
                id: `pi_${uuidv4().replace(/-/g, '')}`,
                merchantId: req.apiKey.merchantId,
                ...req.body,
                status: 'requires_payment_method',
                created: new Date().toISOString(),
                clientSecret: `pi_${uuidv4().replace(/-/g, '')}_secret_${Date.now()}`
            };

            res.json({
                success: true,
                data: paymentIntent
            });

        } catch (error) {
            res.status(500).json({
                success: false,
                error: 'Payment intent creation failed',
                message: error.message
            });
        }
    }
);

router.post('/payment-intents/:id/confirm',
    paymentRateLimit,
    async (req, res) => {
        try {
            const { id } = req.params;
            const paymentData = {
                ...req.body,
                merchantId: req.apiKey.merchantId,
                transactionId: id,
                customerIP: req.ip,
                userAgent: req.get('User-Agent'),
                timestamp: new Date().toISOString()
            };

            // Process payment
            const result = await paymentService.processPayment(paymentData);

            if (result.success) {
                res.json({
                    success: true,
                    data: {
                        id,
                        status: result.status,
                        amount: result.amount,
                        currency: result.currency,
                        processingTime: result.processingTime,
                        fraudScore: result.fraudScore,
                        nextAction: result.nextAction,
                        charges: {
                            data: [{
                                id: `ch_${uuidv4().replace(/-/g, '')}`,
                                amount: result.amount,
                                currency: result.currency,
                                status: result.status,
                                created: new Date().toISOString()
                            }]
                        }
                    }
                });
            } else {
                res.status(400).json({
                    success: false,
                    error: 'Payment failed',
                    message: result.error,
                    processingTime: result.processingTime
                });
            }

        } catch (error) {
            res.status(500).json({
                success: false,
                error: 'Payment processing failed',
                message: error.message
            });
        }
    }
);

router.get('/payment-intents/:id', async (req, res) => {
    try {
        const { id } = req.params;
        
        // Mock payment intent retrieval
        const paymentIntent = {
            id,
            status: 'succeeded',
            amount: 1000,
            currency: 'USD',
            created: new Date().toISOString(),
            charges: {
                data: [{
                    id: `ch_${id.replace('pi_', 'ch_')}`,
                    amount: 1000,
                    currency: 'USD',
                    status: 'succeeded'
                }]
            }
        };

        res.json({
            success: true,
            data: paymentIntent
        });

    } catch (error) {
        res.status(404).json({
            success: false,
            error: 'Payment intent not found',
            message: error.message
        });
    }
});

// Payment Methods API
router.post('/payment-methods', async (req, res) => {
    try {
        const paymentMethod = {
            id: `pm_${uuidv4().replace(/-/g, '')}`,
            type: req.body.type,
            card: req.body.card ? {
                brand: req.body.card.brand,
                last4: req.body.card.number.slice(-4),
                expMonth: req.body.card.expiryMonth,
                expYear: req.body.card.expiryYear
            } : undefined,
            created: new Date().toISOString()
        };

        res.json({
            success: true,
            data: paymentMethod
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Payment method creation failed',
            message: error.message
        });
    }
});

// Customers API
router.post('/customers', async (req, res) => {
    try {
        const customer = {
            id: `cus_${uuidv4().replace(/-/g, '')}`,
            email: req.body.email,
            name: req.body.name,
            phone: req.body.phone,
            created: new Date().toISOString(),
            metadata: req.body.metadata || {}
        };

        res.json({
            success: true,
            data: customer
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Customer creation failed',
            message: error.message
        });
    }
});

router.get('/customers/:id', async (req, res) => {
    try {
        const { id } = req.params;
        
        const customer = {
            id,
            email: 'customer@example.com',
            name: 'John Doe',
            created: new Date().toISOString(),
            paymentMethods: []
        };

        res.json({
            success: true,
            data: customer
        });

    } catch (error) {
        res.status(404).json({
            success: false,
            error: 'Customer not found',
            message: error.message
        });
    }
});

// Refunds API
router.post('/refunds',
    validateRequest(refundSchema),
    async (req, res) => {
        try {
            const result = await paymentService.processRefund(req.body);

            res.json({
                success: true,
                data: result
            });

        } catch (error) {
            res.status(400).json({
                success: false,
                error: 'Refund failed',
                message: error.message
            });
        }
    }
);

// Subscriptions API
router.post('/subscriptions',
    validateRequest(subscriptionSchema),
    async (req, res) => {
        try {
            const subscription = await paymentService.createSubscription(req.body);

            res.json({
                success: true,
                data: subscription
            });

        } catch (error) {
            res.status(400).json({
                success: false,
                error: 'Subscription creation failed',
                message: error.message
            });
        }
    }
);

router.get('/subscriptions/:id', async (req, res) => {
    try {
        const { id } = req.params;
        
        const subscription = {
            id,
            status: 'active',
            currentPeriodStart: moment().startOf('month').toISOString(),
            currentPeriodEnd: moment().endOf('month').toISOString(),
            created: moment().subtract(1, 'month').toISOString()
        };

        res.json({
            success: true,
            data: subscription
        });

    } catch (error) {
        res.status(404).json({
            success: false,
            error: 'Subscription not found',
            message: error.message
        });
    }
});

// Plans API
router.post('/plans', async (req, res) => {
    try {
        const plan = {
            id: `plan_${uuidv4().replace(/-/g, '')}`,
            amount: req.body.amount,
            currency: req.body.currency,
            interval: req.body.interval,
            intervalCount: req.body.intervalCount || 1,
            name: req.body.name,
            created: new Date().toISOString()
        };

        res.json({
            success: true,
            data: plan
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Plan creation failed',
            message: error.message
        });
    }
});

// Charges API (for compatibility)
router.post('/charges', async (req, res) => {
    try {
        // Convert charge request to payment intent format
        const paymentData = {
            amount: req.body.amount,
            currency: req.body.currency,
            paymentMethod: 'CARD',
            card: req.body.source,
            description: req.body.description,
            merchantId: req.apiKey.merchantId,
            customerIP: req.ip,
            userAgent: req.get('User-Agent'),
            timestamp: new Date().toISOString()
        };

        const result = await paymentService.processPayment(paymentData);

        if (result.success) {
            res.json({
                success: true,
                data: {
                    id: `ch_${uuidv4().replace(/-/g, '')}`,
                    amount: result.amount,
                    currency: result.currency,
                    status: result.status,
                    created: new Date().toISOString(),
                    source: {
                        id: `card_${uuidv4().replace(/-/g, '')}`,
                        brand: 'visa',
                        last4: req.body.source.number.slice(-4)
                    }
                }
            });
        } else {
            res.status(400).json({
                success: false,
                error: 'Charge failed',
                message: result.error
            });
        }

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Charge processing failed',
            message: error.message
        });
    }
});

// Balance API
router.get('/balance', async (req, res) => {
    try {
        const balance = {
            available: [
                { amount: 125450, currency: 'usd' },
                { amount: 89760, currency: 'eur' },
                { amount: 45230, currency: 'kes' }
            ],
            pending: [
                { amount: 12340, currency: 'usd' },
                { amount: 8900, currency: 'eur' }
            ],
            livemode: process.env.NODE_ENV === 'production'
        };

        res.json({
            success: true,
            data: balance
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Balance retrieval failed',
            message: error.message
        });
    }
});

// Payouts API
router.post('/payouts', async (req, res) => {
    try {
        const payout = {
            id: `po_${uuidv4().replace(/-/g, '')}`,
            amount: req.body.amount,
            currency: req.body.currency,
            status: 'pending',
            arrivalDate: moment().add(1, 'day').toISOString(),
            method: req.body.method || 'standard',
            created: new Date().toISOString()
        };

        res.json({
            success: true,
            data: payout
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Payout creation failed',
            message: error.message
        });
    }
});

// Disputes API
router.get('/disputes', async (req, res) => {
    try {
        const disputes = {
            data: [
                {
                    id: `dp_${uuidv4().replace(/-/g, '')}`,
                    amount: 5000,
                    currency: 'usd',
                    reason: 'fraudulent',
                    status: 'needs_response',
                    created: moment().subtract(2, 'days').toISOString()
                }
            ],
            hasMore: false
        };

        res.json({
            success: true,
            data: disputes
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Disputes retrieval failed',
            message: error.message
        });
    }
});

// Events API (for webhooks)
router.get('/events', async (req, res) => {
    try {
        const events = {
            data: [
                {
                    id: `evt_${uuidv4().replace(/-/g, '')}`,
                    type: 'payment_intent.succeeded',
                    created: new Date().toISOString(),
                    data: {
                        object: {
                            id: `pi_${uuidv4().replace(/-/g, '')}`,
                            status: 'succeeded',
                            amount: 2000,
                            currency: 'usd'
                        }
                    }
                }
            ],
            hasMore: false
        };

        res.json({
            success: true,
            data: events
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Events retrieval failed',
            message: error.message
        });
    }
});

// Analytics and Reporting
router.get('/analytics/overview', async (req, res) => {
    try {
        const { period = '30d' } = req.query;
        
        const analytics = {
            period,
            totalVolume: 1250000,
            totalTransactions: 1547,
            averageTransactionValue: 807.88,
            successRate: 94.2,
            topCountries: [
                { country: 'US', volume: 450000, percentage: 36 },
                { country: 'UK', volume: 320000, percentage: 25.6 },
                { country: 'KE', volume: 180000, percentage: 14.4 }
            ],
            paymentMethods: [
                { method: 'CARD', volume: 875000, percentage: 70 },
                { method: 'MOBILE_MONEY', volume: 250000, percentage: 20 },
                { method: 'DIGITAL_WALLET', volume: 125000, percentage: 10 }
            ]
        };

        res.json({
            success: true,
            data: analytics
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: 'Analytics retrieval failed',
            message: error.message
        });
    }
});

module.exports = router;