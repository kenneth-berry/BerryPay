const axios = require('axios');
const crypto = require('crypto');
const { logger } = require('../utils/logger');

class CardProcessor {
  constructor() {
    this.providers = {
      visa: {
        baseUrl: process.env.VISA_ENVIRONMENT === 'production' 
          ? 'https://api.visa.com' 
          : 'https://sandbox.api.visa.com',
        apiKey: process.env.VISA_API_KEY,
        apiSecret: process.env.VISA_API_SECRET,
      },
      mastercard: {
        baseUrl: process.env.MASTERCARD_ENVIRONMENT === 'production'
          ? 'https://api.mastercard.com'
          : 'https://sandbox.api.mastercard.com',
        apiKey: process.env.MASTERCARD_API_KEY,
        apiSecret: process.env.MASTERCARD_API_SECRET,
      }
    };
  }

  async processCardPayment(paymentDetails, transactionData) {
    const { cardNumber, expiryMonth, expiryYear, cvv, cardholderName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    try {
      // Determine card network
      const cardNetwork = this.getCardNetwork(cardNumber);
      
      // Validate card details
      this.validateCardDetails(paymentDetails);

      // Process payment based on card network
      switch (cardNetwork) {
        case 'visa':
          return await this.processVisaPayment(paymentDetails, transactionData);
        case 'mastercard':
          return await this.processMastercardPayment(paymentDetails, transactionData);
        default:
          throw new Error(`Unsupported card network: ${cardNetwork}`);
      }
    } catch (error) {
      logger.error('Card processing failed', {
        cardNetwork: this.getCardNetwork(cardNumber),
        amount,
        currency,
        error: error.message
      });
      throw error;
    }
  }

  async processVisaPayment(paymentDetails, transactionData) {
    const { cardNumber, expiryMonth, expiryYear, cvv, cardholderName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    // Encrypt sensitive card data
    const encryptedCardData = this.encryptCardData(paymentDetails);

    const paymentRequest = {
      amount: {
        value: Math.round(amount * 100), // Convert to cents
        currency: currency
      },
      card: {
        number: this.maskCardNumber(cardNumber),
        expiryMonth: expiryMonth,
        expiryYear: expiryYear,
        securityCode: cvv,
        cardholderName: cardholderName
      },
      merchantReference: reference,
      description: `Payment for ${reference}`,
      capture: true, // Auto-capture
      threeDSecure: {
        enabled: true,
        challengeIndicator: 'noPreference'
      }
    };

    const headers = {
      'Authorization': `Bearer ${await this.getVisaAccessToken()}`,
      'Content-Type': 'application/json',
      'X-Pay-Token': await this.generateVisaPayToken(paymentRequest)
    };

    const response = await axios.post(
      `${this.providers.visa.baseUrl}/visadirect/v1/payments`,
      paymentRequest,
      { headers }
    );

    if (response.data.status === 'SUCCESS') {
      return {
        status: 'completed',
        provider: 'visa',
        externalReference: response.data.transactionId,
        processedAt: new Date(),
        authCode: response.data.authorizationCode,
      };
    } else if (response.data.status === 'REQUIRES_3DS') {
      return {
        status: 'pending_3ds',
        provider: 'visa',
        externalReference: response.data.transactionId,
        redirectUrl: response.data.threeDSecureUrl,
        instructions: 'Complete 3D Secure authentication to proceed',
      };
    } else {
      throw new Error(response.data.message || 'Visa payment failed');
    }
  }

  async processMastercardPayment(paymentDetails, transactionData) {
    const { cardNumber, expiryMonth, expiryYear, cvv, cardholderName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    const paymentRequest = {
      amount: amount,
      currency: currency,
      sourceOfFunds: {
        provided: {
          card: {
            number: cardNumber,
            securityCode: cvv,
            expiry: {
              month: expiryMonth,
              year: expiryYear
            }
          }
        },
        type: 'CARD'
      },
      transactionReference: reference,
      order: {
        reference: reference,
        amount: amount,
        currency: currency
      }
    };

    const headers = {
      'Authorization': `Bearer ${await this.getMastercardAccessToken()}`,
      'Content-Type': 'application/json'
    };

    const response = await axios.post(
      `${this.providers.mastercard.baseUrl}/gateway/version/1/payments`,
      paymentRequest,
      { headers }
    );

    if (response.data.result === 'SUCCESS') {
      return {
        status: 'completed',
        provider: 'mastercard',
        externalReference: response.data.transaction.id,
        processedAt: new Date(),
        authCode: response.data.transaction.authorizationCode,
      };
    } else {
      throw new Error(response.data.error?.explanation || 'Mastercard payment failed');
    }
  }

  // Card validation methods
  validateCardDetails(paymentDetails) {
    const { cardNumber, expiryMonth, expiryYear, cvv } = paymentDetails;

    // Luhn algorithm for card number validation
    if (!this.isValidCardNumber(cardNumber)) {
      throw new Error('Invalid card number');
    }

    // Expiry date validation
    const currentDate = new Date();
    const expiryDate = new Date(parseInt(expiryYear), parseInt(expiryMonth) - 1);
    
    if (expiryDate < currentDate) {
      throw new Error('Card has expired');
    }

    // CVV validation
    if (!/^\d{3,4}$/.test(cvv)) {
      throw new Error('Invalid CVV');
    }

    return true;
  }

  isValidCardNumber(cardNumber) {
    // Remove spaces and non-digits
    const cleanNumber = cardNumber.replace(/\D/g, '');
    
    // Luhn algorithm
    let sum = 0;
    let isEven = false;
    
    for (let i = cleanNumber.length - 1; i >= 0; i--) {
      let digit = parseInt(cleanNumber[i]);
      
      if (isEven) {
        digit *= 2;
        if (digit > 9) {
          digit -= 9;
        }
      }
      
      sum += digit;
      isEven = !isEven;
    }
    
    return sum % 10 === 0;
  }

  getCardNetwork(cardNumber) {
    const cleanNumber = cardNumber.replace(/\D/g, '');
    const firstDigit = cleanNumber[0];
    const firstTwoDigits = cleanNumber.substring(0, 2);
    const firstFourDigits = cleanNumber.substring(0, 4);

    // Visa: starts with 4
    if (firstDigit === '4') {
      return 'visa';
    }

    // Mastercard: 5100-5599, 2221-2720
    if ((firstTwoDigits >= '51' && firstTwoDigits <= '55') ||
        (firstFourDigits >= '2221' && firstFourDigits <= '2720')) {
      return 'mastercard';
    }

    // American Express: starts with 34 or 37
    if (firstTwoDigits === '34' || firstTwoDigits === '37') {
      return 'amex';
    }

    // Discover: starts with 6
    if (firstDigit === '6') {
      return 'discover';
    }

    return 'unknown';
  }

  maskCardNumber(cardNumber) {
    const cleanNumber = cardNumber.replace(/\D/g, '');
    return cleanNumber.replace(/(\d{4})(\d{4})(\d{4})(\d{4})/, '$1****$4');
  }

  encryptCardData(paymentDetails) {
    const cardData = JSON.stringify({
      number: paymentDetails.cardNumber,
      cvv: paymentDetails.cvv,
      expiry: `${paymentDetails.expiryMonth}/${paymentDetails.expiryYear}`
    });

    const cipher = crypto.createCipher('aes-256-cbc', process.env.ENCRYPTION_KEY);
    let encrypted = cipher.update(cardData, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    
    return encrypted;
  }

  // Access token methods
  async getVisaAccessToken() {
    // In production, implement OAuth flow with Visa
    // For now, return mock token
    return 'visa_access_token_' + Date.now();
  }

  async getMastercardAccessToken() {
    // In production, implement OAuth flow with Mastercard
    // For now, return mock token
    return 'mastercard_access_token_' + Date.now();
  }

  async generateVisaPayToken(paymentRequest) {
    // Generate Visa Pay Token for secure transmission
    const payload = JSON.stringify(paymentRequest);
    const signature = crypto
      .createHmac('sha256', this.providers.visa.apiSecret)
      .update(payload)
      .digest('hex');
    
    return Buffer.from(JSON.stringify({ payload, signature })).toString('base64');
  }

  // 3D Secure handling
  async handle3DSecureCallback(transactionId, paRes) {
    // Handle 3D Secure authentication response
    try {
      const verificationRequest = {
        transactionId: transactionId,
        paRes: paRes
      };

      // Verify with card network
      const response = await this.verify3DSecure(verificationRequest);

      if (response.authenticated) {
        return {
          status: 'completed',
          processedAt: new Date(),
          authCode: response.authCode,
        };
      } else {
        return {
          status: 'failed',
          failureReason: '3D Secure authentication failed',
          processedAt: new Date(),
        };
      }
    } catch (error) {
      logger.error('3D Secure verification failed', { transactionId, error: error.message });
      throw error;
    }
  }

  async verify3DSecure(verificationRequest) {
    // Mock 3D Secure verification
    // In production, verify with actual card networks
    return {
      authenticated: true,
      authCode: 'AUTH' + Date.now(),
    };
  }

  // Refund processing
  async processRefund(originalTransaction, refundAmount) {
    const cardNetwork = this.getCardNetwork(originalTransaction.payment_details.cardNumber);

    switch (cardNetwork) {
      case 'visa':
        return await this.processVisaRefund(originalTransaction, refundAmount);
      case 'mastercard':
        return await this.processMastercardRefund(originalTransaction, refundAmount);
      default:
        throw new Error(`Refund not supported for card network: ${cardNetwork}`);
    }
  }

  async processVisaRefund(originalTransaction, refundAmount) {
    const refundRequest = {
      amount: {
        value: Math.round(refundAmount * 100),
        currency: originalTransaction.currency
      },
      originalTransactionId: originalTransaction.external_reference,
      reason: 'Merchant refund'
    };

    // Mock Visa refund API call
    return {
      status: 'completed',
      externalReference: 'RF' + Date.now(),
      processedAt: new Date(),
    };
  }

  async processMastercardRefund(originalTransaction, refundAmount) {
    const refundRequest = {
      amount: refundAmount,
      currency: originalTransaction.currency,
      originalTransactionId: originalTransaction.external_reference,
    };

    // Mock Mastercard refund API call
    return {
      status: 'completed',
      externalReference: 'RF' + Date.now(),
      processedAt: new Date(),
    };
  }
}

const processCardPayment = async (paymentDetails, transactionData) => {
  const processor = new CardProcessor();
  return processor.processCardPayment(paymentDetails, transactionData);
};

module.exports = {
  CardProcessor,
  processCardPayment,
};