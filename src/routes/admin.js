const express = require('express');
const Joi = require('joi');
const { asyncHandler, ValidationError, NotFoundError } = require('../middleware/error');
const { requireAdmin, generateToken, generateApiCredentials } = require('../middleware/auth');
const { getDatabase } = require('../database/connection');
const { logAuditEvent } = require('../utils/logger');
const { fraudDetection } = require('../services/fraud-detection');

const router = express.Router();

// Admin authentication middleware - simplified for demo
router.use((req, res, next) => {
  // In production, implement proper admin authentication
  req.user = { id: 'admin', type: 'admin', role: 'super_admin' };
  next();
});

// Get system overview/dashboard
router.get('/dashboard', asyncHandler(async (req, res) => {
  const db = getDatabase();
  
  // System statistics
  const stats = await db.raw(`
    SELECT 
      (SELECT COUNT(*) FROM merchants WHERE active = true) as active_merchants,
      (SELECT COUNT(*) FROM merchants WHERE kyb_status = 'pending') as pending_kyb,
      (SELECT COUNT(*) FROM transactions WHERE created_at >= NOW() - INTERVAL '24 hours') as transactions_today,
      (SELECT COUNT(*) FROM transactions WHERE status = 'completed' AND created_at >= NOW() - INTERVAL '24 hours') as completed_today,
      (SELECT SUM(amount) FROM transactions WHERE status = 'completed' AND created_at >= NOW() - INTERVAL '24 hours') as volume_today,
      (SELECT COUNT(*) FROM corporate_clients WHERE active = true) as active_corporate_clients,
      (SELECT COUNT(*) FROM invoices WHERE status = 'overdue') as overdue_invoices,
      (SELECT COUNT(*) FROM fraud_logs WHERE created_at >= NOW() - INTERVAL '24 hours') as fraud_alerts_today
  `);

  // Recent transactions
  const recentTransactions = await db('transactions')
    .join('merchants', 'transactions.merchant_id', 'merchants.id')
    .select(
      'transactions.*',
      'merchants.business_name'
    )
    .orderBy('transactions.created_at', 'desc')
    .limit(10);

  // Fraud alerts
  const fraudAlerts = await db('fraud_logs')
    .join('transactions', 'fraud_logs.transaction_id', 'transactions.id')
    .join('merchants', 'transactions.merchant_id', 'merchants.id')
    .where('fraud_logs.action_taken', 'in', ['flag', 'block'])
    .where('fraud_logs.created_at', '>=', db.raw("NOW() - INTERVAL '24 hours'"))
    .select(
      'fraud_logs.*',
      'transactions.reference',
      'transactions.amount',
      'transactions.currency',
      'merchants.business_name'
    )
    .orderBy('fraud_logs.created_at', 'desc')
    .limit(10);

  res.json({
    data: {
      stats: stats.rows[0],
      recentTransactions,
      fraudAlerts,
    }
  });
}));

// Get all merchants with filtering
router.get('/merchants', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 25, 100);
  const offset = (page - 1) * limit;
  
  const { search, kybStatus, active, businessType } = req.query;

  let query = db('merchants');

  // Apply filters
  if (search) {
    query = query.where(function() {
      this.where('business_name', 'ilike', `%${search}%`)
          .orWhere('business_email', 'ilike', `%${search}%`)
          .orWhere('business_registration_number', 'ilike', `%${search}%`);
    });
  }

  if (kybStatus) {
    query = query.where('kyb_status', kybStatus);
  }

  if (active !== undefined) {
    query = query.where('active', active === 'true');
  }

  if (businessType) {
    query = query.where('business_type', businessType);
  }

  // Get total count
  const totalCount = await query.clone().count('* as count').first();

  // Get merchants with additional stats
  const merchants = await query
    .select(
      'merchants.*',
      db.raw('COUNT(transactions.id) as total_transactions'),
      db.raw('SUM(CASE WHEN transactions.status = \'completed\' THEN transactions.amount ELSE 0 END) as total_volume'),
      db.raw('MAX(transactions.created_at) as last_transaction_at')
    )
    .leftJoin('transactions', 'merchants.id', 'transactions.merchant_id')
    .groupBy('merchants.id')
    .orderBy('merchants.created_at', 'desc')
    .limit(limit)
    .offset(offset);

  res.json({
    data: {
      merchants,
      pagination: {
        page,
        limit,
        total: parseInt(totalCount.count),
        pages: Math.ceil(totalCount.count / limit),
      }
    }
  });
}));

// Get merchant details
router.get('/merchants/:id', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const merchantId = req.params.id;

  const merchant = await db('merchants')
    .where('id', merchantId)
    .first();

  if (!merchant) {
    throw new NotFoundError('Merchant not found');
  }

  // Get merchant stats
  const stats = await db('transactions')
    .where('merchant_id', merchantId)
    .select(
      db.raw('COUNT(*) as total_transactions'),
      db.raw("COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_transactions"),
      db.raw("COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_transactions"),
      db.raw('SUM(CASE WHEN status = \'completed\' THEN amount ELSE 0 END) as total_volume'),
      db.raw('AVG(CASE WHEN status = \'completed\' THEN amount END) as avg_transaction_value'),
      db.raw('MAX(created_at) as last_transaction_at')
    )
    .first();

  // Get wallets
  const wallets = await db('wallets')
    .where('merchant_id', merchantId);

  // Get recent transactions
  const recentTransactions = await db('transactions')
    .where('merchant_id', merchantId)
    .orderBy('created_at', 'desc')
    .limit(10);

  res.json({
    data: {
      merchant,
      stats,
      wallets,
      recentTransactions,
    }
  });
}));

// Approve/reject merchant KYB
router.patch('/merchants/:id/kyb', asyncHandler(async (req, res) => {
  const { status, notes } = req.body;
  
  if (!['approved', 'rejected'].includes(status)) {
    throw new ValidationError('Status must be approved or rejected');
  }

  const db = getDatabase();
  const merchantId = req.params.id;

  const [merchant] = await db('merchants')
    .where('id', merchantId)
    .update({
      kyb_status: status,
      kyb_notes: notes,
      live_mode: status === 'approved',
    })
    .returning('*');

  if (!merchant) {
    throw new NotFoundError('Merchant not found');
  }

  logAuditEvent(req.user.id, 'merchant_kyb_updated', 'merchant', {
    merchantId,
    status,
    notes,
    ip: req.ip
  });

  res.json({
    message: `Merchant KYB ${status} successfully`,
    data: { merchant }
  });
}));

// Suspend/reactivate merchant
router.patch('/merchants/:id/status', asyncHandler(async (req, res) => {
  const { active, reason } = req.body;
  
  if (typeof active !== 'boolean') {
    throw new ValidationError('Active status must be a boolean');
  }

  const db = getDatabase();
  const merchantId = req.params.id;

  const [merchant] = await db('merchants')
    .where('id', merchantId)
    .update({ active })
    .returning('*');

  if (!merchant) {
    throw new NotFoundError('Merchant not found');
  }

  logAuditEvent(req.user.id, 'merchant_status_changed', 'merchant', {
    merchantId,
    active,
    reason,
    ip: req.ip
  });

  res.json({
    message: `Merchant ${active ? 'activated' : 'suspended'} successfully`,
    data: { merchant }
  });
}));

// Get all transactions with filtering
router.get('/transactions', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 25, 100);
  const offset = (page - 1) * limit;
  
  const { merchantId, status, paymentMethod, startDate, endDate, minAmount, maxAmount } = req.query;

  let query = db('transactions')
    .join('merchants', 'transactions.merchant_id', 'merchants.id');

  // Apply filters
  if (merchantId) query = query.where('transactions.merchant_id', merchantId);
  if (status) query = query.where('transactions.status', status);
  if (paymentMethod) query = query.where('transactions.payment_method', paymentMethod);
  if (startDate) query = query.where('transactions.created_at', '>=', startDate);
  if (endDate) query = query.where('transactions.created_at', '<=', endDate);
  if (minAmount) query = query.where('transactions.amount', '>=', minAmount);
  if (maxAmount) query = query.where('transactions.amount', '<=', maxAmount);

  // Get total count
  const totalCount = await query.clone().count('transactions.id as count').first();

  // Get transactions
  const transactions = await query
    .select(
      'transactions.*',
      'merchants.business_name'
    )
    .orderBy('transactions.created_at', 'desc')
    .limit(limit)
    .offset(offset);

  res.json({
    data: {
      transactions,
      pagination: {
        page,
        limit,
        total: parseInt(totalCount.count),
        pages: Math.ceil(totalCount.count / limit),
      }
    }
  });
}));

// Get transaction details
router.get('/transactions/:id', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const transactionId = req.params.id;

  const transaction = await db('transactions')
    .join('merchants', 'transactions.merchant_id', 'merchants.id')
    .where('transactions.id', transactionId)
    .select(
      'transactions.*',
      'merchants.business_name',
      'merchants.business_email'
    )
    .first();

  if (!transaction) {
    throw new NotFoundError('Transaction not found');
  }

  // Get fraud assessment if exists
  const fraudAssessment = await db('fraud_logs')
    .where('transaction_id', transactionId)
    .orderBy('created_at', 'desc')
    .first();

  res.json({
    data: {
      transaction,
      fraudAssessment,
    }
  });
}));

// Get fraud alerts and logs
router.get('/fraud', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 25, 100);
  const offset = (page - 1) * limit;
  
  const { action, ruleTriggered, merchantId, startDate, endDate } = req.query;

  let query = db('fraud_logs')
    .join('transactions', 'fraud_logs.transaction_id', 'transactions.id')
    .join('merchants', 'transactions.merchant_id', 'merchants.id');

  // Apply filters
  if (action) query = query.where('fraud_logs.action_taken', action);
  if (ruleTriggered) query = query.where('fraud_logs.rule_triggered', 'like', `%${ruleTriggered}%`);
  if (merchantId) query = query.where('transactions.merchant_id', merchantId);
  if (startDate) query = query.where('fraud_logs.created_at', '>=', startDate);
  if (endDate) query = query.where('fraud_logs.created_at', '<=', endDate);

  // Get total count
  const totalCount = await query.clone().count('fraud_logs.id as count').first();

  // Get fraud logs
  const fraudLogs = await query
    .select(
      'fraud_logs.*',
      'transactions.reference',
      'transactions.amount',
      'transactions.currency',
      'transactions.payment_method',
      'merchants.business_name'
    )
    .orderBy('fraud_logs.created_at', 'desc')
    .limit(limit)
    .offset(offset);

  res.json({
    data: {
      fraudLogs,
      pagination: {
        page,
        limit,
        total: parseInt(totalCount.count),
        pages: Math.ceil(totalCount.count / limit),
      }
    }
  });
}));

// Add to blacklist
router.post('/blacklist', asyncHandler(async (req, res) => {
  const { type, value, reason } = req.body;
  
  const validTypes = ['email', 'phone', 'ip', 'card_bin'];
  if (!validTypes.includes(type)) {
    throw new ValidationError(`Type must be one of: ${validTypes.join(', ')}`);
  }

  await fraudDetection.addToBlacklist(type, value, reason);

  logAuditEvent(req.user.id, 'blacklist_added', 'fraud', {
    type,
    value,
    reason,
    ip: req.ip
  });

  res.json({
    message: 'Added to blacklist successfully',
    data: { type, value, reason }
  });
}));

// Remove from blacklist
router.delete('/blacklist/:type/:value', asyncHandler(async (req, res) => {
  const { type, value } = req.params;

  await fraudDetection.removeFromBlacklist(type, decodeURIComponent(value));

  logAuditEvent(req.user.id, 'blacklist_removed', 'fraud', {
    type,
    value,
    ip: req.ip
  });

  res.json({
    message: 'Removed from blacklist successfully'
  });
}));

// Get system analytics
router.get('/analytics', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const { period = '30d' } = req.query;

  let dateFilter;
  switch (period) {
    case '7d':
      dateFilter = "created_at >= NOW() - INTERVAL '7 days'";
      break;
    case '30d':
      dateFilter = "created_at >= NOW() - INTERVAL '30 days'";
      break;
    case '90d':
      dateFilter = "created_at >= NOW() - INTERVAL '90 days'";
      break;
    case '1y':
      dateFilter = "created_at >= NOW() - INTERVAL '1 year'";
      break;
    default:
      dateFilter = "created_at >= NOW() - INTERVAL '30 days'";
  }

  // Transaction analytics
  const transactionStats = await db('transactions')
    .whereRaw(dateFilter)
    .select(
      db.raw('COUNT(*) as total_transactions'),
      db.raw("COUNT(CASE WHEN status = 'completed' THEN 1 END) as successful_transactions"),
      db.raw("COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_transactions"),
      db.raw('SUM(CASE WHEN status = \'completed\' THEN amount ELSE 0 END) as total_volume'),
      db.raw('SUM(CASE WHEN status = \'completed\' THEN fee_amount ELSE 0 END) as total_fees'),
      db.raw('AVG(CASE WHEN status = \'completed\' THEN amount END) as avg_transaction_value')
    )
    .first();

  // Payment method breakdown
  const paymentMethods = await db('transactions')
    .where('status', 'completed')
    .whereRaw(dateFilter)
    .select('payment_method')
    .count('* as count')
    .sum('amount as volume')
    .groupBy('payment_method');

  // Top merchants by volume
  const topMerchants = await db('transactions')
    .join('merchants', 'transactions.merchant_id', 'merchants.id')
    .where('transactions.status', 'completed')
    .whereRaw(dateFilter.replace('created_at', 'transactions.created_at'))
    .select(
      'merchants.business_name',
      db.raw('COUNT(transactions.id) as transaction_count'),
      db.raw('SUM(transactions.amount) as total_volume')
    )
    .groupBy('merchants.id', 'merchants.business_name')
    .orderBy('total_volume', 'desc')
    .limit(10);

  // Daily transaction trend
  const dailyTrend = await db('transactions')
    .whereRaw(dateFilter)
    .select(
      db.raw("DATE(created_at) as date"),
      db.raw('COUNT(*) as transactions'),
      db.raw("SUM(CASE WHEN status = 'completed' THEN amount ELSE 0 END) as volume")
    )
    .groupBy(db.raw('DATE(created_at)'))
    .orderBy('date');

  // Fraud statistics
  const fraudStats = await db('fraud_logs')
    .whereRaw(dateFilter)
    .select(
      db.raw('COUNT(*) as total_assessments'),
      db.raw("COUNT(CASE WHEN action_taken = 'block' THEN 1 END) as blocked_transactions"),
      db.raw("COUNT(CASE WHEN action_taken = 'flag' THEN 1 END) as flagged_transactions"),
      db.raw('AVG(risk_score) as avg_risk_score')
    )
    .first();

  res.json({
    data: {
      summary: transactionStats,
      paymentMethods,
      topMerchants,
      dailyTrend,
      fraudStats,
      period,
    }
  });
}));

// Get compliance reports
router.get('/compliance/reports', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const { reportType, startDate, endDate } = req.query;

  let reportData = {};

  switch (reportType) {
    case 'cbk_monthly':
      reportData = await generateCBKMonthlyReport(db, startDate, endDate);
      break;
    case 'aml_suspicious':
      reportData = await generateAMLSuspiciousReport(db, startDate, endDate);
      break;
    case 'transaction_summary':
      reportData = await generateTransactionSummaryReport(db, startDate, endDate);
      break;
    default:
      throw new ValidationError('Invalid report type');
  }

  res.json({
    data: {
      reportType,
      period: { startDate, endDate },
      ...reportData
    }
  });
}));

// Helper functions for compliance reports
async function generateCBKMonthlyReport(db, startDate, endDate) {
  const transactions = await db('transactions')
    .join('merchants', 'transactions.merchant_id', 'merchants.id')
    .whereBetween('transactions.created_at', [startDate, endDate])
    .where('transactions.status', 'completed')
    .select(
      'merchants.business_name',
      'merchants.business_registration_number',
      'transactions.amount',
      'transactions.currency',
      'transactions.payment_method',
      'transactions.created_at'
    );

  const summary = {
    totalTransactions: transactions.length,
    totalVolume: transactions.reduce((sum, t) => sum + parseFloat(t.amount), 0),
    merchantCount: new Set(transactions.map(t => t.business_name)).size,
  };

  return { transactions, summary };
}

async function generateAMLSuspiciousReport(db, startDate, endDate) {
  const suspiciousTransactions = await db('fraud_logs')
    .join('transactions', 'fraud_logs.transaction_id', 'transactions.id')
    .join('merchants', 'transactions.merchant_id', 'merchants.id')
    .whereBetween('fraud_logs.created_at', [startDate, endDate])
    .where('fraud_logs.risk_score', '>=', 8)
    .select(
      'fraud_logs.*',
      'transactions.reference',
      'transactions.amount',
      'transactions.currency',
      'merchants.business_name'
    );

  return { suspiciousTransactions };
}

async function generateTransactionSummaryReport(db, startDate, endDate) {
  const summary = await db('transactions')
    .whereBetween('created_at', [startDate, endDate])
    .select(
      db.raw('COUNT(*) as total'),
      db.raw("COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed"),
      db.raw("COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed"),
      db.raw('SUM(CASE WHEN status = \'completed\' THEN amount ELSE 0 END) as volume'),
      'payment_method'
    )
    .groupBy('payment_method');

  return { summary };
}

module.exports = router;