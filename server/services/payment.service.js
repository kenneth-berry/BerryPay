const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const moment = require('moment');
const axios = require('axios');
const winston = require('winston');

class PaymentService {
    constructor() {
        this.logger = winston.createLogger({
            level: 'info',
            format: winston.format.json(),
            transports: [
                new winston.transports.Console(),
                new winston.transports.File({ filename: 'logs/payment.log' })
            ]
        });

        // Supported payment methods
        this.paymentMethods = {
            CARD: {
                providers: ['visa', 'mastercard', 'amex', 'unionpay', 'discover'],
                features: ['3ds', 'tokenization', 'recurring', 'saved_cards']
            },
            MOBILE_MONEY: {
                providers: ['mpesa', 'airtel_money', 'mtn_money', 'orange_money', 'tigo_pesa'],
                features: ['stk_push', 'ussd', 'offline_mode']
            },
            DIGITAL_WALLET: {
                providers: ['apple_pay', 'google_pay', 'samsung_pay', 'paypal', 'amazon_pay'],
                features: ['biometric_auth', 'one_click', 'tokenization']
            },
            BANK_TRANSFER: {
                providers: ['ach', 'sepa', 'rtgs', 'swift', 'faster_payments', 'instant_eft'],
                features: ['open_banking', 'account_verification', 'instant_transfer']
            },
            QR_CODE: {
                providers: ['dynamic_qr', 'static_qr', 'push_payment'],
                features: ['offline_capable', 'merchant_presented', 'consumer_presented']
            },
            BNPL: {
                providers: ['klarna', 'afterpay', 'affirm', 'sezzle', 'zip'],
                features: ['installments', 'credit_check', 'merchant_protection']
            }
        };

        // Currency support
        this.supportedCurrencies = [
            'USD', 'EUR', 'GBP', 'KES', 'UGX', 'TZS', 'NGN', 'GHS', 'ZAR',
            'JPY', 'AUD', 'CAD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK',
            'HUF', 'BGN', 'RON', 'HRK', 'RSD', 'BAM', 'MKD', 'ALL', 'ISK'
        ];

        // Payment routing engine
        this.routingEngine = new PaymentRoutingEngine();
        
        // Fraud detection
        this.fraudEngine = require('./fraud.service');
    }

    async processPayment(paymentRequest) {
        const startTime = Date.now();
        const transactionId = uuidv4();

        try {
            this.logger.info(`Processing payment ${transactionId}`, {
                amount: paymentRequest.amount,
                currency: paymentRequest.currency,
                method: paymentRequest.paymentMethod,
                merchantId: paymentRequest.merchantId
            });

            // 1. Validate payment request
            const validation = await this.validatePaymentRequest(paymentRequest);
            if (!validation.isValid) {
                throw new Error(`Payment validation failed: ${validation.errors.join(', ')}`);
            }

            // 2. Fraud screening
            const fraudCheck = await this.fraudEngine.screenPayment({
                ...paymentRequest,
                transactionId,
                timestamp: new Date().toISOString()
            });

            if (fraudCheck.risk === 'HIGH') {
                throw new Error('Payment blocked due to high fraud risk');
            }

            if (fraudCheck.risk === 'MEDIUM') {
                // Require additional authentication
                paymentRequest.requiresStrongAuth = true;
            }

            // 3. Route payment to optimal processor
            const route = await this.routingEngine.selectOptimalRoute(paymentRequest);
            
            // 4. Process payment through selected route
            const paymentResult = await this.executePayment(paymentRequest, route, transactionId);

            // 5. Handle 3D Secure if required
            if (paymentResult.requires3DS) {
                return await this.handle3DSecure(paymentResult, transactionId);
            }

            // 6. Tokenize payment method if requested
            if (paymentRequest.savePaymentMethod) {
                paymentResult.token = await this.tokenizePaymentMethod(paymentRequest);
            }

            // 7. Log successful payment
            const processingTime = Date.now() - startTime;
            this.logger.info(`Payment processed successfully`, {
                transactionId,
                processingTime,
                route: route.provider,
                amount: paymentRequest.amount,
                currency: paymentRequest.currency
            });

            return {
                success: true,
                transactionId,
                status: paymentResult.status,
                amount: paymentRequest.amount,
                currency: paymentRequest.currency,
                processingTime,
                route: route.provider,
                fraudScore: fraudCheck.score,
                ...paymentResult
            };

        } catch (error) {
            const processingTime = Date.now() - startTime;
            this.logger.error(`Payment processing failed`, {
                transactionId,
                error: error.message,
                processingTime,
                amount: paymentRequest.amount,
                currency: paymentRequest.currency
            });

            return {
                success: false,
                transactionId,
                error: error.message,
                processingTime,
                timestamp: new Date().toISOString()
            };
        }
    }

    async validatePaymentRequest(request) {
        const errors = [];

        // Required fields
        if (!request.amount || request.amount <= 0) {
            errors.push('Invalid amount');
        }

        if (!request.currency || !this.supportedCurrencies.includes(request.currency)) {
            errors.push('Unsupported currency');
        }

        if (!request.paymentMethod) {
            errors.push('Payment method required');
        }

        if (!request.merchantId) {
            errors.push('Merchant ID required');
        }

        // Payment method specific validation
        if (request.paymentMethod === 'CARD') {
            if (!this.validateCard(request.card)) {
                errors.push('Invalid card details');
            }
        }

        if (request.paymentMethod === 'MOBILE_MONEY') {
            if (!this.validateMobileMoney(request.mobileMoney)) {
                errors.push('Invalid mobile money details');
            }
        }

        // Amount limits
        const limits = await this.getPaymentLimits(request.merchantId, request.paymentMethod);
        if (request.amount < limits.min || request.amount > limits.max) {
            errors.push(`Amount outside allowed limits (${limits.min} - ${limits.max})`);
        }

        return {
            isValid: errors.length === 0,
            errors
        };
    }

    validateCard(card) {
        if (!card || !card.number || !card.expiryMonth || !card.expiryYear || !card.cvv) {
            return false;
        }

        // Luhn algorithm check
        const luhn = require('luhn');
        if (!luhn.validate(card.number)) {
            return false;
        }

        // Expiry date check
        const now = moment();
        const expiry = moment(`${card.expiryYear}-${card.expiryMonth}`, 'YYYY-MM');
        if (expiry.isBefore(now)) {
            return false;
        }

        return true;
    }

    validateMobileMoney(mobileMoney) {
        if (!mobileMoney || !mobileMoney.phoneNumber || !mobileMoney.provider) {
            return false;
        }

        // Phone number format validation
        const phoneRegex = /^\+[1-9]\d{1,14}$/;
        if (!phoneRegex.test(mobileMoney.phoneNumber)) {
            return false;
        }

        return true;
    }

    async executePayment(request, route, transactionId) {
        // Simulate payment processing based on method
        switch (request.paymentMethod) {
            case 'CARD':
                return await this.processCardPayment(request, route, transactionId);
            case 'MOBILE_MONEY':
                return await this.processMobileMoneyPayment(request, route, transactionId);
            case 'DIGITAL_WALLET':
                return await this.processDigitalWalletPayment(request, route, transactionId);
            case 'BANK_TRANSFER':
                return await this.processBankTransferPayment(request, route, transactionId);
            case 'QR_CODE':
                return await this.processQRPayment(request, route, transactionId);
            case 'BNPL':
                return await this.processBNPLPayment(request, route, transactionId);
            default:
                throw new Error('Unsupported payment method');
        }
    }

    async processCardPayment(request, route, transactionId) {
        // Simulate card processing with high success rate
        const successRate = 0.92;
        const random = Math.random();

        if (random > successRate) {
            throw new Error('Card declined by issuer');
        }

        // Check if 3DS is required
        const requires3DS = request.amount > 30 || request.card.requiresAuth;

        return {
            status: requires3DS ? 'requires_authentication' : 'succeeded',
            requires3DS,
            authorizationCode: this.generateAuthCode(),
            processorTransactionId: `${route.provider}_${Date.now()}`,
            networkTransactionId: `net_${Date.now()}`,
            processingFee: this.calculateProcessingFee(request.amount, 'CARD')
        };
    }

    async processMobileMoneyPayment(request, route, transactionId) {
        // Mobile money typically has high success rates in supported regions
        const successRate = 0.95;
        const random = Math.random();

        if (random > successRate) {
            throw new Error('Mobile money payment failed');
        }

        // Simulate STK push for M-Pesa
        if (request.mobileMoney.provider === 'mpesa') {
            return {
                status: 'pending',
                checkoutRequestId: `ws_CO_${Date.now()}`,
                merchantRequestId: `${transactionId}_req`,
                responseCode: '0',
                responseDescription: 'Success. Request accepted for processing',
                customerMessage: 'Please check your phone and enter your M-Pesa PIN',
                processingFee: this.calculateProcessingFee(request.amount, 'MOBILE_MONEY')
            };
        }

        return {
            status: 'succeeded',
            processorTransactionId: `${route.provider}_${Date.now()}`,
            processingFee: this.calculateProcessingFee(request.amount, 'MOBILE_MONEY')
        };
    }

    async processDigitalWalletPayment(request, route, transactionId) {
        // Digital wallets typically have very high success rates
        const successRate = 0.97;
        const random = Math.random();

        if (random > successRate) {
            throw new Error('Digital wallet payment failed');
        }

        return {
            status: 'succeeded',
            processorTransactionId: `${route.provider}_${Date.now()}`,
            walletTransactionId: `wallet_${Date.now()}`,
            processingFee: this.calculateProcessingFee(request.amount, 'DIGITAL_WALLET')
        };
    }

    async processBankTransferPayment(request, route, transactionId) {
        // Bank transfers vary by type
        const successRate = request.bankTransfer.type === 'instant' ? 0.98 : 0.99;
        const random = Math.random();

        if (random > successRate) {
            throw new Error('Bank transfer failed');
        }

        const isInstant = request.bankTransfer.type === 'instant';
        
        return {
            status: isInstant ? 'succeeded' : 'pending',
            processorTransactionId: `${route.provider}_${Date.now()}`,
            bankReference: `BR${Date.now()}`,
            expectedSettlement: isInstant ? 'immediate' : '1-3 business days',
            processingFee: this.calculateProcessingFee(request.amount, 'BANK_TRANSFER')
        };
    }

    async processQRPayment(request, route, transactionId) {
        return {
            status: 'pending',
            qrCode: await this.generateQRCode(request, transactionId),
            qrExpiry: moment().add(15, 'minutes').toISOString(),
            processingFee: this.calculateProcessingFee(request.amount, 'QR_CODE')
        };
    }

    async processBNPLPayment(request, route, transactionId) {
        // BNPL requires credit check
        const creditApproved = Math.random() > 0.15; // 85% approval rate

        if (!creditApproved) {
            throw new Error('BNPL credit check failed');
        }

        return {
            status: 'succeeded',
            installmentPlan: {
                numberOfInstallments: request.bnpl.installments || 4,
                installmentAmount: request.amount / (request.bnpl.installments || 4),
                firstPaymentDate: moment().add(30, 'days').toISOString(),
                frequency: request.bnpl.frequency || 'monthly'
            },
            processorTransactionId: `${route.provider}_${Date.now()}`,
            processingFee: this.calculateProcessingFee(request.amount, 'BNPL')
        };
    }

    async handle3DSecure(paymentResult, transactionId) {
        // Generate 3DS challenge
        return {
            ...paymentResult,
            status: 'requires_authentication',
            nextAction: {
                type: 'redirect_to_url',
                redirectUrl: `https://3ds.berrypay.com/challenge/${transactionId}`,
                returnUrl: paymentResult.returnUrl || 'https://merchant.com/payment/return'
            },
            clientSecret: `pi_${transactionId}_secret_${this.generateSecret()}`
        };
    }

    async tokenizePaymentMethod(request) {
        // Generate secure token for payment method
        const tokenData = {
            type: request.paymentMethod,
            merchantId: request.merchantId,
            created: Date.now()
        };

        if (request.paymentMethod === 'CARD') {
            tokenData.last4 = request.card.number.slice(-4);
            tokenData.brand = this.detectCardBrand(request.card.number);
            tokenData.expiryMonth = request.card.expiryMonth;
            tokenData.expiryYear = request.card.expiryYear;
        }

        const token = `tok_${uuidv4().replace(/-/g, '')}`;
        
        // Store token securely (in production, use encrypted storage)
        // await this.storeToken(token, tokenData);

        return token;
    }

    calculateProcessingFee(amount, paymentMethod) {
        const feeStructure = {
            CARD: { percentage: 0.029, fixed: 0.30 },
            MOBILE_MONEY: { percentage: 0.015, fixed: 0.10 },
            DIGITAL_WALLET: { percentage: 0.025, fixed: 0.25 },
            BANK_TRANSFER: { percentage: 0.008, fixed: 0.50 },
            QR_CODE: { percentage: 0.012, fixed: 0.05 },
            BNPL: { percentage: 0.035, fixed: 0.00 }
        };

        const fee = feeStructure[paymentMethod] || feeStructure.CARD;
        return (amount * fee.percentage) + fee.fixed;
    }

    async getPaymentLimits(merchantId, paymentMethod) {
        // In production, fetch from database based on merchant tier
        const defaultLimits = {
            CARD: { min: 1, max: 1000000 },
            MOBILE_MONEY: { min: 1, max: 70000 },
            DIGITAL_WALLET: { min: 1, max: 500000 },
            BANK_TRANSFER: { min: 10, max: 10000000 },
            QR_CODE: { min: 1, max: 100000 },
            BNPL: { min: 50, max: 50000 }
        };

        return defaultLimits[paymentMethod] || defaultLimits.CARD;
    }

    generateAuthCode() {
        return Math.random().toString(36).substring(2, 8).toUpperCase();
    }

    generateSecret() {
        return crypto.randomBytes(16).toString('hex');
    }

    async generateQRCode(request, transactionId) {
        const QRCode = require('qrcode');
        
        const qrData = {
            version: '01',
            method: '12',
            merchantId: request.merchantId,
            transactionId,
            amount: request.amount,
            currency: request.currency,
            description: request.description || 'Payment'
        };

        const qrString = JSON.stringify(qrData);
        return await QRCode.toDataURL(qrString);
    }

    detectCardBrand(cardNumber) {
        const firstDigit = cardNumber.charAt(0);
        const firstTwoDigits = cardNumber.substring(0, 2);
        const firstFourDigits = cardNumber.substring(0, 4);

        if (firstDigit === '4') return 'visa';
        if (['51', '52', '53', '54', '55'].includes(firstTwoDigits)) return 'mastercard';
        if (['34', '37'].includes(firstTwoDigits)) return 'amex';
        if (firstFourDigits === '6011') return 'discover';
        if (firstTwoDigits === '62') return 'unionpay';
        
        return 'unknown';
    }

    // Subscription and recurring payments
    async createSubscription(subscriptionRequest) {
        const subscriptionId = `sub_${uuidv4().replace(/-/g, '')}`;
        
        return {
            id: subscriptionId,
            status: 'active',
            plan: subscriptionRequest.plan,
            customer: subscriptionRequest.customer,
            nextBillingDate: moment().add(1, subscriptionRequest.interval).toISOString(),
            created: new Date().toISOString()
        };
    }

    // Refunds and disputes
    async processRefund(refundRequest) {
        const refundId = `re_${uuidv4().replace(/-/g, '')}`;
        
        // Simulate refund processing
        const successRate = 0.98;
        const success = Math.random() < successRate;

        if (!success) {
            throw new Error('Refund processing failed');
        }

        return {
            id: refundId,
            amount: refundRequest.amount,
            currency: refundRequest.currency,
            status: 'succeeded',
            reason: refundRequest.reason,
            created: new Date().toISOString(),
            expectedArrival: moment().add(5, 'days').toISOString()
        };
    }
}

// Payment routing engine for optimal processing
class PaymentRoutingEngine {
    constructor() {
        this.routes = {
            CARD: [
                { provider: 'stripe', successRate: 0.94, cost: 0.029, regions: ['US', 'EU'] },
                { provider: 'adyen', successRate: 0.92, cost: 0.028, regions: ['EU', 'APAC'] },
                { provider: 'paystack', successRate: 0.89, cost: 0.025, regions: ['AF'] },
                { provider: 'flutterwave', successRate: 0.87, cost: 0.024, regions: ['AF'] }
            ],
            MOBILE_MONEY: [
                { provider: 'flutterwave', successRate: 0.95, cost: 0.015, regions: ['AF'] },
                { provider: 'paystack', successRate: 0.93, cost: 0.016, regions: ['AF'] },
                { provider: 'cellulant', successRate: 0.91, cost: 0.018, regions: ['AF'] }
            ]
        };
    }

    async selectOptimalRoute(paymentRequest) {
        const availableRoutes = this.routes[paymentRequest.paymentMethod] || [];
        
        if (availableRoutes.length === 0) {
            throw new Error('No available payment routes');
        }

        // Score routes based on success rate, cost, and regional support
        const scoredRoutes = availableRoutes.map(route => {
            let score = route.successRate * 0.6; // 60% weight on success rate
            score += (1 - route.cost / 0.05) * 0.3; // 30% weight on cost (lower is better)
            score += this.getRegionalScore(route, paymentRequest) * 0.1; // 10% weight on regional support
            
            return { ...route, score };
        });

        // Return the highest scoring route
        return scoredRoutes.sort((a, b) => b.score - a.score)[0];
    }

    getRegionalScore(route, paymentRequest) {
        // Simplified regional scoring
        const merchantRegion = paymentRequest.merchantRegion || 'US';
        return route.regions.includes(merchantRegion) ? 1 : 0.5;
    }
}

module.exports = new PaymentService();