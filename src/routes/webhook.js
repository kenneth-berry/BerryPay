const express = require('express');
const { asyncHandler } = require('../middleware/error');
const { getDatabase } = require('../database/connection');
const { logWebhookEvent } = require('../utils/logger');
const { MobileMoneyProcessor } = require('../services/mobile-money');
const { BankTransferProcessor } = require('../services/bank-transfer');
const { CardProcessor } = require('../services/card-processor');

const router = express.Router();

// M-Pesa callback handler
router.post('/mpesa/:reference', asyncHandler(async (req, res) => {
  const { reference } = req.params;
  const callbackData = req.body;

  logWebhookEvent(null, 'mpesa_callback', req.originalUrl, 'received', {
    reference,
    callbackData
  });

  try {
    const db = getDatabase();
    
    // Find transaction by reference
    const transaction = await db('transactions')
      .where('reference', reference)
      .where('payment_method', 'mobile_money')
      .first();

    if (!transaction) {
      logWebhookEvent(null, 'mpesa_callback', req.originalUrl, 'failed', {
        error: 'Transaction not found',
        reference
      });
      return res.status(404).json({ error: 'Transaction not found' });
    }

    // Process M-Pesa callback
    const processor = new MobileMoneyProcessor();
    const result = await processor.handleMpesaCallback(callbackData);

    // Update transaction
    await db('transactions')
      .where('id', transaction.id)
      .update({
        status: result.status,
        processed_at: result.processedAt,
        failure_reason: result.failureReason,
        external_reference: result.externalReference || transaction.external_reference,
      });

    // Update merchant wallet if payment completed
    if (result.status === 'completed') {
      await updateMerchantWallet(db, transaction.merchant_id, transaction.currency, transaction.amount, transaction.fee_amount || 0);
    }

    // Trigger merchant webhook
    await triggerMerchantWebhook(transaction.merchant_id, 'payment_completed', {
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        status: result.status,
        amount: transaction.amount,
        currency: transaction.currency,
        processedAt: result.processedAt,
      }
    });

    logWebhookEvent(transaction.merchant_id, 'mpesa_callback', req.originalUrl, 'processed', {
      transactionId: transaction.id,
      status: result.status
    });

    res.json({ success: true, message: 'Callback processed successfully' });

  } catch (error) {
    logWebhookEvent(null, 'mpesa_callback', req.originalUrl, 'error', {
      error: error.message,
      reference
    });
    res.status(500).json({ error: 'Callback processing failed' });
  }
}));

// Airtel Money callback handler
router.post('/airtel/:reference', asyncHandler(async (req, res) => {
  const { reference } = req.params;
  const callbackData = req.body;

  logWebhookEvent(null, 'airtel_callback', req.originalUrl, 'received', {
    reference,
    callbackData
  });

  try {
    const db = getDatabase();
    
    const transaction = await db('transactions')
      .where('reference', reference)
      .where('payment_method', 'mobile_money')
      .first();

    if (!transaction) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const processor = new MobileMoneyProcessor();
    const result = await processor.handleAirtelCallback(callbackData);

    await db('transactions')
      .where('id', transaction.id)
      .update({
        status: result.status,
        processed_at: result.processedAt,
        failure_reason: result.failureReason,
        external_reference: result.externalReference || transaction.external_reference,
      });

    if (result.status === 'completed') {
      await updateMerchantWallet(db, transaction.merchant_id, transaction.currency, transaction.amount, transaction.fee_amount || 0);
    }

    await triggerMerchantWebhook(transaction.merchant_id, 'payment_completed', {
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        status: result.status,
        amount: transaction.amount,
        currency: transaction.currency,
        processedAt: result.processedAt,
      }
    });

    res.json({ success: true, message: 'Callback processed successfully' });

  } catch (error) {
    res.status(500).json({ error: 'Callback processing failed' });
  }
}));

// Bank transfer callbacks
router.post('/kcb/:reference', asyncHandler(async (req, res) => {
  const { reference } = req.params;
  const callbackData = req.body;

  try {
    const db = getDatabase();
    
    const transaction = await db('transactions')
      .where('reference', reference)
      .where('payment_method', 'bank_transfer')
      .first();

    if (!transaction) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const processor = new BankTransferProcessor();
    const result = await processor.handleKCBCallback(callbackData);

    await db('transactions')
      .where('id', transaction.id)
      .update({
        status: result.status,
        processed_at: result.processedAt,
        failure_reason: result.failureReason,
        external_reference: result.externalReference || transaction.external_reference,
      });

    if (result.status === 'completed') {
      await updateMerchantWallet(db, transaction.merchant_id, transaction.currency, transaction.amount, transaction.fee_amount || 0);
    }

    await triggerMerchantWebhook(transaction.merchant_id, 'payment_completed', {
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        status: result.status,
        amount: transaction.amount,
        currency: transaction.currency,
        processedAt: result.processedAt,
      }
    });

    res.json({ success: true, message: 'Callback processed successfully' });

  } catch (error) {
    res.status(500).json({ error: 'Callback processing failed' });
  }
}));

// Equity Bank callback handler
router.post('/equity/:reference', asyncHandler(async (req, res) => {
  const { reference } = req.params;
  const callbackData = req.body;

  try {
    const db = getDatabase();
    
    const transaction = await db('transactions')
      .where('reference', reference)
      .where('payment_method', 'bank_transfer')
      .first();

    if (!transaction) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const processor = new BankTransferProcessor();
    const result = await processor.handleEquityCallback(callbackData);

    await db('transactions')
      .where('id', transaction.id)
      .update({
        status: result.status,
        processed_at: result.processedAt,
        failure_reason: result.failureReason,
        external_reference: result.externalReference || transaction.external_reference,
      });

    if (result.status === 'completed') {
      await updateMerchantWallet(db, transaction.merchant_id, transaction.currency, transaction.amount, transaction.fee_amount || 0);
    }

    await triggerMerchantWebhook(transaction.merchant_id, 'payment_completed', {
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        status: result.status,
        amount: transaction.amount,
        currency: transaction.currency,
        processedAt: result.processedAt,
      }
    });

    res.json({ success: true, message: 'Callback processed successfully' });

  } catch (error) {
    res.status(500).json({ error: 'Callback processing failed' });
  }
}));

// Card 3D Secure callback handler
router.post('/3ds/:transactionId', asyncHandler(async (req, res) => {
  const { transactionId } = req.params;
  const { paRes } = req.body;

  try {
    const db = getDatabase();
    
    const transaction = await db('transactions')
      .where('id', transactionId)
      .where('payment_method', 'card')
      .first();

    if (!transaction) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const processor = new CardProcessor();
    const result = await processor.handle3DSecureCallback(transaction.external_reference, paRes);

    await db('transactions')
      .where('id', transaction.id)
      .update({
        status: result.status,
        processed_at: result.processedAt,
        failure_reason: result.failureReason,
      });

    if (result.status === 'completed') {
      await updateMerchantWallet(db, transaction.merchant_id, transaction.currency, transaction.amount, transaction.fee_amount || 0);
    }

    await triggerMerchantWebhook(transaction.merchant_id, 'payment_completed', {
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        status: result.status,
        amount: transaction.amount,
        currency: transaction.currency,
        processedAt: result.processedAt,
      }
    });

    res.json({ success: true, message: '3D Secure processed successfully' });

  } catch (error) {
    res.status(500).json({ error: '3D Secure processing failed' });
  }
}));

// Generic webhook handler for manual verification
router.post('/manual-verify', asyncHandler(async (req, res) => {
  const { transactionReference, bankReference, amount, verificationCode } = req.body;

  // Verify authorization code
  if (verificationCode !== process.env.MANUAL_VERIFICATION_CODE) {
    return res.status(401).json({ error: 'Invalid verification code' });
  }

  try {
    const db = getDatabase();
    
    const transaction = await db('transactions')
      .where('reference', transactionReference)
      .where('payment_method', 'bank_transfer')
      .where('status', 'pending_manual')
      .first();

    if (!transaction) {
      return res.status(404).json({ error: 'Transaction not found or not pending manual verification' });
    }

    // Verify amount matches
    if (parseFloat(amount) !== parseFloat(transaction.amount)) {
      return res.status(400).json({ error: 'Amount mismatch' });
    }

    await db('transactions')
      .where('id', transaction.id)
      .update({
        status: 'completed',
        processed_at: new Date(),
        external_reference: bankReference,
      });

    await updateMerchantWallet(db, transaction.merchant_id, transaction.currency, transaction.amount, transaction.fee_amount || 0);

    await triggerMerchantWebhook(transaction.merchant_id, 'payment_completed', {
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        status: 'completed',
        amount: transaction.amount,
        currency: transaction.currency,
        processedAt: new Date(),
      }
    });

    logWebhookEvent(transaction.merchant_id, 'manual_verification', req.originalUrl, 'completed', {
      transactionId: transaction.id,
      bankReference,
      amount
    });

    res.json({ success: true, message: 'Transaction verified and completed' });

  } catch (error) {
    res.status(500).json({ error: 'Manual verification failed' });
  }
}));

// Helper functions
async function updateMerchantWallet(db, merchantId, currency, amount, feeAmount) {
  const netAmount = amount - feeAmount;

  await db('wallets')
    .where('merchant_id', merchantId)
    .where('currency', currency)
    .increment('available_balance', netAmount);
}

async function triggerMerchantWebhook(merchantId, eventType, data) {
  const { webhookService } = require('../services/webhook-service');
  await webhookService.trigger(merchantId, eventType, data);
}

module.exports = router;