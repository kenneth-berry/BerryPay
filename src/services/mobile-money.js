const axios = require('axios');
const { logger } = require('../utils/logger');

class MobileMoneyProcessor {
  constructor() {
    this.providers = {
      mpesa: {
        baseUrl: process.env.MPESA_ENVIRONMENT === 'production' 
          ? 'https://api.safaricom.co.ke' 
          : 'https://sandbox.safaricom.co.ke',
        consumerKey: process.env.MPESA_CONSUMER_KEY,
        consumerSecret: process.env.MPESA_CONSUMER_SECRET,
        shortcode: process.env.MPESA_SHORTCODE,
        passkey: process.env.MPESA_PASSKEY,
      },
      airtel: {
        baseUrl: process.env.AIRTEL_ENVIRONMENT === 'production'
          ? 'https://openapi.airtel.africa'
          : 'https://openapisandbox.airtel.africa',
        clientId: process.env.AIRTEL_CLIENT_ID,
        clientSecret: process.env.AIRTEL_CLIENT_SECRET,
      },
      tigo: {
        baseUrl: process.env.TIGO_ENVIRONMENT === 'production'
          ? 'https://api.tigo.co.tz'
          : 'https://sandbox.tigo.co.tz',
        apiKey: process.env.TIGO_API_KEY,
        apiSecret: process.env.TIGO_API_SECRET,
      }
    };
  }

  async processMobileMoney(paymentDetails, transactionData) {
    const { provider, phoneNumber } = paymentDetails;
    const { amount, currency, reference } = transactionData;

    try {
      switch (provider) {
        case 'mpesa':
          return await this.processMpesa(phoneNumber, amount, currency, reference);
        case 'airtel':
          return await this.processAirtel(phoneNumber, amount, currency, reference);
        case 'tigo':
          return await this.processTigo(phoneNumber, amount, currency, reference);
        default:
          throw new Error(`Unsupported mobile money provider: ${provider}`);
      }
    } catch (error) {
      logger.error('Mobile money processing failed', {
        provider,
        phoneNumber,
        amount,
        error: error.message
      });
      throw error;
    }
  }

  async processMpesa(phoneNumber, amount, currency, reference) {
    if (currency !== 'KES') {
      throw new Error('M-Pesa only supports KES currency');
    }

    // Get access token
    const accessToken = await this.getMpesaAccessToken();

    // Format phone number (remove country code if present)
    const formattedPhone = phoneNumber.startsWith('254') 
      ? phoneNumber 
      : phoneNumber.startsWith('0') 
        ? '254' + phoneNumber.substring(1)
        : '254' + phoneNumber;

    // STK Push request
    const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').substring(0, 14);
    const password = Buffer.from(
      `${this.providers.mpesa.shortcode}${this.providers.mpesa.passkey}${timestamp}`
    ).toString('base64');

    const stkPushData = {
      BusinessShortCode: this.providers.mpesa.shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(amount),
      PartyA: formattedPhone,
      PartyB: this.providers.mpesa.shortcode,
      PhoneNumber: formattedPhone,
      CallBackURL: `${process.env.MPESA_CALLBACK_URL}/${reference}`,
      AccountReference: reference,
      TransactionDesc: `Payment for ${reference}`,
    };

    const response = await axios.post(
      `${this.providers.mpesa.baseUrl}/mpesa/stkpush/v1/processrequest`,
      stkPushData,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (response.data.ResponseCode === '0') {
      return {
        status: 'processing',
        provider: 'mpesa',
        externalReference: response.data.CheckoutRequestID,
        instructions: `Please complete the payment on your phone by entering your M-Pesa PIN when prompted.`,
      };
    } else {
      throw new Error(response.data.ResponseDescription || 'M-Pesa payment failed');
    }
  }

  async processAirtel(phoneNumber, amount, currency, reference) {
    // Get access token
    const accessToken = await this.getAirtelAccessToken();

    // Format phone number
    const formattedPhone = phoneNumber.startsWith('+') 
      ? phoneNumber.substring(1) 
      : phoneNumber;

    const paymentData = {
      reference: reference,
      subscriber: {
        country: 'KE',
        currency: currency,
        msisdn: formattedPhone,
      },
      transaction: {
        amount: amount,
        country: 'KE',
        currency: currency,
        id: reference,
      },
    };

    const response = await axios.post(
      `${this.providers.airtel.baseUrl}/merchant/v1/payments/`,
      paymentData,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Country': 'KE',
          'X-Currency': currency,
        },
      }
    );

    if (response.data.status.success) {
      return {
        status: 'processing',
        provider: 'airtel',
        externalReference: response.data.data.transaction.id,
        instructions: `Please complete the payment on your phone by entering your Airtel Money PIN when prompted.`,
      };
    } else {
      throw new Error(response.data.status.message || 'Airtel Money payment failed');
    }
  }

  async processTigo(phoneNumber, amount, currency, reference) {
    if (currency !== 'TZS') {
      throw new Error('Tigo Pesa only supports TZS currency');
    }

    // Get access token
    const accessToken = await this.getTigoAccessToken();

    const paymentData = {
      MasterMerchant: {
        account: process.env.TIGO_MERCHANT_ACCOUNT,
        pin: process.env.TIGO_MERCHANT_PIN,
      },
      Subscriber: {
        account: phoneNumber,
        countryCode: '255',
        country: 'TZS',
      },
      Amount: amount,
      CurrencyCode: currency,
      Date: new Date().toISOString(),
      Description: `Payment for ${reference}`,
      Language: '1',
      OriginatorConversationID: reference,
      ReferenceID: reference,
    };

    const response = await axios.post(
      `${this.providers.tigo.baseUrl}/v1/tigo/payments/requests`,
      paymentData,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (response.data.ResponseCode === 'DP000000') {
      return {
        status: 'processing',
        provider: 'tigo',
        externalReference: response.data.ConversationID,
        instructions: `Please complete the payment on your phone by entering your Tigo Pesa PIN when prompted.`,
      };
    } else {
      throw new Error(response.data.ResponseDescription || 'Tigo Pesa payment failed');
    }
  }

  // Access token management
  async getMpesaAccessToken() {
    const auth = Buffer.from(
      `${this.providers.mpesa.consumerKey}:${this.providers.mpesa.consumerSecret}`
    ).toString('base64');

    const response = await axios.get(
      `${this.providers.mpesa.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      {
        headers: {
          'Authorization': `Basic ${auth}`,
        },
      }
    );

    return response.data.access_token;
  }

  async getAirtelAccessToken() {
    const response = await axios.post(
      `${this.providers.airtel.baseUrl}/auth/oauth2/token`,
      {
        client_id: this.providers.airtel.clientId,
        client_secret: this.providers.airtel.clientSecret,
        grant_type: 'client_credentials',
      },
      {
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );

    return response.data.access_token;
  }

  async getTigoAccessToken() {
    const response = await axios.post(
      `${this.providers.tigo.baseUrl}/v1/oauth/generate/accesstoken`,
      {
        apiKey: this.providers.tigo.apiKey,
        apiSecret: this.providers.tigo.apiSecret,
      },
      {
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );

    return response.data.access_token;
  }

  // Handle callbacks from providers
  async handleMpesaCallback(callbackData) {
    const { Body } = callbackData;
    const stkCallback = Body?.stkCallback;

    if (!stkCallback) {
      throw new Error('Invalid M-Pesa callback data');
    }

    const resultCode = stkCallback.ResultCode;
    const checkoutRequestId = stkCallback.CheckoutRequestID;

    if (resultCode === 0) {
      // Payment successful
      const callbackMetadata = stkCallback.CallbackMetadata?.Item || [];
      const amountItem = callbackMetadata.find(item => item.Name === 'Amount');
      const receiptItem = callbackMetadata.find(item => item.Name === 'MpesaReceiptNumber');
      const phoneItem = callbackMetadata.find(item => item.Name === 'PhoneNumber');

      return {
        status: 'completed',
        externalReference: receiptItem?.Value,
        amount: amountItem?.Value,
        phoneNumber: phoneItem?.Value,
        processedAt: new Date(),
      };
    } else {
      // Payment failed
      return {
        status: 'failed',
        failureReason: stkCallback.ResultDesc,
        processedAt: new Date(),
      };
    }
  }

  async handleAirtelCallback(callbackData) {
    const { transaction } = callbackData;

    if (transaction.status === 'TS') {
      return {
        status: 'completed',
        externalReference: transaction.airtel_money_id,
        amount: transaction.amount,
        processedAt: new Date(),
      };
    } else {
      return {
        status: 'failed',
        failureReason: transaction.message || 'Payment failed',
        processedAt: new Date(),
      };
    }
  }

  async handleTigoCallback(callbackData) {
    const { ResponseCode, ConversationID, TransactionStatus } = callbackData;

    if (ResponseCode === 'DP000000' && TransactionStatus === 'SUCCESSFUL') {
      return {
        status: 'completed',
        externalReference: ConversationID,
        processedAt: new Date(),
      };
    } else {
      return {
        status: 'failed',
        failureReason: callbackData.ResponseDescription || 'Payment failed',
        processedAt: new Date(),
      };
    }
  }
}

const processMobileMoney = async (paymentDetails, transactionData) => {
  const processor = new MobileMoneyProcessor();
  return processor.processMobileMoney(paymentDetails, transactionData);
};

module.exports = {
  MobileMoneyProcessor,
  processMobileMoney,
};