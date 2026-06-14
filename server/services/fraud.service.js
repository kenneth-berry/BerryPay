const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const moment = require('moment');
const DeviceDetector = require('device-detector-js');
const geoip = require('geoip-lite');
const UAParser = require('ua-parser-js');
const winston = require('winston');

class FraudDetectionService {
    constructor() {
        this.logger = winston.createLogger({
            level: 'info',
            format: winston.format.json(),
            transports: [
                new winston.transports.Console(),
                new winston.transports.File({ filename: 'logs/fraud.log' })
            ]
        });

        this.deviceDetector = new DeviceDetector();
        this.riskThresholds = {
            LOW: 0.3,
            MEDIUM: 0.6,
            HIGH: 0.8
        };

        // Machine learning model weights (simplified)
        this.mlModel = {
            velocityWeight: 0.25,
            geolocationWeight: 0.20,
            deviceWeight: 0.15,
            behaviorWeight: 0.15,
            amountWeight: 0.10,
            timeWeight: 0.10,
            networkWeight: 0.05
        };

        // Blacklists and whitelists
        this.blacklistedIPs = new Set();
        this.blacklistedCards = new Set();
        this.whitelistedMerchants = new Set();
        
        // Velocity tracking
        this.velocityTracking = new Map();
        
        // Device fingerprinting
        this.deviceFingerprints = new Map();
    }

    async screenPayment(paymentData) {
        const screeningId = uuidv4();
        const startTime = Date.now();

        try {
            this.logger.info(`Starting fraud screening`, {
                screeningId,
                transactionId: paymentData.transactionId,
                amount: paymentData.amount,
                merchantId: paymentData.merchantId
            });

            // Extract and enrich payment data
            const enrichedData = await this.enrichPaymentData(paymentData);

            // Run parallel fraud checks
            const checks = await Promise.all([
                this.checkVelocity(enrichedData),
                this.checkGeolocation(enrichedData),
                this.checkDevice(enrichedData),
                this.checkBehavior(enrichedData),
                this.checkAmount(enrichedData),
                this.checkTiming(enrichedData),
                this.checkNetwork(enrichedData),
                this.checkBlacklists(enrichedData),
                this.checkCardValidation(enrichedData),
                this.checkMerchantRisk(enrichedData)
            ]);

            // Calculate composite risk score
            const riskScore = this.calculateRiskScore(checks, enrichedData);
            const riskLevel = this.determineRiskLevel(riskScore);

            // Generate fraud insights
            const insights = this.generateFraudInsights(checks, enrichedData);

            // Apply business rules
            const businessRuleResult = await this.applyBusinessRules(enrichedData, riskScore);

            // Log fraud screening result
            const processingTime = Date.now() - startTime;
            this.logger.info(`Fraud screening completed`, {
                screeningId,
                transactionId: paymentData.transactionId,
                riskScore,
                riskLevel,
                processingTime,
                recommendation: businessRuleResult.action
            });

            // Store screening result for learning
            await this.storeScreeningResult({
                screeningId,
                transactionId: paymentData.transactionId,
                riskScore,
                riskLevel,
                checks,
                insights,
                recommendation: businessRuleResult.action,
                timestamp: new Date().toISOString()
            });

            return {
                screeningId,
                risk: riskLevel,
                score: riskScore,
                recommendation: businessRuleResult.action,
                reason: businessRuleResult.reason,
                insights,
                processingTime,
                timestamp: new Date().toISOString()
            };

        } catch (error) {
            this.logger.error(`Fraud screening failed`, {
                screeningId,
                error: error.message,
                transactionId: paymentData.transactionId
            });

            // Fail open with medium risk in case of screening failure
            return {
                screeningId,
                risk: 'MEDIUM',
                score: 0.5,
                recommendation: 'REVIEW',
                reason: 'Fraud screening system error',
                error: error.message,
                timestamp: new Date().toISOString()
            };
        }
    }

    async enrichPaymentData(paymentData) {
        const enriched = { ...paymentData };

        // IP geolocation
        if (paymentData.customerIP) {
            const geo = geoip.lookup(paymentData.customerIP);
            enriched.geolocation = geo;
        }

        // User agent parsing
        if (paymentData.userAgent) {
            const parser = new UAParser(paymentData.userAgent);
            enriched.deviceInfo = {
                browser: parser.getBrowser(),
                device: parser.getDevice(),
                os: parser.getOS(),
                engine: parser.getEngine()
            };

            // Device detection
            const deviceResult = this.deviceDetector.parse(paymentData.userAgent);
            enriched.detectedDevice = deviceResult;
        }

        // Device fingerprinting
        if (paymentData.deviceFingerprint) {
            enriched.deviceFingerprint = await this.analyzeDeviceFingerprint(paymentData.deviceFingerprint);
        }

        // Time analysis
        enriched.timeAnalysis = {
            hour: moment(paymentData.timestamp).hour(),
            dayOfWeek: moment(paymentData.timestamp).day(),
            isWeekend: moment(paymentData.timestamp).day() >= 5,
            isBusinessHours: this.isBusinessHours(paymentData.timestamp)
        };

        return enriched;
    }

    async checkVelocity(data) {
        const checks = [];
        const customerId = data.customerId || data.customerEmail || data.customerIP;

        if (customerId) {
            // Check transaction velocity
            const txnVelocity = await this.getTransactionVelocity(customerId);
            checks.push({
                type: 'transaction_velocity',
                risk: txnVelocity.count > 5 ? 0.8 : txnVelocity.count > 3 ? 0.5 : 0.1,
                details: { count: txnVelocity.count, period: '1h' }
            });

            // Check amount velocity
            const amountVelocity = await this.getAmountVelocity(customerId);
            checks.push({
                type: 'amount_velocity',
                risk: amountVelocity.total > 10000 ? 0.9 : amountVelocity.total > 5000 ? 0.6 : 0.2,
                details: { total: amountVelocity.total, period: '1h' }
            });
        }

        if (data.card) {
            // Check card velocity
            const cardHash = this.hashCard(data.card.number);
            const cardVelocity = await this.getCardVelocity(cardHash);
            checks.push({
                type: 'card_velocity',
                risk: cardVelocity.count > 3 ? 0.9 : cardVelocity.count > 1 ? 0.4 : 0.1,
                details: { count: cardVelocity.count, period: '1h' }
            });
        }

        return {
            category: 'velocity',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk))
        };
    }

    async checkGeolocation(data) {
        const checks = [];

        if (data.geolocation) {
            // Check high-risk countries
            const highRiskCountries = ['CN', 'RU', 'KP', 'IR'];
            const isHighRiskCountry = highRiskCountries.includes(data.geolocation.country);
            
            checks.push({
                type: 'country_risk',
                risk: isHighRiskCountry ? 0.8 : 0.1,
                details: { country: data.geolocation.country }
            });

            // Check for proxy/VPN usage
            const isProxy = await this.checkProxyUsage(data.customerIP);
            checks.push({
                type: 'proxy_usage',
                risk: isProxy ? 0.7 : 0.1,
                details: { isProxy }
            });

            // Geographic velocity (impossible travel)
            if (data.customerId) {
                const lastLocation = await this.getLastCustomerLocation(data.customerId);
                if (lastLocation) {
                    const distance = this.calculateDistance(
                        lastLocation.lat, lastLocation.lon,
                        data.geolocation.ll[0], data.geolocation.ll[1]
                    );
                    const timeDiff = moment(data.timestamp).diff(lastLocation.timestamp, 'hours');
                    const speed = distance / Math.max(timeDiff, 0.1); // km/h

                    checks.push({
                        type: 'impossible_travel',
                        risk: speed > 1000 ? 0.9 : speed > 500 ? 0.6 : 0.1,
                        details: { distance, timeDiff, speed }
                    });
                }
            }
        }

        return {
            category: 'geolocation',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkDevice(data) {
        const checks = [];

        if (data.deviceInfo) {
            // Check for suspicious browsers
            const suspiciousBrowsers = ['phantomjs', 'headless'];
            const isSuspiciousBrowser = suspiciousBrowsers.some(browser => 
                data.deviceInfo.browser.name?.toLowerCase().includes(browser)
            );

            checks.push({
                type: 'suspicious_browser',
                risk: isSuspiciousBrowser ? 0.8 : 0.1,
                details: { browser: data.deviceInfo.browser.name }
            });

            // Check device consistency
            if (data.deviceFingerprint) {
                const deviceConsistency = await this.checkDeviceConsistency(
                    data.deviceInfo, 
                    data.deviceFingerprint
                );
                checks.push({
                    type: 'device_consistency',
                    risk: deviceConsistency.isConsistent ? 0.1 : 0.6,
                    details: deviceConsistency
                });
            }
        }

        // Check for device fingerprint reuse
        if (data.deviceFingerprint) {
            const fingerprintReuse = await this.checkFingerprintReuse(data.deviceFingerprint.hash);
            checks.push({
                type: 'fingerprint_reuse',
                risk: fingerprintReuse.count > 5 ? 0.8 : fingerprintReuse.count > 2 ? 0.5 : 0.1,
                details: { reuseCount: fingerprintReuse.count }
            });
        }

        return {
            category: 'device',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkBehavior(data) {
        const checks = [];

        // Check typing patterns (if available)
        if (data.typingPattern) {
            const behaviorAnalysis = await this.analyzeBehaviorPattern(data.typingPattern);
            checks.push({
                type: 'typing_behavior',
                risk: behaviorAnalysis.anomalyScore > 0.7 ? 0.6 : 0.2,
                details: behaviorAnalysis
            });
        }

        // Check session behavior
        if (data.sessionData) {
            const sessionRisk = this.analyzeSessionBehavior(data.sessionData);
            checks.push({
                type: 'session_behavior',
                risk: sessionRisk.score,
                details: sessionRisk
            });
        }

        // Check for bot-like behavior
        if (data.pageLoadTime && data.formFillTime) {
            const isBotLike = data.formFillTime < 2000 || data.pageLoadTime < 100;
            checks.push({
                type: 'bot_behavior',
                risk: isBotLike ? 0.7 : 0.1,
                details: { pageLoadTime: data.pageLoadTime, formFillTime: data.formFillTime }
            });
        }

        return {
            category: 'behavior',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkAmount(data) {
        const checks = [];

        // Check unusual amounts
        const roundAmount = data.amount % 1 === 0 && data.amount % 10 === 0;
        const isSmallAmount = data.amount < 1;
        const isLargeAmount = data.amount > 10000;

        checks.push({
            type: 'amount_pattern',
            risk: (roundAmount && data.amount > 1000) ? 0.4 : isSmallAmount ? 0.6 : isLargeAmount ? 0.7 : 0.1,
            details: { amount: data.amount, isRound: roundAmount, isSmall: isSmallAmount, isLarge: isLargeAmount }
        });

        // Check against merchant's typical amounts
        if (data.merchantId) {
            const merchantProfile = await this.getMerchantAmountProfile(data.merchantId);
            const zScore = Math.abs((data.amount - merchantProfile.mean) / merchantProfile.stdDev);
            
            checks.push({
                type: 'amount_deviation',
                risk: zScore > 3 ? 0.6 : zScore > 2 ? 0.3 : 0.1,
                details: { zScore, merchantMean: merchantProfile.mean }
            });
        }

        return {
            category: 'amount',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkTiming(data) {
        const checks = [];
        const hour = moment(data.timestamp).hour();

        // Check unusual hours
        const isUnusualHour = hour < 6 || hour > 23;
        checks.push({
            type: 'unusual_hour',
            risk: isUnusualHour ? 0.4 : 0.1,
            details: { hour, isUnusual: isUnusualHour }
        });

        // Check time zone consistency
        if (data.geolocation && data.customerTimezone) {
            const expectedTimezone = this.getTimezoneFromLocation(data.geolocation);
            const timezoneMatch = expectedTimezone === data.customerTimezone;
            
            checks.push({
                type: 'timezone_consistency',
                risk: timezoneMatch ? 0.1 : 0.5,
                details: { expected: expectedTimezone, actual: data.customerTimezone }
            });
        }

        return {
            category: 'timing',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkNetwork(data) {
        const checks = [];

        if (data.customerIP) {
            // Check for Tor usage
            const isTor = await this.checkTorUsage(data.customerIP);
            checks.push({
                type: 'tor_usage',
                risk: isTor ? 0.9 : 0.1,
                details: { isTor }
            });

            // Check IP reputation
            const ipReputation = await this.getIPReputation(data.customerIP);
            checks.push({
                type: 'ip_reputation',
                risk: ipReputation.risk,
                details: ipReputation
            });

            // Check for hosting provider IPs
            const isHostingIP = await this.checkHostingProvider(data.customerIP);
            checks.push({
                type: 'hosting_ip',
                risk: isHostingIP ? 0.6 : 0.1,
                details: { isHostingIP }
            });
        }

        return {
            category: 'network',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkBlacklists(data) {
        const checks = [];

        // Check IP blacklist
        if (data.customerIP && this.blacklistedIPs.has(data.customerIP)) {
            checks.push({
                type: 'blacklisted_ip',
                risk: 0.95,
                details: { ip: data.customerIP }
            });
        }

        // Check card blacklist
        if (data.card) {
            const cardHash = this.hashCard(data.card.number);
            if (this.blacklistedCards.has(cardHash)) {
                checks.push({
                    type: 'blacklisted_card',
                    risk: 0.95,
                    details: { cardHash }
                });
            }
        }

        // Check email blacklist
        if (data.customerEmail) {
            const isBlacklistedEmail = await this.checkEmailBlacklist(data.customerEmail);
            if (isBlacklistedEmail) {
                checks.push({
                    type: 'blacklisted_email',
                    risk: 0.9,
                    details: { email: data.customerEmail }
                });
            }
        }

        return {
            category: 'blacklists',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkCardValidation(data) {
        const checks = [];

        if (data.card) {
            // BIN analysis
            const binData = await this.getBINData(data.card.number.substring(0, 6));
            
            // Check for prepaid cards
            if (binData.type === 'prepaid') {
                checks.push({
                    type: 'prepaid_card',
                    risk: 0.4,
                    details: { cardType: 'prepaid' }
                });
            }

            // Check for corporate cards on consumer transactions
            if (binData.type === 'corporate' && data.transactionType === 'consumer') {
                checks.push({
                    type: 'card_type_mismatch',
                    risk: 0.3,
                    details: { cardType: 'corporate', transactionType: 'consumer' }
                });
            }

            // Check country mismatch
            if (data.geolocation && binData.country !== data.geolocation.country) {
                checks.push({
                    type: 'card_country_mismatch',
                    risk: 0.5,
                    details: { cardCountry: binData.country, customerCountry: data.geolocation.country }
                });
            }
        }

        return {
            category: 'card_validation',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    async checkMerchantRisk(data) {
        const checks = [];

        if (data.merchantId) {
            const merchantProfile = await this.getMerchantRiskProfile(data.merchantId);
            
            checks.push({
                type: 'merchant_risk',
                risk: merchantProfile.riskScore,
                details: {
                    category: merchantProfile.category,
                    chargebackRate: merchantProfile.chargebackRate,
                    riskScore: merchantProfile.riskScore
                }
            });

            // Check if merchant is whitelisted
            if (this.whitelistedMerchants.has(data.merchantId)) {
                checks.push({
                    type: 'whitelisted_merchant',
                    risk: 0.05, // Very low risk for whitelisted merchants
                    details: { isWhitelisted: true }
                });
            }
        }

        return {
            category: 'merchant_risk',
            checks,
            maxRisk: Math.max(...checks.map(c => c.risk), 0)
        };
    }

    calculateRiskScore(checkResults, data) {
        let totalScore = 0;

        // Apply ML model weights
        checkResults.forEach(result => {
            const weight = this.mlModel[`${result.category}Weight`] || 0.1;
            totalScore += result.maxRisk * weight;
        });

        // Apply additional business logic
        if (data.merchantId && this.whitelistedMerchants.has(data.merchantId)) {
            totalScore *= 0.5; // Reduce risk for whitelisted merchants
        }

        if (data.amount < 10) {
            totalScore *= 0.8; // Lower risk for small amounts
        }

        // Ensure score is between 0 and 1
        return Math.min(Math.max(totalScore, 0), 1);
    }

    determineRiskLevel(score) {
        if (score >= this.riskThresholds.HIGH) return 'HIGH';
        if (score >= this.riskThresholds.MEDIUM) return 'MEDIUM';
        return 'LOW';
    }

    generateFraudInsights(checkResults, data) {
        const insights = [];

        checkResults.forEach(result => {
            result.checks.forEach(check => {
                if (check.risk > 0.5) {
                    insights.push({
                        type: check.type,
                        risk: check.risk,
                        message: this.getInsightMessage(check),
                        recommendation: this.getRecommendation(check)
                    });
                }
            });
        });

        return insights.sort((a, b) => b.risk - a.risk);
    }

    async applyBusinessRules(data, riskScore) {
        // High-risk transactions
        if (riskScore >= this.riskThresholds.HIGH) {
            return {
                action: 'BLOCK',
                reason: 'High fraud risk detected'
            };
        }

        // Medium-risk transactions
        if (riskScore >= this.riskThresholds.MEDIUM) {
            // Additional checks for medium risk
            if (data.amount > 1000) {
                return {
                    action: 'CHALLENGE',
                    reason: 'Additional authentication required for high-value transaction'
                };
            }

            return {
                action: 'REVIEW',
                reason: 'Manual review required for medium risk transaction'
            };
        }

        // Low-risk transactions
        return {
            action: 'APPROVE',
            reason: 'Low fraud risk'
        };
    }

    // Helper methods
    hashCard(cardNumber) {
        return crypto.createHash('sha256').update(cardNumber).digest('hex');
    }

    async getTransactionVelocity(customerId) {
        // Simulate velocity check
        const key = `velocity:txn:${customerId}`;
        const stored = this.velocityTracking.get(key) || { count: 0, timestamp: Date.now() };
        
        // Reset if older than 1 hour
        if (Date.now() - stored.timestamp > 3600000) {
            stored.count = 0;
            stored.timestamp = Date.now();
        }
        
        stored.count++;
        this.velocityTracking.set(key, stored);
        
        return { count: stored.count, period: '1h' };
    }

    async getAmountVelocity(customerId) {
        // Simulate amount velocity check
        const key = `velocity:amount:${customerId}`;
        const stored = this.velocityTracking.get(key) || { total: 0, timestamp: Date.now() };
        
        if (Date.now() - stored.timestamp > 3600000) {
            stored.total = 0;
            stored.timestamp = Date.now();
        }
        
        return { total: stored.total, period: '1h' };
    }

    async getCardVelocity(cardHash) {
        const key = `velocity:card:${cardHash}`;
        const stored = this.velocityTracking.get(key) || { count: 0, timestamp: Date.now() };
        
        if (Date.now() - stored.timestamp > 3600000) {
            stored.count = 0;
            stored.timestamp = Date.now();
        }
        
        stored.count++;
        this.velocityTracking.set(key, stored);
        
        return { count: stored.count, period: '1h' };
    }

    calculateDistance(lat1, lon1, lat2, lon2) {
        const R = 6371; // Earth's radius in km
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
                Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                Math.sin(dLon/2) * Math.sin(dLon/2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        return R * c;
    }

    getInsightMessage(check) {
        const messages = {
            transaction_velocity: 'High transaction frequency detected',
            amount_velocity: 'Large cumulative transaction amount',
            card_velocity: 'Card used frequently in short period',
            country_risk: 'Transaction from high-risk country',
            proxy_usage: 'VPN/Proxy usage detected',
            impossible_travel: 'Impossible travel pattern detected',
            suspicious_browser: 'Suspicious browser or automation detected',
            device_consistency: 'Device information inconsistency',
            fingerprint_reuse: 'Device fingerprint reused across accounts',
            typing_behavior: 'Abnormal typing pattern detected',
            session_behavior: 'Suspicious session behavior',
            bot_behavior: 'Bot-like behavior detected',
            amount_pattern: 'Unusual transaction amount pattern',
            amount_deviation: 'Amount significantly different from merchant average',
            unusual_hour: 'Transaction at unusual hour',
            timezone_consistency: 'Timezone inconsistency detected',
            tor_usage: 'Tor network usage detected',
            ip_reputation: 'IP address with poor reputation',
            hosting_ip: 'Transaction from hosting provider IP',
            blacklisted_ip: 'IP address is blacklisted',
            blacklisted_card: 'Card is blacklisted',
            blacklisted_email: 'Email address is blacklisted',
            prepaid_card: 'Prepaid card usage',
            card_type_mismatch: 'Card type doesn\'t match transaction type',
            card_country_mismatch: 'Card and customer country mismatch',
            merchant_risk: 'Merchant has elevated risk profile'
        };

        return messages[check.type] || 'Fraud indicator detected';
    }

    getRecommendation(check) {
        const highRiskTypes = ['blacklisted_ip', 'blacklisted_card', 'tor_usage', 'impossible_travel'];
        const challengeTypes = ['card_country_mismatch', 'amount_deviation', 'unusual_hour'];
        
        if (highRiskTypes.includes(check.type) || check.risk > 0.8) {
            return 'Block transaction';
        } else if (challengeTypes.includes(check.type) || check.risk > 0.5) {
            return 'Require additional authentication';
        } else {
            return 'Monitor closely';
        }
    }

    // Mock implementations for external services
    async checkProxyUsage(ip) {
        // Mock proxy detection
        return Math.random() < 0.05; // 5% chance of proxy
    }

    async checkTorUsage(ip) {
        // Mock Tor detection
        return Math.random() < 0.01; // 1% chance of Tor
    }

    async getIPReputation(ip) {
        // Mock IP reputation service
        const risk = Math.random() * 0.3; // Most IPs have low risk
        return {
            risk,
            category: risk > 0.2 ? 'suspicious' : 'clean',
            confidence: 0.9
        };
    }

    async checkHostingProvider(ip) {
        // Mock hosting provider check
        return Math.random() < 0.02; // 2% chance of hosting IP
    }

    async getBINData(bin) {
        // Mock BIN database lookup
        return {
            type: Math.random() < 0.1 ? 'prepaid' : Math.random() < 0.05 ? 'corporate' : 'consumer',
            country: 'US',
            bank: 'Example Bank'
        };
    }

    async getMerchantRiskProfile(merchantId) {
        // Mock merchant risk profile
        return {
            category: 'low_risk',
            chargebackRate: 0.01,
            riskScore: Math.random() * 0.3
        };
    }

    async storeScreeningResult(result) {
        // In production, store in database for ML training
        this.logger.info('Fraud screening result stored', result);
    }

    isBusinessHours(timestamp) {
        const hour = moment(timestamp).hour();
        return hour >= 9 && hour <= 17;
    }
}

module.exports = new FraudDetectionService();