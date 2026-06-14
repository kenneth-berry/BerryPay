const express = require('express');
const Joi = require('joi');
const multer = require('multer');
const { asyncHandler, ValidationError, NotFoundError } = require('../middleware/error');
const { requireRole } = require('../middleware/auth');
const { getDatabase } = require('../database/connection');
const { logAuditEvent } = require('../utils/logger');
const { cache } = require('../cache/redis');

const router = express.Router();

// File upload configuration
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: parseInt(process.env.MAX_FILE_SIZE) || 5 * 1024 * 1024, // 5MB
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = (process.env.ALLOWED_FILE_TYPES || 'jpg,jpeg,png,pdf,doc,docx').split(',');
    const fileExtension = file.originalname.split('.').pop().toLowerCase();
    
    if (allowedTypes.includes(fileExtension)) {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed'), false);
    }
  }
});

// Validation schemas
const updateProfileSchema = Joi.object({
  businessName: Joi.string().min(2).max(100),
  businessPhone: Joi.string().min(10).max(15),
  businessAddress: Joi.string().min(10).max(500),
  businessRegistrationNumber: Joi.string().max(50),
  webhookUrls: Joi.object({
    payment_success: Joi.string().uri(),
    payment_failed: Joi.string().uri(),
    refund_processed: Joi.string().uri(),
    invoice_paid: Joi.string().uri(),
  }),
  settings: Joi.object({
    emailNotifications: Joi.boolean(),
    smsNotifications: Joi.boolean(),
    autoSettlement: Joi.boolean(),
    settlementSchedule: Joi.string().valid('daily', 'weekly', 'monthly'),
    minimumSettlementAmount: Joi.number().min(0),
  }),
});

// Get merchant profile
router.get('/profile', asyncHandler(async (req, res) => {
  const db = getDatabase();
  
  const merchant = await db('merchants')
    .where('id', req.merchant.id)
    .first();

  if (!merchant) {
    throw new NotFoundError('Merchant not found');
  }

  // Get wallets
  const wallets = await db('wallets')
    .where('merchant_id', merchant.id)
    .select('currency', 'available_balance', 'pending_balance', 'reserved_balance', 'settlement_schedule', 'auto_settlement');

  // Get recent transactions count
  const transactionStats = await db('transactions')
    .where('merchant_id', merchant.id)
    .select(
      db.raw('COUNT(*) as total'),
      db.raw("COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed"),
      db.raw("COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed"),
      db.raw("COUNT(CASE WHEN created_at >= NOW() - INTERVAL '30 days' THEN 1 END) as last_30_days")
    )
    .first();

  res.json({
    data: {
      merchant: {
        id: merchant.id,
        businessName: merchant.business_name,
        businessEmail: merchant.business_email,
        businessPhone: merchant.business_phone,
        businessAddress: merchant.business_address,
        businessType: merchant.business_type,
        businessRegistrationNumber: merchant.business_registration_number,
        country: merchant.country,
        currency: merchant.currency,
        kybStatus: merchant.kyb_status,
        kybNotes: merchant.kyb_notes,
        sandboxMode: merchant.sandbox_mode,
        liveMode: merchant.live_mode,
        transactionFeePercentage: merchant.transaction_fee_percentage,
        fixedFeeAmount: merchant.fixed_fee_amount,
        webhookUrls: merchant.webhook_urls,
        settings: merchant.settings,
        active: merchant.active,
        createdAt: merchant.created_at,
      },
      wallets,
      stats: transactionStats,
    }
  });
}));

// Update merchant profile
router.put('/profile', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  const { error, value } = updateProfileSchema.validate(req.body);
  if (error) {
    throw new ValidationError('Invalid profile data', error.details);
  }

  const db = getDatabase();
  
  const updateData = {};
  if (value.businessName) updateData.business_name = value.businessName;
  if (value.businessPhone) updateData.business_phone = value.businessPhone;
  if (value.businessAddress) updateData.business_address = value.businessAddress;
  if (value.businessRegistrationNumber) updateData.business_registration_number = value.businessRegistrationNumber;
  if (value.webhookUrls) updateData.webhook_urls = value.webhookUrls;
  if (value.settings) updateData.settings = value.settings;

  const [updatedMerchant] = await db('merchants')
    .where('id', req.merchant.id)
    .update(updateData)
    .returning('*');

  logAuditEvent(req.user.id, 'profile_updated', 'merchant', {
    merchantId: req.merchant.id,
    changes: updateData,
    ip: req.ip
  });

  res.json({
    message: 'Profile updated successfully',
    data: {
      merchant: {
        id: updatedMerchant.id,
        businessName: updatedMerchant.business_name,
        businessEmail: updatedMerchant.business_email,
        businessPhone: updatedMerchant.business_phone,
        businessAddress: updatedMerchant.business_address,
        businessRegistrationNumber: updatedMerchant.business_registration_number,
        webhookUrls: updatedMerchant.webhook_urls,
        settings: updatedMerchant.settings,
      }
    }
  });
}));

// Upload KYB documents
router.post('/kyb/upload', requireRole(['owner', 'admin']), upload.array('documents', 5), asyncHandler(async (req, res) => {
  if (!req.files || req.files.length === 0) {
    throw new ValidationError('At least one document is required');
  }

  const db = getDatabase();
  const documents = [];

  // In a real implementation, you would upload files to cloud storage (AWS S3, Google Cloud, etc.)
  // For now, we'll just simulate storing file metadata
  for (const file of req.files) {
    const documentId = require('uuid').v4();
    const documentUrl = `/uploads/kyb/${req.merchant.id}/${documentId}_${file.originalname}`;
    
    documents.push({
      id: documentId,
      filename: file.originalname,
      size: file.size,
      mimetype: file.mimetype,
      url: documentUrl,
      uploadedAt: new Date().toISOString(),
    });

    // Here you would save the file to your storage service
    // await saveFileToStorage(file.buffer, documentUrl);
  }

  // Update merchant with document references
  const currentDocuments = req.merchant.business_documents || [];
  const updatedDocuments = [...currentDocuments, ...documents];

  await db('merchants')
    .where('id', req.merchant.id)
    .update({ 
      business_documents: JSON.stringify(updatedDocuments),
      kyb_status: 'under_review'
    });

  logAuditEvent(req.user.id, 'kyb_documents_uploaded', 'merchant', {
    merchantId: req.merchant.id,
    documentCount: documents.length,
    ip: req.ip
  });

  res.json({
    message: 'Documents uploaded successfully',
    data: {
      documents: documents.map(doc => ({
        id: doc.id,
        filename: doc.filename,
        size: doc.size,
        uploadedAt: doc.uploadedAt,
      }))
    }
  });
}));

// Get API credentials
router.get('/api-credentials', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  res.json({
    data: {
      apiKey: req.merchant.api_key,
      sandboxMode: req.merchant.sandbox_mode,
      liveMode: req.merchant.live_mode,
    }
  });
}));

// Regenerate API key
router.post('/api-credentials/regenerate', requireRole(['owner']), asyncHandler(async (req, res) => {
  const { generateApiCredentials } = require('../middleware/auth');
  const { apiKey, apiSecret } = generateApiCredentials();

  const db = getDatabase();
  await db('merchants')
    .where('id', req.merchant.id)
    .update({
      api_key: apiKey,
      api_secret: apiSecret,
    });

  // Clear cached API key
  await cache.del(`api_key:${req.merchant.api_key}`);

  logAuditEvent(req.user.id, 'api_key_regenerated', 'merchant', {
    merchantId: req.merchant.id,
    ip: req.ip
  });

  res.json({
    message: 'API credentials regenerated successfully',
    data: {
      apiKey,
      apiSecret,
    }
  });
}));

// Get transaction history
router.get('/transactions', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 25, 100);
  const offset = (page - 1) * limit;

  const { status, type, paymentMethod, startDate, endDate } = req.query;

  let query = db('transactions')
    .where('merchant_id', req.merchant.id);

  // Apply filters
  if (status) query = query.where('status', status);
  if (type) query = query.where('type', type);
  if (paymentMethod) query = query.where('payment_method', paymentMethod);
  if (startDate) query = query.where('created_at', '>=', startDate);
  if (endDate) query = query.where('created_at', '<=', endDate);

  // Get total count
  const totalCount = await query.clone().count('* as count').first();
  
  // Get transactions
  const transactions = await query
    .select(
      'id', 'reference', 'amount', 'currency', 'payment_method',
      'status', 'type', 'description', 'customer_details',
      'fee_amount', 'processed_at', 'created_at'
    )
    .orderBy('created_at', 'desc')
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
  
  const transaction = await db('transactions')
    .where('id', req.params.id)
    .where('merchant_id', req.merchant.id)
    .first();

  if (!transaction) {
    throw new NotFoundError('Transaction not found');
  }

  res.json({
    data: { transaction }
  });
}));

// Get settlement history
router.get('/settlements', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 25, 100);
  const offset = (page - 1) * limit;

  const settlements = await db('settlements')
    .where('merchant_id', req.merchant.id)
    .select(
      'id', 'reference', 'amount', 'currency', 'status',
      'bank_details', 'initiated_at', 'completed_at', 'failure_reason'
    )
    .orderBy('initiated_at', 'desc')
    .limit(limit)
    .offset(offset);

  const totalCount = await db('settlements')
    .where('merchant_id', req.merchant.id)
    .count('* as count')
    .first();

  res.json({
    data: {
      settlements,
      pagination: {
        page,
        limit,
        total: parseInt(totalCount.count),
        pages: Math.ceil(totalCount.count / limit),
      }
    }
  });
}));

// Get analytics/dashboard data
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

  // Transaction statistics
  const transactionStats = await db('transactions')
    .where('merchant_id', req.merchant.id)
    .whereRaw(dateFilter)
    .select(
      db.raw('COUNT(*) as total_transactions'),
      db.raw("COUNT(CASE WHEN status = 'completed' THEN 1 END) as successful_transactions"),
      db.raw("COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_transactions"),
      db.raw("SUM(CASE WHEN status = 'completed' THEN amount ELSE 0 END) as total_volume"),
      db.raw("SUM(CASE WHEN status = 'completed' THEN fee_amount ELSE 0 END) as total_fees"),
      db.raw("AVG(CASE WHEN status = 'completed' THEN amount END) as average_transaction_value")
    )
    .first();

  // Payment method breakdown
  const paymentMethods = await db('transactions')
    .where('merchant_id', req.merchant.id)
    .where('status', 'completed')
    .whereRaw(dateFilter)
    .select('payment_method')
    .count('* as count')
    .sum('amount as volume')
    .groupBy('payment_method');

  // Daily transaction trend
  const dailyTrend = await db('transactions')
    .where('merchant_id', req.merchant.id)
    .whereRaw(dateFilter)
    .select(
      db.raw("DATE(created_at) as date"),
      db.raw('COUNT(*) as transactions'),
      db.raw("SUM(CASE WHEN status = 'completed' THEN amount ELSE 0 END) as volume")
    )
    .groupBy(db.raw('DATE(created_at)'))
    .orderBy('date');

  res.json({
    data: {
      summary: transactionStats,
      paymentMethods,
      dailyTrend,
      period,
    }
  });
}));

module.exports = router;