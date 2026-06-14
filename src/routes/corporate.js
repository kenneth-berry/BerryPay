const express = require('express');
const Joi = require('joi');
const { asyncHandler, ValidationError, NotFoundError, ForbiddenError } = require('../middleware/error');
const { requireRole } = require('../middleware/auth');
const { getDatabase } = require('../database/connection');
const { logAuditEvent } = require('../utils/logger');
const { invoiceService } = require('../services/invoice-service');

const router = express.Router();

// Validation schemas
const createClientSchema = Joi.object({
  companyName: Joi.string().min(2).max(100).required(),
  companyEmail: Joi.string().email().required(),
  companyPhone: Joi.string().min(10).max(15).required(),
  companyRegistration: Joi.string().max(50).required(),
  taxId: Joi.string().max(50),
  companyAddress: Joi.string().min(10).max(500).required(),
  contactPerson: Joi.string().min(2).max(100).required(),
  contactEmail: Joi.string().email().required(),
  contactPhone: Joi.string().min(10).max(15).required(),
  creditLimit: Joi.number().min(0).default(50000),
  paymentTerms: Joi.string().valid('NET15', 'NET30', 'NET60', 'NET90').default('NET30'),
  gracePeriodDays: Joi.number().min(0).max(30).default(7),
});

const updateClientSchema = Joi.object({
  companyName: Joi.string().min(2).max(100),
  companyEmail: Joi.string().email(),
  companyPhone: Joi.string().min(10).max(15),
  companyAddress: Joi.string().min(10).max(500),
  contactPerson: Joi.string().min(2).max(100),
  contactEmail: Joi.string().email(),
  contactPhone: Joi.string().min(10).max(15),
  creditLimit: Joi.number().min(0),
  paymentTerms: Joi.string().valid('NET15', 'NET30', 'NET60', 'NET90'),
  gracePeriodDays: Joi.number().min(0).max(30),
  active: Joi.boolean(),
});

const createInvoiceSchema = Joi.object({
  corporateClientId: Joi.string().uuid().required(),
  amount: Joi.number().positive().required(),
  currency: Joi.string().length(3).required(),
  description: Joi.string().max(500).required(),
  lineItems: Joi.array().items(Joi.object({
    description: Joi.string().required(),
    quantity: Joi.number().positive().required(),
    unitPrice: Joi.number().positive().required(),
    total: Joi.number().positive().required(),
  })),
  poNumber: Joi.string().max(100),
  dueDate: Joi.date(),
});

// Get all corporate clients for a merchant
router.get('/clients', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 25, 100);
  const offset = (page - 1) * limit;
  const { search, status, paymentTerms } = req.query;

  let query = db('corporate_clients')
    .where('merchant_id', req.merchant.id);

  // Apply filters
  if (search) {
    query = query.where(function() {
      this.where('company_name', 'ilike', `%${search}%`)
          .orWhere('company_email', 'ilike', `%${search}%`)
          .orWhere('company_registration', 'ilike', `%${search}%`);
    });
  }

  if (status) {
    query = query.where('kyb_status', status);
  }

  if (paymentTerms) {
    query = query.where('payment_terms', paymentTerms);
  }

  // Get total count
  const totalCount = await query.clone().count('* as count').first();

  // Get clients with additional stats
  const clients = await query
    .select(
      'corporate_clients.*',
      db.raw('COUNT(invoices.id) as total_invoices'),
      db.raw('SUM(CASE WHEN invoices.status = \'pending\' THEN invoices.amount ELSE 0 END) as pending_amount'),
      db.raw('SUM(CASE WHEN invoices.status = \'overdue\' THEN invoices.amount ELSE 0 END) as overdue_amount')
    )
    .leftJoin('invoices', 'corporate_clients.id', 'invoices.corporate_client_id')
    .groupBy('corporate_clients.id')
    .orderBy('corporate_clients.created_at', 'desc')
    .limit(limit)
    .offset(offset);

  res.json({
    data: {
      clients,
      pagination: {
        page,
        limit,
        total: parseInt(totalCount.count),
        pages: Math.ceil(totalCount.count / limit),
      }
    }
  });
}));

// Get specific corporate client
router.get('/clients/:id', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const clientId = req.params.id;

  const client = await db('corporate_clients')
    .where('id', clientId)
    .where('merchant_id', req.merchant.id)
    .first();

  if (!client) {
    throw new NotFoundError('Corporate client not found');
  }

  // Get client statistics
  const stats = await db('invoices')
    .where('corporate_client_id', clientId)
    .select(
      db.raw('COUNT(*) as total_invoices'),
      db.raw("COUNT(CASE WHEN status = 'paid' THEN 1 END) as paid_invoices"),
      db.raw("COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_invoices"),
      db.raw("COUNT(CASE WHEN status = 'overdue' THEN 1 END) as overdue_invoices"),
      db.raw("SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END) as total_paid"),
      db.raw("SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END) as total_pending"),
      db.raw("SUM(CASE WHEN status = 'overdue' THEN amount ELSE 0 END) as total_overdue")
    )
    .first();

  // Get recent invoices
  const recentInvoices = await db('invoices')
    .where('corporate_client_id', clientId)
    .select('id', 'invoice_number', 'amount', 'currency', 'status', 'due_date', 'created_at')
    .orderBy('created_at', 'desc')
    .limit(10);

  res.json({
    data: {
      client,
      stats,
      recentInvoices,
    }
  });
}));

// Create new corporate client
router.post('/clients', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  const { error, value } = createClientSchema.validate(req.body);
  if (error) {
    throw new ValidationError('Invalid client data', error.details);
  }

  const db = getDatabase();
  
  // Check if client with same registration already exists
  const existingClient = await db('corporate_clients')
    .where('merchant_id', req.merchant.id)
    .where('company_registration', value.companyRegistration)
    .first();

  if (existingClient) {
    throw new ValidationError('A client with this company registration already exists');
  }

  const clientData = {
    merchant_id: req.merchant.id,
    company_name: value.companyName,
    company_email: value.companyEmail,
    company_phone: value.companyPhone,
    company_registration: value.companyRegistration,
    tax_id: value.taxId,
    company_address: value.companyAddress,
    contact_person: value.contactPerson,
    contact_email: value.contactEmail,
    contact_phone: value.contactPhone,
    credit_limit: value.creditLimit,
    payment_terms: value.paymentTerms,
    grace_period_days: value.gracePeriodDays,
    outstanding_balance: 0,
    kyb_status: 'pending',
    risk_score: 5.0,
    active: true,
  };

  const [client] = await db('corporate_clients')
    .insert(clientData)
    .returning('*');

  logAuditEvent(req.user.id, 'corporate_client_created', 'corporate_client', {
    clientId: client.id,
    companyName: client.company_name,
    creditLimit: client.credit_limit,
    ip: req.ip
  });

  res.status(201).json({
    message: 'Corporate client created successfully',
    data: { client }
  });
}));

// Update corporate client
router.put('/clients/:id', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  const { error, value } = updateClientSchema.validate(req.body);
  if (error) {
    throw new ValidationError('Invalid client data', error.details);
  }

  const db = getDatabase();
  const clientId = req.params.id;

  const client = await db('corporate_clients')
    .where('id', clientId)
    .where('merchant_id', req.merchant.id)
    .first();

  if (!client) {
    throw new NotFoundError('Corporate client not found');
  }

  const updateData = {};
  Object.keys(value).forEach(key => {
    if (value[key] !== undefined) {
      const dbKey = key.replace(/([A-Z])/g, '_$1').toLowerCase();
      updateData[dbKey] = value[key];
    }
  });

  const [updatedClient] = await db('corporate_clients')
    .where('id', clientId)
    .update(updateData)
    .returning('*');

  logAuditEvent(req.user.id, 'corporate_client_updated', 'corporate_client', {
    clientId,
    changes: updateData,
    ip: req.ip
  });

  res.json({
    message: 'Corporate client updated successfully',
    data: { client: updatedClient }
  });
}));

// Suspend/reactivate corporate client
router.patch('/clients/:id/status', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  const { active } = req.body;
  
  if (typeof active !== 'boolean') {
    throw new ValidationError('Active status must be a boolean');
  }

  const db = getDatabase();
  const clientId = req.params.id;

  const [updatedClient] = await db('corporate_clients')
    .where('id', clientId)
    .where('merchant_id', req.merchant.id)
    .update({ active })
    .returning('*');

  if (!updatedClient) {
    throw new NotFoundError('Corporate client not found');
  }

  logAuditEvent(req.user.id, 'corporate_client_status_changed', 'corporate_client', {
    clientId,
    active,
    ip: req.ip
  });

  res.json({
    message: `Corporate client ${active ? 'activated' : 'suspended'} successfully`,
    data: { client: updatedClient }
  });
}));

// Get all invoices
router.get('/invoices', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 25, 100);
  const offset = (page - 1) * limit;
  
  const { status, clientId, startDate, endDate, search } = req.query;

  let query = db('invoices')
    .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
    .where('corporate_clients.merchant_id', req.merchant.id);

  // Apply filters
  if (status) query = query.where('invoices.status', status);
  if (clientId) query = query.where('invoices.corporate_client_id', clientId);
  if (startDate) query = query.where('invoices.created_at', '>=', startDate);
  if (endDate) query = query.where('invoices.created_at', '<=', endDate);
  if (search) {
    query = query.where(function() {
      this.where('invoices.invoice_number', 'ilike', `%${search}%`)
          .orWhere('corporate_clients.company_name', 'ilike', `%${search}%`)
          .orWhere('invoices.po_number', 'ilike', `%${search}%`);
    });
  }

  // Get total count
  const totalCount = await query.clone().count('invoices.id as count').first();

  // Get invoices
  const invoices = await query
    .select(
      'invoices.*',
      'corporate_clients.company_name',
      'corporate_clients.contact_person',
      'corporate_clients.payment_terms'
    )
    .orderBy('invoices.created_at', 'desc')
    .limit(limit)
    .offset(offset);

  res.json({
    data: {
      invoices,
      pagination: {
        page,
        limit,
        total: parseInt(totalCount.count),
        pages: Math.ceil(totalCount.count / limit),
      }
    }
  });
}));

// Get specific invoice
router.get('/invoices/:id', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const invoiceId = req.params.id;

  const invoice = await db('invoices')
    .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
    .where('invoices.id', invoiceId)
    .where('corporate_clients.merchant_id', req.merchant.id)
    .select(
      'invoices.*',
      'corporate_clients.company_name',
      'corporate_clients.company_email',
      'corporate_clients.company_phone',
      'corporate_clients.company_address',
      'corporate_clients.contact_person',
      'corporate_clients.contact_email',
      'corporate_clients.contact_phone',
      'corporate_clients.payment_terms'
    )
    .first();

  if (!invoice) {
    throw new NotFoundError('Invoice not found');
  }

  // Get payment history for this invoice
  const payments = await db('transactions')
    .where('merchant_id', req.merchant.id)
    .where(function() {
      this.whereJsonPath('metadata', '$.invoiceId', '=', invoiceId)
          .orWhere('external_reference', invoice.invoice_number);
    })
    .where('status', 'completed')
    .select('id', 'amount', 'currency', 'processed_at', 'payment_method')
    .orderBy('processed_at', 'desc');

  res.json({
    data: {
      invoice,
      payments,
    }
  });
}));

// Create new invoice
router.post('/invoices', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  const { error, value } = createInvoiceSchema.validate(req.body);
  if (error) {
    throw new ValidationError('Invalid invoice data', error.details);
  }

  const db = getDatabase();

  // Verify corporate client exists and belongs to merchant
  const client = await db('corporate_clients')
    .where('id', value.corporateClientId)
    .where('merchant_id', req.merchant.id)
    .where('active', true)
    .first();

  if (!client) {
    throw new NotFoundError('Corporate client not found or inactive');
  }

  // Check credit limit
  if (client.outstanding_balance + value.amount > client.credit_limit) {
    throw new ForbiddenError('Invoice amount would exceed client credit limit');
  }

  // Create invoice using invoice service
  const invoice = await invoiceService.create({
    merchantId: req.merchant.id,
    corporateClientId: value.corporateClientId,
    amount: value.amount,
    currency: value.currency,
    description: value.description,
    lineItems: value.lineItems,
    poNumber: value.poNumber,
    dueDate: value.dueDate,
  });

  // Update client's outstanding balance
  await db('corporate_clients')
    .where('id', value.corporateClientId)
    .increment('outstanding_balance', value.amount);

  logAuditEvent(req.user.id, 'invoice_created', 'invoice', {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
    amount: invoice.amount,
    clientId: value.corporateClientId,
    ip: req.ip
  });

  res.status(201).json({
    message: 'Invoice created successfully',
    data: { invoice }
  });
}));

// Mark invoice as sent
router.patch('/invoices/:id/send', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  const db = getDatabase();
  const invoiceId = req.params.id;

  const invoice = await db('invoices')
    .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
    .where('invoices.id', invoiceId)
    .where('corporate_clients.merchant_id', req.merchant.id)
    .select('invoices.*', 'corporate_clients.contact_email')
    .first();

  if (!invoice) {
    throw new NotFoundError('Invoice not found');
  }

  if (invoice.status !== 'pending') {
    throw new ValidationError('Only pending invoices can be sent');
  }

  // Update invoice status
  const [updatedInvoice] = await db('invoices')
    .where('id', invoiceId)
    .update({
      status: 'sent',
      sent_at: new Date(),
    })
    .returning('*');

  // In production, send email notification here
  // await sendInvoiceEmail(invoice.contact_email, updatedInvoice);

  logAuditEvent(req.user.id, 'invoice_sent', 'invoice', {
    invoiceId,
    invoiceNumber: invoice.invoice_number,
    recipientEmail: invoice.contact_email,
    ip: req.ip
  });

  res.json({
    message: 'Invoice sent successfully',
    data: { invoice: updatedInvoice }
  });
}));

// Cancel invoice
router.patch('/invoices/:id/cancel', requireRole(['owner', 'admin']), asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const db = getDatabase();
  const invoiceId = req.params.id;

  const invoice = await db('invoices')
    .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
    .where('invoices.id', invoiceId)
    .where('corporate_clients.merchant_id', req.merchant.id)
    .select('invoices.*')
    .first();

  if (!invoice) {
    throw new NotFoundError('Invoice not found');
  }

  if (!['pending', 'sent'].includes(invoice.status)) {
    throw new ValidationError('Only pending or sent invoices can be cancelled');
  }

  // Update invoice status
  const [updatedInvoice] = await db('invoices')
    .where('id', invoiceId)
    .update({
      status: 'cancelled',
      description: invoice.description + (reason ? ` (Cancelled: ${reason})` : ' (Cancelled)'),
    })
    .returning('*');

  // Reduce client's outstanding balance
  await db('corporate_clients')
    .where('id', invoice.corporate_client_id)
    .decrement('outstanding_balance', invoice.amount);

  logAuditEvent(req.user.id, 'invoice_cancelled', 'invoice', {
    invoiceId,
    invoiceNumber: invoice.invoice_number,
    reason,
    ip: req.ip
  });

  res.json({
    message: 'Invoice cancelled successfully',
    data: { invoice: updatedInvoice }
  });
}));

// Get aging report
router.get('/reports/aging', asyncHandler(async (req, res) => {
  const db = getDatabase();

  const agingData = await db('invoices')
    .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
    .where('corporate_clients.merchant_id', req.merchant.id)
    .where('invoices.status', 'in', ['sent', 'overdue'])
    .select(
      'corporate_clients.id as client_id',
      'corporate_clients.company_name',
      'corporate_clients.contact_person',
      'corporate_clients.payment_terms',
      db.raw('COUNT(invoices.id) as total_invoices'),
      db.raw('SUM(invoices.amount) as total_amount'),
      db.raw("SUM(CASE WHEN invoices.due_date >= NOW() THEN invoices.amount ELSE 0 END) as current_amount"),
      db.raw("SUM(CASE WHEN invoices.due_date < NOW() AND invoices.due_date >= NOW() - INTERVAL '30 days' THEN invoices.amount ELSE 0 END) as days_30"),
      db.raw("SUM(CASE WHEN invoices.due_date < NOW() - INTERVAL '30 days' AND invoices.due_date >= NOW() - INTERVAL '60 days' THEN invoices.amount ELSE 0 END) as days_60"),
      db.raw("SUM(CASE WHEN invoices.due_date < NOW() - INTERVAL '60 days' AND invoices.due_date >= NOW() - INTERVAL '90 days' THEN invoices.amount ELSE 0 END) as days_90"),
      db.raw("SUM(CASE WHEN invoices.due_date < NOW() - INTERVAL '90 days' THEN invoices.amount ELSE 0 END) as days_90_plus")
    )
    .groupBy('corporate_clients.id', 'corporate_clients.company_name', 'corporate_clients.contact_person', 'corporate_clients.payment_terms')
    .having(db.raw('SUM(invoices.amount) > 0'))
    .orderBy('total_amount', 'desc');

  res.json({
    data: { agingData }
  });
}));

// Get corporate billing analytics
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

  // Invoice statistics
  const invoiceStats = await db('invoices')
    .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
    .where('corporate_clients.merchant_id', req.merchant.id)
    .whereRaw(dateFilter)
    .select(
      db.raw('COUNT(*) as total_invoices'),
      db.raw("COUNT(CASE WHEN invoices.status = 'paid' THEN 1 END) as paid_invoices"),
      db.raw("COUNT(CASE WHEN invoices.status = 'overdue' THEN 1 END) as overdue_invoices"),
      db.raw('SUM(invoices.amount) as total_invoiced'),
      db.raw("SUM(CASE WHEN invoices.status = 'paid' THEN invoices.amount ELSE 0 END) as total_collected"),
      db.raw("SUM(CASE WHEN invoices.status = 'overdue' THEN invoices.amount ELSE 0 END) as total_overdue"),
      db.raw('AVG(invoices.amount) as average_invoice_value')
    )
    .first();

  // Top clients by invoice value
  const topClients = await db('invoices')
    .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
    .where('corporate_clients.merchant_id', req.merchant.id)
    .whereRaw(dateFilter)
    .select(
      'corporate_clients.company_name',
      db.raw('COUNT(invoices.id) as invoice_count'),
      db.raw('SUM(invoices.amount) as total_amount'),
      db.raw("SUM(CASE WHEN invoices.status = 'paid' THEN invoices.amount ELSE 0 END) as paid_amount")
    )
    .groupBy('corporate_clients.id', 'corporate_clients.company_name')
    .orderBy('total_amount', 'desc')
    .limit(10);

  // Payment terms distribution
  const paymentTermsDistribution = await db('corporate_clients')
    .where('merchant_id', req.merchant.id)
    .where('active', true)
    .select('payment_terms')
    .count('* as count')
    .groupBy('payment_terms');

  res.json({
    data: {
      summary: invoiceStats,
      topClients,
      paymentTermsDistribution,
      period,
    }
  });
}));

module.exports = router;