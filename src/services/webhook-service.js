const axios = require('axios');
const crypto = require('crypto');
const { getDatabase } = require('../database/connection');
const { logger, logWebhookEvent } = require('../utils/logger');

class WebhookService {
  constructor() {
    this.maxRetries = 5;
    this.retryDelays = [1000, 2000, 5000, 10000, 30000]; // milliseconds
  }

  async trigger(merchantId, eventType, data) {
    try {
      const db = getDatabase();
      
      // Get merchant webhook URLs
      const merchant = await db('merchants')
        .where('id', merchantId)
        .first();

      if (!merchant || !merchant.webhook_urls) {
        return;
      }

      const webhookUrls = merchant.webhook_urls;
      const eventUrl = webhookUrls[eventType];

      if (!eventUrl) {
        return; // No webhook URL configured for this event
      }

      // Create webhook record
      const webhookPayload = {
        event: eventType,
        data: data,
        timestamp: new Date().toISOString(),
        merchant_id: merchantId,
      };

      const [webhook] = await db('webhooks').insert({
        merchant_id: merchantId,
        event_type: eventType,
        url: eventUrl,
        payload: JSON.stringify(webhookPayload),
        status: 'pending',
        attempts: 0,
        max_attempts: this.maxRetries,
        next_attempt_at: new Date(),
      }).returning('*');

      // Send webhook immediately
      await this.sendWebhook(webhook.id);

    } catch (error) {
      logger.error('Failed to trigger webhook', {
        merchantId,
        eventType,
        error: error.message
      });
    }
  }

  async sendWebhook(webhookId) {
    const db = getDatabase();
    
    try {
      const webhook = await db('webhooks')
        .where('id', webhookId)
        .first();

      if (!webhook) {
        logger.error('Webhook not found', { webhookId });
        return;
      }

      if (webhook.attempts >= webhook.max_attempts) {
        logger.warn('Webhook max attempts reached', { webhookId });
        return;
      }

      // Generate signature
      const signature = this.generateSignature(webhook.payload, process.env.WEBHOOK_SECRET);

      // Send HTTP request
      const response = await axios.post(webhook.url, JSON.parse(webhook.payload), {
        headers: {
          'Content-Type': 'application/json',
          'X-BerryPay-Signature': signature,
          'X-BerryPay-Event': webhook.event_type,
          'User-Agent': 'BerryPay-Webhooks/1.0',
        },
        timeout: 30000, // 30 second timeout
      });

      // Check if webhook was successful
      if (response.status >= 200 && response.status < 300) {
        await db('webhooks')
          .where('id', webhookId)
          .update({
            status: 'sent',
            attempts: webhook.attempts + 1,
            last_error: null,
          });

        logWebhookEvent(
          webhook.merchant_id,
          webhook.event_type,
          webhook.url,
          'sent',
          { 
            webhookId, 
            attempts: webhook.attempts + 1,
            responseStatus: response.status 
          }
        );

      } else {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

    } catch (error) {
      await this.handleWebhookError(webhookId, error);
    }
  }

  async handleWebhookError(webhookId, error) {
    const db = getDatabase();
    
    try {
      const webhook = await db('webhooks')
        .where('id', webhookId)
        .first();

      if (!webhook) return;

      const newAttempts = webhook.attempts + 1;
      const shouldRetry = newAttempts < webhook.max_attempts;

      let nextAttemptAt = null;
      if (shouldRetry) {
        const delay = this.retryDelays[Math.min(newAttempts - 1, this.retryDelays.length - 1)];
        nextAttemptAt = new Date(Date.now() + delay);
      }

      await db('webhooks')
        .where('id', webhookId)
        .update({
          status: shouldRetry ? 'pending' : 'failed',
          attempts: newAttempts,
          last_error: error.message,
          next_attempt_at: nextAttemptAt,
        });

      logWebhookEvent(
        webhook.merchant_id,
        webhook.event_type,
        webhook.url,
        'failed',
        { 
          webhookId, 
          attempts: newAttempts,
          error: error.message,
          willRetry: shouldRetry 
        }
      );

      // Schedule retry if needed
      if (shouldRetry) {
        setTimeout(() => {
          this.sendWebhook(webhookId);
        }, this.retryDelays[Math.min(newAttempts - 1, this.retryDelays.length - 1)]);
      }

    } catch (dbError) {
      logger.error('Failed to update webhook after error', {
        webhookId,
        error: dbError.message
      });
    }
  }

  generateSignature(payload, secret) {
    return crypto
      .createHmac('sha256', secret)
      .update(payload)
      .digest('hex');
  }

  // Process pending webhooks (for background service)
  async processPendingWebhooks() {
    const db = getDatabase();
    
    try {
      const pendingWebhooks = await db('webhooks')
        .where('status', 'pending')
        .where('next_attempt_at', '<=', new Date())
        .limit(50);

      for (const webhook of pendingWebhooks) {
        await this.sendWebhook(webhook.id);
        
        // Small delay between webhook sends to avoid overwhelming
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      if (pendingWebhooks.length > 0) {
        logger.info(`Processed ${pendingWebhooks.length} pending webhooks`);
      }

    } catch (error) {
      logger.error('Failed to process pending webhooks', { error: error.message });
    }
  }

  // Webhook verification for merchants
  verifyWebhookSignature(payload, signature, secret) {
    const expectedSignature = this.generateSignature(payload, secret);
    return crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  }

  // Get webhook delivery attempts for a merchant
  async getWebhookHistory(merchantId, options = {}) {
    const db = getDatabase();
    const { page = 1, limit = 25, eventType, status } = options;
    const offset = (page - 1) * limit;

    let query = db('webhooks')
      .where('merchant_id', merchantId);

    if (eventType) {
      query = query.where('event_type', eventType);
    }

    if (status) {
      query = query.where('status', status);
    }

    const webhooks = await query
      .select('*')
      .orderBy('created_at', 'desc')
      .limit(limit)
      .offset(offset);

    const totalCount = await query.clone().count('* as count').first();

    return {
      webhooks,
      pagination: {
        page,
        limit,
        total: parseInt(totalCount.count),
        pages: Math.ceil(totalCount.count / limit),
      }
    };
  }

  // Retry a failed webhook
  async retryWebhook(webhookId) {
    const db = getDatabase();
    
    try {
      const webhook = await db('webhooks')
        .where('id', webhookId)
        .where('status', 'failed')
        .first();

      if (!webhook) {
        throw new Error('Webhook not found or not in failed state');
      }

      // Reset webhook for retry
      await db('webhooks')
        .where('id', webhookId)
        .update({
          status: 'pending',
          attempts: 0,
          last_error: null,
          next_attempt_at: new Date(),
        });

      // Send webhook
      await this.sendWebhook(webhookId);

      return true;
    } catch (error) {
      logger.error('Failed to retry webhook', { webhookId, error: error.message });
      throw error;
    }
  }

  // Get webhook statistics for a merchant
  async getWebhookStats(merchantId, period = '30d') {
    const db = getDatabase();
    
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
      default:
        dateFilter = "created_at >= NOW() - INTERVAL '30 days'";
    }

    const stats = await db('webhooks')
      .where('merchant_id', merchantId)
      .whereRaw(dateFilter)
      .select(
        db.raw('COUNT(*) as total'),
        db.raw("COUNT(CASE WHEN status = 'sent' THEN 1 END) as successful"),
        db.raw("COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed"),
        db.raw("COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending"),
        db.raw('AVG(attempts) as avg_attempts')
      )
      .first();

    // Event type breakdown
    const eventStats = await db('webhooks')
      .where('merchant_id', merchantId)
      .whereRaw(dateFilter)
      .select('event_type')
      .count('* as count')
      .groupBy('event_type');

    return {
      summary: stats,
      eventBreakdown: eventStats,
      period,
    };
  }
}

const webhookService = new WebhookService();

module.exports = { webhookService };