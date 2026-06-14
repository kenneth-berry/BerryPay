const { logger } = require('../utils/logger');
const { cache } = require('../cache/redis');

class FraudDetectionService {
  constructor() {
    this.rules = [
      this.velocityCheck,
      this.amountAnomalyCheck,
      this.geolocationCheck,
      this.deviceFingerprintCheck,
      this.blacklistCheck,
      this.firstTimeCustomerCheck,
      this.unusualHoursCheck,
    ];
  }

  async assess(paymentData) {
    const {
      merchantId,
      amount,
      currency,
      paymentMethod,
      customer,
      paymentDetails,
      ip,
      userAgent,
    } = paymentData;

    let riskScore = 0;
    const triggeredRules = [];
    const ruleResults = [];

    // Run all fraud detection rules
    for (const rule of this.rules) {
      try {
        const result = await rule.call(this, paymentData);
        ruleResults.push(result);
        
        if (result.triggered) {
          riskScore += result.score;
          triggeredRules.push(result.rule);
        }
      } catch (error) {
        logger.error(`Fraud rule error: ${error.message}`, { rule: rule.name });
      }
    }

    // Determine action based on risk score
    let action = 'allow';
    if (riskScore >= 8) {
      action = 'block';
    } else if (riskScore >= 5) {
      action = 'flag';
    }

    // Store fraud assessment
    await this.storeFraudAssessment(paymentData, {
      riskScore,
      action,
      triggeredRules,
      ruleResults,
    });

    return {
      riskScore,
      action,
      triggeredRules,
      details: ruleResults,
    };
  }

  // Rule 1: Velocity check - multiple transactions from same customer/IP
  async velocityCheck(paymentData) {
    const { customer, ip, amount } = paymentData;
    const timeWindow = 3600; // 1 hour
    let score = 0;
    let triggered = false;

    // Check by email
    const emailCount = await cache.incr(`velocity:email:${customer.email}`, timeWindow);
    if (emailCount > 3) {
      score += 3;
      triggered = true;
    }

    // Check by IP
    const ipCount = await cache.incr(`velocity:ip:${ip}`, timeWindow);
    if (ipCount > 5) {
      score += 2;
      triggered = true;
    }

    // Check by phone
    const phoneCount = await cache.incr(`velocity:phone:${customer.phone}`, timeWindow);
    if (phoneCount > 3) {
      score += 3;
      triggered = true;
    }

    return {
      rule: 'velocity_check',
      triggered,
      score,
      details: {
        emailCount,
        ipCount,
        phoneCount,
      },
    };
  }

  // Rule 2: Amount anomaly check
  async amountAnomalyCheck(paymentData) {
    const { merchantId, amount, currency } = paymentData;
    let score = 0;
    let triggered = false;

    // Get merchant's average transaction amount (cached)
    const avgAmountKey = `avg_amount:${merchantId}:${currency}`;
    let avgAmount = await cache.get(avgAmountKey);

    if (!avgAmount) {
      // Calculate from database (simplified)
      avgAmount = 1000; // Default average
      await cache.set(avgAmountKey, avgAmount, 3600);
    }

    // Check if amount is significantly higher than average
    if (amount > avgAmount * 10) {
      score += 4;
      triggered = true;
    } else if (amount > avgAmount * 5) {
      score += 2;
      triggered = true;
    }

    // Very high amounts are always suspicious
    if (amount > 100000) { // 100k threshold
      score += 3;
      triggered = true;
    }

    return {
      rule: 'amount_anomaly',
      triggered,
      score,
      details: {
        amount,
        avgAmount,
        ratio: amount / avgAmount,
      },
    };
  }

  // Rule 3: Geolocation check
  async geolocationCheck(paymentData) {
    const { ip, merchantId } = paymentData;
    let score = 0;
    let triggered = false;

    // Get IP geolocation (simplified - in production use GeoIP service)
    const location = await this.getIPLocation(ip);
    
    // Check if IP is from high-risk country
    const highRiskCountries = ['CN', 'RU', 'NG', 'RO', 'IN']; // Example list
    if (highRiskCountries.includes(location.country)) {
      score += 2;
      triggered = true;
    }

    // Check if IP is from different country than merchant
    const merchantCountry = 'KE'; // Get from merchant data
    if (location.country !== merchantCountry) {
      score += 1;
      triggered = true;
    }

    // Check for VPN/Proxy usage
    if (location.isProxy || location.isVPN) {
      score += 3;
      triggered = true;
    }

    return {
      rule: 'geolocation_check',
      triggered,
      score,
      details: {
        ipCountry: location.country,
        merchantCountry,
        isProxy: location.isProxy,
        isVPN: location.isVPN,
      },
    };
  }

  // Rule 4: Device fingerprint check
  async deviceFingerprintCheck(paymentData) {
    const { userAgent, ip } = paymentData;
    let score = 0;
    let triggered = false;

    // Generate simple device fingerprint
    const deviceFingerprint = this.generateDeviceFingerprint(userAgent, ip);

    // Check if device has been used for multiple transactions recently
    const deviceUsage = await cache.incr(`device:${deviceFingerprint}`, 3600);
    if (deviceUsage > 10) {
      score += 2;
      triggered = true;
    }

    // Check for suspicious user agents
    const suspiciousPatterns = ['bot', 'crawler', 'script', 'automated'];
    if (suspiciousPatterns.some(pattern => userAgent.toLowerCase().includes(pattern))) {
      score += 4;
      triggered = true;
    }

    return {
      rule: 'device_fingerprint',
      triggered,
      score,
      details: {
        deviceFingerprint,
        deviceUsage,
        userAgent,
      },
    };
  }

  // Rule 5: Blacklist check
  async blacklistCheck(paymentData) {
    const { customer, ip, paymentDetails } = paymentData;
    let score = 0;
    let triggered = false;

    // Check email blacklist
    const emailBlacklisted = await cache.fraud.isBlacklisted(`email:${customer.email}`);
    if (emailBlacklisted) {
      score += 10; // Immediate block
      triggered = true;
    }

    // Check IP blacklist
    const ipBlacklisted = await cache.fraud.isBlacklisted(`ip:${ip}`);
    if (ipBlacklisted) {
      score += 8;
      triggered = true;
    }

    // Check phone blacklist
    const phoneBlacklisted = await cache.fraud.isBlacklisted(`phone:${customer.phone}`);
    if (phoneBlacklisted) {
      score += 10;
      triggered = true;
    }

    // Check card BIN if card payment
    if (paymentDetails && paymentDetails.cardNumber) {
      const bin = paymentDetails.cardNumber.substring(0, 6);
      const binBlacklisted = await cache.fraud.isBlacklisted(`bin:${bin}`);
      if (binBlacklisted) {
        score += 8;
        triggered = true;
      }
    }

    return {
      rule: 'blacklist_check',
      triggered,
      score,
      details: {
        emailBlacklisted,
        ipBlacklisted,
        phoneBlacklisted,
        binBlacklisted: paymentDetails?.cardNumber ? await cache.fraud.isBlacklisted(`bin:${paymentDetails.cardNumber.substring(0, 6)}`) : false,
      },
    };
  }

  // Rule 6: First-time customer check
  async firstTimeCustomerCheck(paymentData) {
    const { customer, merchantId, amount } = paymentData;
    let score = 0;
    let triggered = false;

    // Check if customer has transacted before
    const customerKey = `customer:${merchantId}:${customer.email}`;
    const isReturning = await cache.exists(customerKey);

    if (!isReturning) {
      // First-time customer with high amount
      if (amount > 10000) {
        score += 3;
        triggered = true;
      } else if (amount > 5000) {
        score += 1;
        triggered = true;
      }

      // Mark customer as seen
      await cache.set(customerKey, true, 86400 * 30); // 30 days
    }

    return {
      rule: 'first_time_customer',
      triggered,
      score,
      details: {
        isFirstTime: !isReturning,
        amount,
      },
    };
  }

  // Rule 7: Unusual hours check
  async unusualHoursCheck(paymentData) {
    const { amount } = paymentData;
    let score = 0;
    let triggered = false;

    const hour = new Date().getHours();
    
    // Transactions between 1 AM and 5 AM are suspicious
    if (hour >= 1 && hour <= 5) {
      if (amount > 10000) {
        score += 3;
        triggered = true;
      } else {
        score += 1;
        triggered = true;
      }
    }

    return {
      rule: 'unusual_hours',
      triggered,
      score,
      details: {
        hour,
        isUnusualHour: hour >= 1 && hour <= 5,
      },
    };
  }

  // Helper methods
  async getIPLocation(ip) {
    // In production, use a GeoIP service like MaxMind
    // For now, return mock data
    return {
      country: 'KE',
      city: 'Nairobi',
      isProxy: false,
      isVPN: false,
    };
  }

  generateDeviceFingerprint(userAgent, ip) {
    const crypto = require('crypto');
    return crypto
      .createHash('md5')
      .update(`${userAgent}:${ip}`)
      .digest('hex');
  }

  async storeFraudAssessment(paymentData, assessment) {
    // Store fraud assessment for analysis
    const assessmentData = {
      timestamp: new Date().toISOString(),
      merchantId: paymentData.merchantId,
      amount: paymentData.amount,
      currency: paymentData.currency,
      paymentMethod: paymentData.paymentMethod,
      customerEmail: paymentData.customer.email,
      ip: paymentData.ip,
      assessment,
    };

    // Store in cache for quick access
    await cache.set(
      `fraud_assessment:${Date.now()}:${paymentData.merchantId}`,
      assessmentData,
      3600
    );
  }

  // Blacklist management
  async addToBlacklist(type, value, reason) {
    await cache.fraud.blacklist(`${type}:${value}`, reason);
    logger.warn('Added to blacklist', { type, value, reason });
  }

  async removeFromBlacklist(type, value) {
    await cache.del(`blacklist:${type}:${value}`);
    logger.info('Removed from blacklist', { type, value });
  }
}

const fraudDetection = new FraudDetectionService();

module.exports = { fraudDetection };