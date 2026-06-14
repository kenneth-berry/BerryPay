const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const { securityService } = require('../services/security-service');
const { fraudDetectionService } = require('../services/fraud-detection');
const { logger } = require('../utils/logger');
const db = require('../config/database');

const resolvers = {
  // Custom scalars
  Date: require('graphql-date'),
  JSON: require('graphql-type-json'),
  Upload: require('graphql-upload/GraphQLUpload'),

  Query: {
    // Authentication
    me: async (_, __, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      const userRecord = await db.query(
        'SELECT * FROM users WHERE id = $1',
        [user.id]
      );
      
      return userRecord.rows[0];
    },

    // Merchants
    merchant: async (_, { id }, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      let query = 'SELECT * FROM merchants WHERE id = $1';
      let params = [id];
      
      // Regular merchants can only view their own data
      if (user.role !== 'ADMIN') {
        query += ' AND user_id = $2';
        params.push(user.id);
      }
      
      const result = await db.query(query, params);
      return result.rows[0];
    },

    merchants: async (_, { limit = 50, offset = 0, search }, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      let query = 'SELECT * FROM merchants';
      let params = [];
      
      if (search) {
        query += ' WHERE business_name ILIKE $1 OR email ILIKE $1';
        params.push(`%${search}%`);
      }
      
      query += ' ORDER BY created_at DESC LIMIT $' + (params.length + 1) + ' OFFSET $' + (params.length + 2);
      params.push(limit, offset);
      
      const result = await db.query(query, params);
      return result.rows;
    },

    // Payments
    payment: async (_, { id }, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      let query = 'SELECT * FROM payments WHERE id = $1';
      let params = [id];
      
      // Regular merchants can only view their own payments
      if (user.role !== 'ADMIN') {
        query += ' AND merchant_id IN (SELECT id FROM merchants WHERE user_id = $2)';
        params.push(user.id);
      }
      
      const result = await db.query(query, params);
      return result.rows[0];
    },

    payments: async (_, { filter = {}, limit = 50, offset = 0 }, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      let query = 'SELECT * FROM payments WHERE 1=1';
      let params = [];
      let paramCount = 0;
      
      // Regular merchants can only view their own payments
      if (user.role !== 'ADMIN') {
        paramCount++;
        query += ` AND merchant_id IN (SELECT id FROM merchants WHERE user_id = $${paramCount})`;
        params.push(user.id);
      }
      
      // Apply filters
      if (filter.merchantId) {
        paramCount++;
        query += ` AND merchant_id = $${paramCount}`;
        params.push(filter.merchantId);
      }
      
      if (filter.status && filter.status.length > 0) {
        paramCount++;
        query += ` AND status = ANY($${paramCount})`;
        params.push(filter.status);
      }
      
      if (filter.startDate) {
        paramCount++;
        query += ` AND created_at >= $${paramCount}`;
        params.push(filter.startDate);
      }
      
      if (filter.endDate) {
        paramCount++;
        query += ` AND created_at <= $${paramCount}`;
        params.push(filter.endDate);
      }
      
      if (filter.minAmount) {
        paramCount++;
        query += ` AND amount >= $${paramCount}`;
        params.push(filter.minAmount);
      }
      
      if (filter.maxAmount) {
        paramCount++;
        query += ` AND amount <= $${paramCount}`;
        params.push(filter.maxAmount);
      }
      
      query += ` ORDER BY created_at DESC LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}`;
      params.push(limit, offset);
      
      const result = await db.query(query, params);
      return result.rows;
    },

    // Corporate clients
    corporateClient: async (_, { id }, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      const result = await db.query(
        'SELECT * FROM corporate_clients WHERE id = $1',
        [id]
      );
      
      return result.rows[0];
    },

    corporateClients: async (_, { limit = 50, offset = 0 }, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      const result = await db.query(
        'SELECT * FROM corporate_clients ORDER BY created_at DESC LIMIT $1 OFFSET $2',
        [limit, offset]
      );
      
      return result.rows;
    },

    // Analytics
    transactionAnalytics: async (_, { filter }, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      let baseQuery = 'FROM payments WHERE 1=1';
      let params = [];
      let paramCount = 0;
      
      // Regular merchants can only view their own analytics
      if (user.role !== 'ADMIN') {
        paramCount++;
        baseQuery += ` AND merchant_id IN (SELECT id FROM merchants WHERE user_id = $${paramCount})`;
        params.push(user.id);
      }
      
      // Apply filters
      if (filter.merchantId) {
        paramCount++;
        baseQuery += ` AND merchant_id = $${paramCount}`;
        params.push(filter.merchantId);
      }
      
      if (filter.startDate) {
        paramCount++;
        baseQuery += ` AND created_at >= $${paramCount}`;
        params.push(filter.startDate);
      }
      
      if (filter.endDate) {
        paramCount++;
        baseQuery += ` AND created_at <= $${paramCount}`;
        params.push(filter.endDate);
      }
      
      // Get basic statistics
      const statsResult = await db.query(`
        SELECT 
          COUNT(*) as total_count,
          COALESCE(SUM(amount), 0) as total_volume,
          COALESCE(AVG(amount), 0) as average_value,
          COALESCE(COUNT(*) FILTER (WHERE status = 'SUCCESS')::float / NULLIF(COUNT(*), 0), 0) as success_rate
        ${baseQuery}
      `, params);
      
      // Get status breakdown
      const statusResult = await db.query(`
        SELECT 
          status,
          COUNT(*) as count,
          COALESCE(SUM(amount), 0) as volume
        ${baseQuery}
        GROUP BY status
      `, params);
      
      // Get method breakdown
      const methodResult = await db.query(`
        SELECT 
          payment_method as method,
          COUNT(*) as count,
          COALESCE(SUM(amount), 0) as volume
        ${baseQuery}
        GROUP BY payment_method
      `, params);
      
      return {
        totalCount: parseInt(statsResult.rows[0].total_count),
        totalVolume: parseFloat(statsResult.rows[0].total_volume),
        averageValue: parseFloat(statsResult.rows[0].average_value),
        successRate: parseFloat(statsResult.rows[0].success_rate),
        byStatus: statusResult.rows,
        byMethod: methodResult.rows,
        byCountry: [], // Implement based on customer data
        timeline: [], // Implement time-series data
      };
    },

    // Fraud alerts
    fraudAlert: async (_, { id }, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      const result = await db.query(
        'SELECT * FROM fraud_alerts WHERE id = $1',
        [id]
      );
      
      return result.rows[0];
    },

    fraudAlerts: async (_, { status, riskLevel, limit = 50, offset = 0 }, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      let query = 'SELECT * FROM fraud_alerts WHERE 1=1';
      let params = [];
      let paramCount = 0;
      
      if (status) {
        paramCount++;
        query += ` AND status = $${paramCount}`;
        params.push(status);
      }
      
      if (riskLevel) {
        paramCount++;
        query += ` AND risk_level = $${paramCount}`;
        params.push(riskLevel);
      }
      
      query += ` ORDER BY created_at DESC LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}`;
      params.push(limit, offset);
      
      const result = await db.query(query, params);
      return result.rows;
    },

    // System stats
    systemStats: async (_, __, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      const merchantsResult = await db.query(`
        SELECT 
          COUNT(*) as total_merchants,
          COUNT(*) FILTER (WHERE is_active = true) as active_merchants
        FROM merchants
      `);
      
      const transactionsResult = await db.query(`
        SELECT 
          COUNT(*) as total_transactions,
          COALESCE(SUM(amount), 0) as total_volume
        FROM payments
      `);
      
      const alertsResult = await db.query(`
        SELECT * FROM fraud_alerts 
        WHERE created_at > NOW() - INTERVAL '24 hours'
        ORDER BY created_at DESC
        LIMIT 10
      `);
      
      return {
        totalMerchants: parseInt(merchantsResult.rows[0].total_merchants),
        activeMerchants: parseInt(merchantsResult.rows[0].active_merchants),
        totalTransactions: parseInt(transactionsResult.rows[0].total_transactions),
        totalVolume: parseFloat(transactionsResult.rows[0].total_volume),
        systemHealth: {
          status: 'HEALTHY',
          uptime: process.uptime(),
          responseTime: 0.1,
          errorRate: 0.01,
          databaseConnections: 10,
          redisConnections: 5,
        },
        recentAlerts: alertsResult.rows,
      };
    },

    // Webhooks
    webhookEndpoints: async (_, { merchantId }, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      // Regular merchants can only view their own webhooks
      if (user.role !== 'ADMIN') {
        const merchant = await db.query(
          'SELECT id FROM merchants WHERE user_id = $1',
          [user.id]
        );
        
        if (!merchant.rows.length || merchant.rows[0].id !== merchantId) {
          throw new Error('Access denied');
        }
      }
      
      const result = await db.query(
        'SELECT * FROM webhook_endpoints WHERE merchant_id = $1',
        [merchantId]
      );
      
      return result.rows;
    },
  },

  Mutation: {
    // Authentication
    login: async (_, { input }) => {
      const { email, password, rememberMe } = input;
      
      const userResult = await db.query(
        'SELECT * FROM users WHERE email = $1 AND is_active = true',
        [email]
      );
      
      if (!userResult.rows.length) {
        throw new Error('Invalid credentials');
      }
      
      const user = userResult.rows[0];
      const isValidPassword = await bcrypt.compare(password, user.password_hash);
      
      if (!isValidPassword) {
        // Log failed login attempt
        logger.warn('Failed login attempt', { 
          email: securityService.maskEmail(email),
          ip: 'request.ip' 
        });
        throw new Error('Invalid credentials');
      }
      
      // Generate JWT token
      const expiresIn = rememberMe ? 7 * 24 * 60 * 60 : 24 * 60 * 60; // 7 days or 1 day
      const token = jwt.sign(
        { id: user.id, email: user.email, role: user.role },
        process.env.JWT_SECRET,
        { expiresIn }
      );
      
      // Update last login
      await db.query(
        'UPDATE users SET last_login = NOW() WHERE id = $1',
        [user.id]
      );
      
      logger.info('User logged in', { 
        userId: user.id,
        email: securityService.maskEmail(email)
      });
      
      return {
        token,
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
          isActive: user.is_active,
          createdAt: user.created_at,
          updatedAt: user.updated_at,
        },
        expiresIn,
      };
    },

    register: async (_, { input }) => {
      const { email, password, firstName, lastName, phone, businessName, businessType, country } = input;
      
      // Check if user already exists
      const existingUser = await db.query(
        'SELECT id FROM users WHERE email = $1',
        [email]
      );
      
      if (existingUser.rows.length) {
        throw new Error('User with this email already exists');
      }
      
      // Hash password
      const saltRounds = 12;
      const passwordHash = await bcrypt.hash(password, saltRounds);
      
      const client = await db.getClient();
      
      try {
        await client.query('BEGIN');
        
        // Create user
        const userResult = await client.query(`
          INSERT INTO users (email, password_hash, role, is_active)
          VALUES ($1, $2, $3, $4)
          RETURNING *
        `, [email, passwordHash, businessName ? 'MERCHANT' : 'CUSTOMER', true]);
        
        const user = userResult.rows[0];
        
        // Create user profile
        await client.query(`
          INSERT INTO user_profiles (user_id, first_name, last_name, phone, country, business_name, business_type)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [user.id, firstName, lastName, phone, country, businessName, businessType]);
        
        // If merchant, create merchant record
        if (businessName) {
          await client.query(`
            INSERT INTO merchants (user_id, business_name, business_type, country, kyb_status, is_active)
            VALUES ($1, $2, $3, $4, $5, $6)
          `, [user.id, businessName, businessType, country, 'PENDING', true]);
        }
        
        await client.query('COMMIT');
        
        // Generate JWT token
        const token = jwt.sign(
          { id: user.id, email: user.email, role: user.role },
          process.env.JWT_SECRET,
          { expiresIn: '24h' }
        );
        
        logger.info('New user registered', { 
          userId: user.id,
          email: securityService.maskEmail(email),
          role: user.role
        });
        
        return {
          token,
          user: {
            id: user.id,
            email: user.email,
            role: user.role,
            isActive: user.is_active,
            createdAt: user.created_at,
            updatedAt: user.updated_at,
          },
          expiresIn: 86400,
        };
        
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    // Payment processing
    processPayment: async (_, { input }, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      const {
        merchantId,
        amount,
        currency,
        paymentMethod,
        description,
        reference,
        metadata,
        customerDetails,
        paymentDetails
      } = input;
      
      // Verify merchant access
      if (user.role !== 'ADMIN') {
        const merchant = await db.query(
          'SELECT id FROM merchants WHERE id = $1 AND user_id = $2',
          [merchantId, user.id]
        );
        
        if (!merchant.rows.length) {
          throw new Error('Access denied');
        }
      }
      
      // Run fraud detection
      const fraudCheck = await fraudDetectionService.assessTransaction({
        merchantId,
        amount,
        currency,
        paymentMethod,
        customerDetails,
        paymentDetails,
        metadata: {
          ...metadata,
          userAgent: 'request.headers.userAgent',
          ipAddress: 'request.ip',
        }
      });
      
      if (fraudCheck.action === 'BLOCK') {
        throw new Error('Transaction blocked due to fraud risk');
      }
      
      const client = await db.getClient();
      
      try {
        await client.query('BEGIN');
        
        // Create payment record
        const paymentResult = await client.query(`
          INSERT INTO payments (
            merchant_id, amount, currency, status, payment_method,
            description, reference, metadata, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
          RETURNING *
        `, [
          merchantId, amount, currency, 'PENDING', paymentMethod,
          description, reference, JSON.stringify(metadata)
        ]);
        
        const payment = paymentResult.rows[0];
        
        // Create fraud alert if high risk
        if (fraudCheck.riskLevel === 'HIGH' || fraudCheck.riskLevel === 'CRITICAL') {
          await client.query(`
            INSERT INTO fraud_alerts (
              transaction_id, risk_score, risk_level, reasons, status, created_at
            ) VALUES ($1, $2, $3, $4, $5, NOW())
          `, [
            payment.id,
            fraudCheck.riskScore,
            fraudCheck.riskLevel,
            JSON.stringify(fraudCheck.reasons),
            fraudCheck.action === 'REVIEW' ? 'UNDER_REVIEW' : 'OPEN'
          ]);
        }
        
        // Process payment based on method
        let paymentStatus = 'PROCESSING';
        
        if (fraudCheck.action === 'REVIEW') {
          paymentStatus = 'PENDING';
        } else {
          // Simulate payment processing
          // In production, integrate with actual payment processors
          const processingSuccess = Math.random() > 0.1; // 90% success rate
          paymentStatus = processingSuccess ? 'SUCCESS' : 'FAILED';
        }
        
        // Update payment status
        await client.query(
          'UPDATE payments SET status = $1, updated_at = NOW() WHERE id = $2',
          [paymentStatus, payment.id]
        );
        
        // Add to payment timeline
        await client.query(`
          INSERT INTO payment_timeline (payment_id, status, timestamp, message, actor)
          VALUES ($1, $2, NOW(), $3, $4)
        `, [payment.id, paymentStatus, `Payment ${paymentStatus.toLowerCase()}`, 'SYSTEM']);
        
        await client.query('COMMIT');
        
        logger.info('Payment processed', {
          paymentId: payment.id,
          merchantId,
          amount,
          status: paymentStatus,
          riskScore: fraudCheck.riskScore
        });
        
        return {
          ...payment,
          status: paymentStatus,
        };
        
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    // Fraud management
    reviewFraudAlert: async (_, { id, action, notes }, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      const result = await db.query(`
        UPDATE fraud_alerts 
        SET status = 'RESOLVED', action = $1, reviewed_by = $2, reviewed_at = NOW(), notes = $3
        WHERE id = $4
        RETURNING *
      `, [action, user.id, notes, id]);
      
      if (!result.rows.length) {
        throw new Error('Fraud alert not found');
      }
      
      const alert = result.rows[0];
      
      // Update related payment if needed
      if (action === 'BLOCK') {
        await db.query(
          'UPDATE payments SET status = $1 WHERE id = $2',
          ['CANCELLED', alert.transaction_id]
        );
      } else if (action === 'ALLOW') {
        await db.query(
          'UPDATE payments SET status = $1 WHERE id = $2 AND status = $3',
          ['PROCESSING', alert.transaction_id, 'PENDING']
        );
      }
      
      logger.info('Fraud alert reviewed', {
        alertId: id,
        action,
        reviewedBy: user.id
      });
      
      return alert;
    },

    // Merchant management
    approveMerchant: async (_, { id }, { user }) => {
      if (!user || user.role !== 'ADMIN') {
        throw new Error('Admin access required');
      }
      
      const result = await db.query(`
        UPDATE merchants 
        SET kyb_status = 'APPROVED', kyb_approved_at = NOW(), updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `, [id]);
      
      if (!result.rows.length) {
        throw new Error('Merchant not found');
      }
      
      logger.info('Merchant approved', {
        merchantId: id,
        approvedBy: user.id
      });
      
      return result.rows[0];
    },

    // Webhook management
    createWebhookEndpoint: async (_, { merchantId, input }, { user }) => {
      if (!user) throw new Error('Not authenticated');
      
      // Verify merchant access
      if (user.role !== 'ADMIN') {
        const merchant = await db.query(
          'SELECT id FROM merchants WHERE id = $1 AND user_id = $2',
          [merchantId, user.id]
        );
        
        if (!merchant.rows.length) {
          throw new Error('Access denied');
        }
      }
      
      const { url, events } = input;
      const secret = securityService.generateSecureToken();
      
      const result = await db.query(`
        INSERT INTO webhook_endpoints (merchant_id, url, events, secret, is_active, created_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        RETURNING *
      `, [merchantId, url, JSON.stringify(events), secret, true]);
      
      return result.rows[0];
    },
  },
  
  // Type resolvers for nested fields
  User: {
    profile: async (user) => {
      const result = await db.query(
        'SELECT * FROM user_profiles WHERE user_id = $1',
        [user.id]
      );
      return result.rows[0];
    },
  },
  
  Merchant: {
    statistics: async (merchant) => {
      const result = await db.query(`
        SELECT 
          COUNT(*) as total_transactions,
          COALESCE(SUM(amount), 0) as total_volume,
          COALESCE(AVG(CASE WHEN status = 'SUCCESS' THEN 1.0 ELSE 0.0 END), 0) as success_rate,
          COALESCE(AVG(amount), 0) as average_transaction_value,
          COALESCE(SUM(CASE WHEN created_at > DATE_TRUNC('month', NOW()) THEN amount ELSE 0 END), 0) as monthly_volume
        FROM payments 
        WHERE merchant_id = $1
      `, [merchant.id]);
      
      return {
        totalTransactions: parseInt(result.rows[0].total_transactions),
        totalVolume: parseFloat(result.rows[0].total_volume),
        successRate: parseFloat(result.rows[0].success_rate),
        averageTransactionValue: parseFloat(result.rows[0].average_transaction_value),
        monthlyVolume: parseFloat(result.rows[0].monthly_volume),
        pendingSettlement: 0, // Calculate from settlement records
      };
    },
    
    settings: async (merchant) => {
      const result = await db.query(
        'SELECT * FROM merchant_settings WHERE merchant_id = $1',
        [merchant.id]
      );
      
      return result.rows[0] || {
        allowedPaymentMethods: ['CARD', 'MOBILE_MONEY', 'BANK_TRANSFER'],
        defaultCurrency: 'KES',
        settlementSchedule: 'DAILY',
      };
    },
  },
  
  Payment: {
    timeline: async (payment) => {
      const result = await db.query(
        'SELECT * FROM payment_timeline WHERE payment_id = $1 ORDER BY timestamp ASC',
        [payment.id]
      );
      return result.rows;
    },
    
    fees: async (payment) => {
      // Calculate fees based on payment method and amount
      const processingFee = payment.amount * 0.035; // 3.5%
      const platformFee = payment.amount * 0.005; // 0.5%
      
      return {
        processingFee,
        platformFee,
        total: processingFee + platformFee,
      };
    },
  },
  
  CorporateClient: {
    invoices: async (client) => {
      const result = await db.query(
        'SELECT * FROM invoices WHERE client_id = $1 ORDER BY created_at DESC',
        [client.id]
      );
      return result.rows;
    },
  },
  
  Invoice: {
    items: async (invoice) => {
      const result = await db.query(
        'SELECT * FROM invoice_items WHERE invoice_id = $1',
        [invoice.id]
      );
      return result.rows;
    },
  },
};

module.exports = resolvers;