const express = require('express');
const Joi = require('joi');
const { v4: uuidv4 } = require('uuid');
const { asyncHandler, ValidationError, PaymentError, FraudError } = require('../middleware/error');
const { authenticateApiKey } = require('../middleware/auth');
const { getDatabase } = require('../database/connection');
const { cache } = require('../cache/redis');
const { logPaymentEvent, logFraudEvent } = require('../utils/logger');

const router = express.Router();

// Import payment processors
const { processCardPayment } = require('../services/card-processor');
const { processMobileMoney } = require('../services/mobile-money');
const { processBankTransfer } = require('../services/bank-transfer');
const { fraudDetection } = require('../services/fraud-detection');
const { invoiceService } = require('../services/invoice-service');

// Validation schemas
const initiatePaymentSchema = Joi.object({
  amount: Joi.number().positive().required(),
  currency: Joi.string().length(3).required(),
  paymentMethod: Joi.string().valid('card', 'mobile_money', 'bank_transfer', 'terms').required(),
  description: Joi.string().max(500),
  reference: Joi.string().max(100),
  customer: Joi.object({
    email: Joi.string().email().required(),
    phone: Joi.string().min(10).max(15).required(),
    name: Joi.string().min(2).max(100).required(),
    address: Joi.string().max(500),
  }).required(),
  paymentDetails: Joi.when('paymentMethod', {
    is: 'card',
    then: Joi.object({
      cardNumber: Joi.string().creditCard().required(),
      expiryMonth: Joi.string().length(2).required(),
      expiryYear: Joi.string().length(4).required(),
      cvv: Joi.string().length(3).required(),
      cardholderName: Joi.string().min(2).max(100).required(),
    }).required(),
  }).when('paymentMethod', {
    is: 'mobile_money',
    then: Joi.object({
      provider: Joi.string().valid('mpesa', 'airtel', 'tigo').required(),
      phoneNumber: Joi.string().min(10).max(15).required(),
    }).required(),
  }).when('paymentMethod', {
    is: 'bank_transfer',
    then: Joi.object({
      bankCode: Joi.string().required(),
      accountNumber: Joi.string().required(),
      accountName: Joi.string().required(),
    }).required(),
  }).when('paymentMethod', {
    is: 'terms',
    then: Joi.object({
      companyName: Joi.string().min(2).max(100).required(),
      companyRegistration: Joi.string().max(50).required(),
      taxId: Joi.string().max(50),
      contactPerson: Joi.string().min(2).max(100).required(),
      contactEmail: Joi.string().email().required(),
      contactPhone: Joi.string().min(10).max(15).required(),
      poNumber: Joi.string().max(100),
      paymentTerms: Joi.string().valid('NET15', 'NET30', 'NET60', 'NET90').default('NET30'),
    }).required(),
  }),
  metadata: Joi.object(),
  returnUrl: Joi.string().uri(),
});

// Initiate payment (Hybrid Checkout)
router.post('/initiate', authenticateApiKey, asyncHandler(async (req, res) => {
  const { error, value } = initiatePaymentSchema.validate(req.body);
  if (error) {
    throw new ValidationError('Invalid payment data', error.details);
  }

  const {
    amount,
    currency,
    paymentMethod,
    description,
    reference,
    customer,
    paymentDetails,
    metadata,
    returnUrl
  } = value;

  const db = getDatabase();
  const merchantId = req.merchant.id;

  // Generate transaction reference if not provided
  const transactionReference = reference || `BP${Date.now()}${Math.random().toString(36).substr(2, 9)}`;

  // Check for duplicate reference
  const existingTransaction = await db('transactions')
    .where('reference', transactionReference)
    .where('merchant_id', merchantId)
    .first();

  if (existingTransaction) {
    throw new ValidationError('Transaction reference already exists');
  }

  // Fraud detection check
  const fraudResult = await fraudDetection.assess({
    merchantId,
    amount,
    currency,
    paymentMethod,
    customer,
    paymentDetails,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
  });

  // Create transaction record
  const transactionData = {
    reference: transactionReference,
    merchant_id: merchantId,
    amount,
    currency,
    payment_method: paymentMethod,
    status: 'pending',
    type: 'payment',
    description,
    customer_details: JSON.stringify(customer),
    payment_details: JSON.stringify(paymentDetails),
    metadata: JSON.stringify(metadata || {}),
    risk_assessment: JSON.stringify(fraudResult),
  };

  // Handle different payment methods
  let paymentResult;
  
  try {
    if (fraudResult.action === 'block') {
      throw new FraudError(
        'Transaction blocked due to fraud detection',
        fraudResult.riskScore,
        fraudResult.triggeredRules
      );
    }

    if (paymentMethod === 'terms') {
      // Handle pay-on-terms flow
      paymentResult = await handleTermsPayment(db, merchantId, transactionData, value);
    } else {
      // Handle instant payment methods
      paymentResult = await handleInstantPayment(paymentMethod, transactionData, paymentDetails);
    }

    // Update transaction with payment result
    transactionData.status = paymentResult.status;
    transactionData.external_reference = paymentResult.externalReference;
    transactionData.payment_provider = paymentResult.provider;
    
    if (fraudResult.action === 'flag') {
      transactionData.status = 'flagged';
    }

    if (paymentResult.processedAt) {
      transactionData.processed_at = paymentResult.processedAt;
    }

    if (paymentResult.failureReason) {
      transactionData.failure_reason = paymentResult.failureReason;
    }

  } catch (error) {
    transactionData.status = 'failed';
    transactionData.failure_reason = error.message;
    paymentResult = { status: 'failed', error: error.message };
  }

  // Insert transaction
  const [transaction] = await db('transactions')
    .insert(transactionData)
    .returning('*');

  // Log fraud detection
  if (fraudResult.riskScore > 7) {
    logFraudEvent(
      transaction.id,
      fraudResult.triggeredRules.join(','),
      fraudResult.riskScore,
      fraudResult.action,
      { ip: req.ip, userAgent: req.get('User-Agent') }
    );
  }

  // Log payment event
  logPaymentEvent(transaction.id, 'payment_initiated', {
    amount,
    currency,
    paymentMethod,
    status: transaction.status,
  });

  // Store transaction state in cache for quick access
  await cache.transaction.set(transaction.id, {
    status: transaction.status,
    amount: transaction.amount,
    currency: transaction.currency,
    paymentMethod: transaction.payment_method,
    merchantId: transaction.merchant_id,
  });

  // Update merchant wallet if payment completed instantly
  if (transaction.status === 'completed') {
    await updateMerchantWallet(db, merchantId, currency, amount, transaction.fee_amount || 0);
  }

  // Trigger webhook if configured
  if (req.merchant.webhook_urls) {
    await triggerWebhook(req.merchant.id, 'payment_initiated', {
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        amount: transaction.amount,
        currency: transaction.currency,
        status: transaction.status,
        paymentMethod: transaction.payment_method,
      }
    });
  }

  const response = {
    status: 'success',
    data: {
      transactionId: transaction.id,
      reference: transaction.reference,
      status: transaction.status,
      amount: transaction.amount,
      currency: transaction.currency,
      paymentMethod: transaction.payment_method,
    }
  };

  // Add additional data based on payment method and result
  if (paymentResult.redirectUrl) {
    response.data.redirectUrl = paymentResult.redirectUrl;
  }

  if (paymentResult.qrCode) {
    response.data.qrCode = paymentResult.qrCode;
  }

  if (paymentResult.instructions) {
    response.data.instructions = paymentResult.instructions;
  }

  if (paymentMethod === 'terms' && paymentResult.invoiceId) {
    response.data.invoiceId = paymentResult.invoiceId;
    response.data.invoiceNumber = paymentResult.invoiceNumber;
    response.data.dueDate = paymentResult.dueDate;
  }

  res.status(201).json(response);
}));

// Handle instant payment methods
async function handleInstantPayment(paymentMethod, transactionData, paymentDetails) {
  let result;

  switch (paymentMethod) {
    case 'card':
      result = await processCardPayment(paymentDetails, transactionData);
      break;
    case 'mobile_money':
      result = await processMobileMoney(paymentDetails, transactionData);
      break;
    case 'bank_transfer':
      result = await processBankTransfer(paymentDetails, transactionData);
      break;
    default:
      throw new PaymentError(`Unsupported payment method: ${paymentMethod}`);
  }

  return result;
}

// Handle pay-on-terms payment
async function handleTermsPayment(db, merchantId, transactionData, requestData) {
  const { customer, paymentDetails } = requestData;

  // Check if corporate client exists
  let corporateClient = await db('corporate_clients')
    .where('merchant_id', merchantId)
    .where('company_registration', paymentDetails.companyRegistration)
    .first();

  // Create corporate client if doesn't exist
  if (!corporateClient) {
    const [newClient] = await db('corporate_clients').insert({
      merchant_id: merchantId,
      company_name: paymentDetails.companyName,
      company_email: customer.email,
      company_phone: customer.phone,
      company_registration: paymentDetails.companyRegistration,
      tax_id: paymentDetails.taxId,
      company_address: customer.address,
      contact_person: paymentDetails.contactPerson,
      contact_email: paymentDetails.contactEmail,
      contact_phone: paymentDetails.contactPhone,
      payment_terms: paymentDetails.paymentTerms,
      credit_limit: 50000, // Default credit limit
      kyb_status: 'pending',
      active: true,
    }).returning('*');

    corporateClient = newClient;
  }

  // Check credit limit
  if (corporateClient.outstanding_balance + transactionData.amount > corporateClient.credit_limit) {
    throw new PaymentError('Credit limit exceeded');
  }

  // Create invoice
  const invoice = await invoiceService.create({
    merchantId,
    corporateClientId: corporateClient.id,
    amount: transactionData.amount,
    currency: transactionData.currency,
    description: transactionData.description,
    poNumber: paymentDetails.poNumber,
    paymentTerms: paymentDetails.paymentTerms,
  });

  // Update corporate client's outstanding balance
  await db('corporate_clients')
    .where('id', corporateClient.id)
    .increment('outstanding_balance', transactionData.amount);

  return {
    status: 'pending',
    provider: 'terms',
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
    dueDate: invoice.due_date,
    instructions: `Invoice ${invoice.invoice_number} has been generated. Payment is due by ${invoice.due_date}.`,
  };
}

// Update merchant wallet
async function updateMerchantWallet(db, merchantId, currency, amount, feeAmount) {
  const netAmount = amount - feeAmount;

  await db('wallets')
    .where('merchant_id', merchantId)
    .where('currency', currency)
    .increment('available_balance', netAmount);
}

// Trigger webhook
async function triggerWebhook(merchantId, eventType, data) {
  const { webhookService } = require('../services/webhook-service');
  await webhookService.trigger(merchantId, eventType, data);
}

// Get payment status
router.get('/:transactionId/status', authenticateApiKey, asyncHandler(async (req, res) => {
  const { transactionId } = req.params;
  const db = getDatabase();

  // Check cache first
  let transactionStatus = await cache.transaction.get(transactionId);

  if (!transactionStatus) {
    // Get from database
    const transaction = await db('transactions')
      .where('id', transactionId)
      .where('merchant_id', req.merchant.id)
      .first();

    if (!transaction) {
      return res.status(404).json({
        error: 'Transaction not found',
        code: 'TRANSACTION_NOT_FOUND'
      });
    }

    transactionStatus = {
      id: transaction.id,
      reference: transaction.reference,
      status: transaction.status,
      amount: transaction.amount,
      currency: transaction.currency,
      paymentMethod: transaction.payment_method,
      processedAt: transaction.processed_at,
      failureReason: transaction.failure_reason,
    };

    // Cache for 5 minutes
    await cache.transaction.set(transactionId, transactionStatus, 300);
  }

  res.json({
    data: transactionStatus
  });
}));

// Process refund
router.post('/:transactionId/refund', authenticateApiKey, asyncHandler(async (req, res) => {
  const { transactionId } = req.params;
  const { amount, reason } = req.body;

  const db = getDatabase();

  const transaction = await db('transactions')
    .where('id', transactionId)
    .where('merchant_id', req.merchant.id)
    .where('status', 'completed')
    .first();

  if (!transaction) {
    return res.status(404).json({
      error: 'Transaction not found or cannot be refunded',
      code: 'TRANSACTION_NOT_REFUNDABLE'
    });
  }

  const refundAmount = amount || transaction.amount;

  if (refundAmount > transaction.amount) {
    throw new ValidationError('Refund amount cannot exceed original transaction amount');
  }

  // Check if merchant has sufficient balance
  const wallet = await db('wallets')
    .where('merchant_id', req.merchant.id)
    .where('currency', transaction.currency)
    .first();

  if (!wallet || wallet.available_balance < refundAmount) {
    throw new PaymentError('Insufficient balance for refund');
  }

  // Create refund transaction
  const refundReference = `RF${Date.now()}${Math.random().toString(36).substr(2, 9)}`;

  const [refundTransaction] = await db('transactions').insert({
    reference: refundReference,
    merchant_id: req.merchant.id,
    amount: refundAmount,
    currency: transaction.currency,
    payment_method: transaction.payment_method,
    payment_provider: transaction.payment_provider,
    status: 'processing',
    type: 'refund',
    description: reason || 'Refund',
    customer_details: transaction.customer_details,
    external_reference: transaction.external_reference,
    metadata: JSON.stringify({ originalTransactionId: transactionId }),
  }).returning('*');

  // Update wallet
  await db('wallets')
    .where('merchant_id', req.merchant.id)
    .where('currency', transaction.currency)
    .decrement('available_balance', refundAmount);

  // Process refund with payment provider
  try {
    const refundResult = await processRefundWithProvider(transaction, refundAmount);
    
    await db('transactions')
      .where('id', refundTransaction.id)
      .update({
        status: 'completed',
        processed_at: new Date(),
      });

    logPaymentEvent(refundTransaction.id, 'refund_completed', {
      originalTransactionId: transactionId,
      amount: refundAmount,
      currency: transaction.currency,
    });

  } catch (error) {
    await db('transactions')
      .where('id', refundTransaction.id)
      .update({
        status: 'failed',
        failure_reason: error.message,
      });

    // Restore wallet balance
    await db('wallets')
      .where('merchant_id', req.merchant.id)
      .where('currency', transaction.currency)
      .increment('available_balance', refundAmount);

    throw new PaymentError(`Refund failed: ${error.message}`);
  }

  res.json({
    message: 'Refund processed successfully',
    data: {
      refundId: refundTransaction.id,
      refundReference: refundTransaction.reference,
      amount: refundAmount,
      currency: transaction.currency,
      status: 'completed',
    }
  });
}));

// Process refund with payment provider
async function processRefundWithProvider(originalTransaction, refundAmount) {
  // This would integrate with actual payment providers
  // For now, we'll simulate the refund process
  
  switch (originalTransaction.payment_method) {
    case 'card':
      // Process card refund
      return { status: 'completed', externalReference: `rf_${Date.now()}` };
    case 'mobile_money':
      // Process mobile money refund
      return { status: 'completed', externalReference: `rf_${Date.now()}` };
    case 'bank_transfer':
      // Process bank transfer refund
      return { status: 'completed', externalReference: `rf_${Date.now()}` };
    default:
      throw new Error('Refund not supported for this payment method');
  }
}

module.exports = router;