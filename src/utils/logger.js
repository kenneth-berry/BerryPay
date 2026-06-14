const winston = require('winston');
const path = require('path');

// Create logs directory if it doesn't exist
const fs = require('fs');
const logDir = 'logs';
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir);
}

// Define log format
const logFormat = winston.format.combine(
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss'
  }),
  winston.format.errors({ stack: true }),
  winston.format.json(),
  winston.format.prettyPrint()
);

// Create logger instance
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: logFormat,
  defaultMeta: { service: 'berrypay-gateway' },
  transports: [
    // Write all logs to console
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      )
    }),
    
    // Write all logs with level `error` and below to `error.log`
    new winston.transports.File({
      filename: path.join(logDir, 'error.log'),
      level: 'error'
    }),
    
    // Write all logs with level `info` and below to `combined.log`
    new winston.transports.File({
      filename: path.join(logDir, 'combined.log')
    })
  ]
});

// If we're not in production, add debug logging
if (process.env.NODE_ENV !== 'production') {
  logger.add(new winston.transports.File({
    filename: path.join(logDir, 'debug.log'),
    level: 'debug'
  }));
}

// Create specialized loggers for different components
const createComponentLogger = (component) => {
  return {
    info: (message, meta = {}) => logger.info(message, { component, ...meta }),
    warn: (message, meta = {}) => logger.warn(message, { component, ...meta }),
    error: (message, meta = {}) => logger.error(message, { component, ...meta }),
    debug: (message, meta = {}) => logger.debug(message, { component, ...meta }),
  };
};

// Specialized loggers
const paymentLogger = createComponentLogger('payment');
const fraudLogger = createComponentLogger('fraud');
const authLogger = createComponentLogger('auth');
const webhookLogger = createComponentLogger('webhook');
const auditLogger = createComponentLogger('audit');

// Audit logging function for sensitive operations
const logAuditEvent = (userId, action, resource, details = {}) => {
  auditLogger.info('Audit Event', {
    userId,
    action,
    resource,
    details,
    timestamp: new Date().toISOString(),
    ip: details.ip || 'unknown'
  });
};

// Payment transaction logging
const logPaymentEvent = (transactionId, event, details = {}) => {
  paymentLogger.info('Payment Event', {
    transactionId,
    event,
    details,
    timestamp: new Date().toISOString()
  });
};

// Fraud detection logging
const logFraudEvent = (transactionId, rule, riskScore, action, details = {}) => {
  fraudLogger.warn('Fraud Detection', {
    transactionId,
    rule,
    riskScore,
    action,
    details,
    timestamp: new Date().toISOString()
  });
};

// Authentication logging
const logAuthEvent = (userId, event, details = {}) => {
  authLogger.info('Auth Event', {
    userId,
    event,
    details,
    timestamp: new Date().toISOString()
  });
};

// Webhook logging
const logWebhookEvent = (merchantId, eventType, url, status, details = {}) => {
  webhookLogger.info('Webhook Event', {
    merchantId,
    eventType,
    url,
    status,
    details,
    timestamp: new Date().toISOString()
  });
};

module.exports = {
  logger,
  paymentLogger,
  fraudLogger,
  authLogger,
  webhookLogger,
  auditLogger,
  logAuditEvent,
  logPaymentEvent,
  logFraudEvent,
  logAuthEvent,
  logWebhookEvent,
};