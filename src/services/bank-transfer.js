const axios = require('axios');
const { logger } = require('../utils/logger');

class BankTransferProcessor {
  constructor() {
    this.providers = {
      kcb: {
        baseUrl: process.env.KCB_ENVIRONMENT === 'production' 
          ? 'https://api.kcbgroup.com' 
          : 'https://sandbox.kcbgroup.com',
        apiKey: process.env.KCB_API_KEY,
        apiSecret: process.env.KCB_API_SECRET,
      },
      equity: {
        baseUrl: process.env.EQUITY_ENVIRONMENT === 'production'
          ? 'https://api.equitybank.co.ke'
          : 'https://sandbox.equitybank.co.ke',
        apiKey: process.env.EQUITY_API_KEY,
        apiSecret: process.env.EQUITY_API_SECRET,
      },
      cooperative: {
        baseUrl: process.env.COOP_ENVIRONMENT === 'production'
          ? 'https://api.co-opbank.co.ke'
          : 'https://sandbox.co-opbank.co.ke',
        apiKey: process.env.COOP_API_KEY,
        apiSecret: process.env.COOP_API_SECRET,
      }
    };

    this.bankCodes = {
      '01': 'kcb',
      '68': 'equity',
      '11': 'cooperative',
      '02': 'standard_chartered',
      '03': 'barclays',
      '07': 'diamond_trust',
      '12': 'national_bank',
      '18': 'middle_east_bank',
      '25': 'credit_bank',
      '31': 'chase_bank',
    };
  }

  async processBankTransfer(paymentDetails, transactionData) {
    const { bankCode, accountNumber, accountName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    try {
      // Validate bank details
      this.validateBankDetails(paymentDetails);

      // Get bank provider
      const bankProvider = this.bankCodes[bankCode];
      if (!bankProvider) {
        throw new Error(`Unsupported bank code: ${bankCode}`);
      }

      // Process based on bank
      switch (bankProvider) {
        case 'kcb':
          return await this.processKCBTransfer(paymentDetails, transactionData);
        case 'equity':
          return await this.processEquityTransfer(paymentDetails, transactionData);
        case 'cooperative':
          return await this.processCooperativeTransfer(paymentDetails, transactionData);
        default:
          return await this.processGenericBankTransfer(paymentDetails, transactionData);
      }
    } catch (error) {
      logger.error('Bank transfer processing failed', {
        bankCode,
        accountNumber: this.maskAccountNumber(accountNumber),
        amount,
        currency,
        error: error.message
      });
      throw error;
    }
  }

  async processKCBTransfer(paymentDetails, transactionData) {
    const { accountNumber, accountName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    const transferRequest = {
      amount: amount,
      currency: currency,
      beneficiary: {
        accountNumber: accountNumber,
        accountName: accountName,
        bankCode: '01'
      },
      reference: reference,
      description: `Payment for ${reference}`,
      initiationMethod: 'API'
    };

    const headers = {
      'Authorization': `Bearer ${await this.getKCBAccessToken()}`,
      'Content-Type': 'application/json',
      'X-API-Key': this.providers.kcb.apiKey
    };

    const response = await axios.post(
      `${this.providers.kcb.baseUrl}/v1/payments/transfers`,
      transferRequest,
      { headers }
    );

    if (response.data.status === 'SUCCESS') {
      return {
        status: 'processing',
        provider: 'kcb',
        externalReference: response.data.transactionId,
        instructions: `Bank transfer initiated. Reference: ${response.data.transactionId}. Processing time: 1-2 business days.`,
      };
    } else {
      throw new Error(response.data.message || 'KCB transfer failed');
    }
  }

  async processEquityTransfer(paymentDetails, transactionData) {
    const { accountNumber, accountName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    const transferRequest = {
      Amount: amount,
      Currency: currency,
      DebitAccount: process.env.EQUITY_MERCHANT_ACCOUNT,
      CreditAccount: accountNumber,
      CreditAccountName: accountName,
      TransactionReference: reference,
      Narration: `Payment for ${reference}`,
      CallbackUrl: `${process.env.EQUITY_CALLBACK_URL}/${reference}`
    };

    const headers = {
      'Authorization': `Bearer ${await this.getEquityAccessToken()}`,
      'Content-Type': 'application/json'
    };

    const response = await axios.post(
      `${this.providers.equity.baseUrl}/v1/payments/account-to-account`,
      transferRequest,
      { headers }
    );

    if (response.data.ResponseCode === '0') {
      return {
        status: 'processing',
        provider: 'equity',
        externalReference: response.data.TransactionID,
        instructions: `Bank transfer initiated to Equity Bank. Reference: ${response.data.TransactionID}. Processing time: Real-time to 24 hours.`,
      };
    } else {
      throw new Error(response.data.ResponseDescription || 'Equity transfer failed');
    }
  }

  async processCooperativeTransfer(paymentDetails, transactionData) {
    const { accountNumber, accountName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    const transferRequest = {
      amount: amount,
      currency: currency,
      sourceAccount: process.env.COOP_MERCHANT_ACCOUNT,
      destinationAccount: accountNumber,
      destinationAccountName: accountName,
      transactionRef: reference,
      description: `Payment for ${reference}`
    };

    const headers = {
      'Authorization': `Api-Key ${this.providers.cooperative.apiKey}`,
      'Content-Type': 'application/json'
    };

    const response = await axios.post(
      `${this.providers.cooperative.baseUrl}/api/v1/transfers/account`,
      transferRequest,
      { headers }
    );

    if (response.data.success) {
      return {
        status: 'processing',
        provider: 'cooperative',
        externalReference: response.data.data.transactionId,
        instructions: `Bank transfer initiated to Co-operative Bank. Reference: ${response.data.data.transactionId}. Processing time: Real-time.`,
      };
    } else {
      throw new Error(response.data.message || 'Cooperative Bank transfer failed');
    }
  }

  async processGenericBankTransfer(paymentDetails, transactionData) {
    // For banks without direct API integration, generate payment instructions
    const { bankCode, accountNumber, accountName } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    const bankName = this.getBankName(bankCode);
    const virtualAccountNumber = this.generateVirtualAccountNumber();

    return {
      status: 'pending_manual',
      provider: `bank_${bankCode}`,
      externalReference: virtualAccountNumber,
      instructions: `Please make a bank transfer with the following details:
        
Bank: ${bankName}
Account Number: ${virtualAccountNumber}
Account Name: BerryPay Collection Account
Amount: ${currency} ${amount.toLocaleString()}
Reference: ${reference}

Your payment will be processed within 1-2 business days after we receive the transfer.`,
      paymentDetails: {
        bankName,
        virtualAccountNumber,
        amount,
        currency,
        reference
      }
    };
  }

  // Validation methods
  validateBankDetails(paymentDetails) {
    const { bankCode, accountNumber, accountName } = paymentDetails;

    if (!bankCode || !/^\d{2}$/.test(bankCode)) {
      throw new Error('Invalid bank code format');
    }

    if (!accountNumber || accountNumber.length < 6 || accountNumber.length > 20) {
      throw new Error('Invalid account number format');
    }

    if (!accountName || accountName.length < 2) {
      throw new Error('Account name is required');
    }

    return true;
  }

  // Access token methods
  async getKCBAccessToken() {
    const auth = Buffer.from(
      `${this.providers.kcb.apiKey}:${this.providers.kcb.apiSecret}`
    ).toString('base64');

    const response = await axios.post(
      `${this.providers.kcb.baseUrl}/oauth/token`,
      'grant_type=client_credentials',
      {
        headers: {
          'Authorization': `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        }
      }
    );

    return response.data.access_token;
  }

  async getEquityAccessToken() {
    const response = await axios.post(
      `${this.providers.equity.baseUrl}/v1/auth/token`,
      {
        client_id: this.providers.equity.apiKey,
        client_secret: this.providers.equity.apiSecret,
        grant_type: 'client_credentials'
      }
    );

    return response.data.access_token;
  }

  // Helper methods
  maskAccountNumber(accountNumber) {
    if (accountNumber.length <= 4) return accountNumber;
    return accountNumber.substring(0, 2) + '****' + accountNumber.substring(accountNumber.length - 2);
  }

  getBankName(bankCode) {
    const bankNames = {
      '01': 'Kenya Commercial Bank (KCB)',
      '68': 'Equity Bank',
      '11': 'Co-operative Bank',
      '02': 'Standard Chartered Bank',
      '03': 'Absa Bank Kenya (formerly Barclays)',
      '07': 'Diamond Trust Bank',
      '12': 'National Bank of Kenya',
      '18': 'Middle East Bank Kenya',
      '25': 'Credit Bank',
      '31': 'Chase Bank Kenya',
    };

    return bankNames[bankCode] || `Bank Code ${bankCode}`;
  }

  generateVirtualAccountNumber() {
    // Generate unique virtual account number for manual transfers
    const prefix = 'BP';
    const timestamp = Date.now().toString().slice(-8);
    const random = Math.random().toString(36).substring(2, 6).toUpperCase();
    return `${prefix}${timestamp}${random}`;
  }

  // Callback handling for bank transfers
  async handleKCBCallback(callbackData) {
    const { TransactionID, Status, Amount, Reference } = callbackData;

    if (Status === 'SUCCESS') {
      return {
        status: 'completed',
        externalReference: TransactionID,
        amount: parseFloat(Amount),
        processedAt: new Date(),
      };
    } else {
      return {
        status: 'failed',
        failureReason: callbackData.Description || 'Transfer failed',
        processedAt: new Date(),
      };
    }
  }

  async handleEquityCallback(callbackData) {
    const { ResponseCode, TransactionID, Amount, TransactionReference } = callbackData;

    if (ResponseCode === '0') {
      return {
        status: 'completed',
        externalReference: TransactionID,
        amount: parseFloat(Amount),
        processedAt: new Date(),
      };
    } else {
      return {
        status: 'failed',
        failureReason: callbackData.ResponseDescription || 'Transfer failed',
        processedAt: new Date(),
      };
    }
  }

  async handleCooperativeCallback(callbackData) {
    const { success, data } = callbackData;

    if (success) {
      return {
        status: 'completed',
        externalReference: data.transactionId,
        amount: parseFloat(data.amount),
        processedAt: new Date(),
      };
    } else {
      return {
        status: 'failed',
        failureReason: data.message || 'Transfer failed',
        processedAt: new Date(),
      };
    }
  }

  // Manual transfer verification
  async verifyManualTransfer(virtualAccountNumber, bankReference, amount) {
    // In production, this would integrate with bank APIs to verify transfers
    // For now, return mock verification
    
    return {
      verified: true,
      bankReference,
      amount,
      processedAt: new Date(),
      bankName: 'Manual Verification'
    };
  }

  // Refund processing
  async processRefund(originalTransaction, refundAmount) {
    const provider = originalTransaction.payment_provider;

    switch (provider) {
      case 'kcb':
        return await this.processKCBRefund(originalTransaction, refundAmount);
      case 'equity':
        return await this.processEquityRefund(originalTransaction, refundAmount);
      case 'cooperative':
        return await this.processCooperativeRefund(originalTransaction, refundAmount);
      default:
        // For manual transfers, create refund instructions
        return await this.createRefundInstructions(originalTransaction, refundAmount);
    }
  }

  async processKCBRefund(originalTransaction, refundAmount) {
    // Mock KCB refund API call
    return {
      status: 'processing',
      externalReference: 'RF' + Date.now(),
      instructions: 'Refund initiated via KCB. Processing time: 2-3 business days.',
      processedAt: new Date(),
    };
  }

  async processEquityRefund(originalTransaction, refundAmount) {
    // Mock Equity refund API call
    return {
      status: 'processing', 
      externalReference: 'RF' + Date.now(),
      instructions: 'Refund initiated via Equity Bank. Processing time: 1-2 business days.',
      processedAt: new Date(),
    };
  }

  async processCooperativeRefund(originalTransaction, refundAmount) {
    // Mock Cooperative refund API call
    return {
      status: 'processing',
      externalReference: 'RF' + Date.now(),
      instructions: 'Refund initiated via Co-operative Bank. Processing time: Same day.',
      processedAt: new Date(),
    };
  }

  async createRefundInstructions(originalTransaction, refundAmount) {
    const refundReference = 'RF' + Date.now();
    
    return {
      status: 'pending_manual',
      externalReference: refundReference,
      instructions: `Manual refund required. Please process bank transfer:
        
Amount: ${originalTransaction.currency} ${refundAmount.toLocaleString()}
Reference: ${refundReference}
Original Transaction: ${originalTransaction.reference}

Refund will be processed manually within 3-5 business days.`,
      processedAt: new Date(),
    };
  }
}

const processBankTransfer = async (paymentDetails, transactionData) => {
  const processor = new BankTransferProcessor();
  return processor.processBankTransfer(paymentDetails, transactionData);
};

module.exports = {
  BankTransferProcessor,
  processBankTransfer,
};