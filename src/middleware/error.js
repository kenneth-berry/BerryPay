const { logger } = require('../utils/logger');

const errorHandler = (error, req, res, next) => {
  // Log the error
  logger.error('Error occurred:', {
    error: error.message,
    stack: error.stack,
    url: req.url,
    method: req.method,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
    userId: req.user?.id,
    merchantId: req.merchant?.id,
  });

  // Default error response
  let statusCode = 500;
  let errorResponse = {
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
    timestamp: new Date().toISOString(),
  };

  // Handle different types of errors
  if (error.name === 'ValidationError') {
    statusCode = 400;
    errorResponse = {
      error: 'Validation failed',
      code: 'VALIDATION_ERROR',
      details: error.details || error.message,
      timestamp: new Date().toISOString(),
    };
  } else if (error.name === 'UnauthorizedError' || error.status === 401) {
    statusCode = 401;
    errorResponse = {
      error: 'Unauthorized',
      code: 'UNAUTHORIZED',
      message: error.message,
      timestamp: new Date().toISOString(),
    };
  } else if (error.name === 'ForbiddenError' || error.status === 403) {
    statusCode = 403;
    errorResponse = {
      error: 'Forbidden',
      code: 'FORBIDDEN',
      message: error.message,
      timestamp: new Date().toISOString(),
    };
  } else if (error.name === 'NotFoundError' || error.status === 404) {
    statusCode = 404;
    errorResponse = {
      error: 'Resource not found',
      code: 'NOT_FOUND',
      message: error.message,
      timestamp: new Date().toISOString(),
    };
  } else if (error.name === 'ConflictError' || error.status === 409) {
    statusCode = 409;
    errorResponse = {
      error: 'Conflict',
      code: 'CONFLICT',
      message: error.message,
      timestamp: new Date().toISOString(),
    };
  } else if (error.name === 'PaymentError') {
    statusCode = 402;
    errorResponse = {
      error: 'Payment processing failed',
      code: 'PAYMENT_ERROR',
      message: error.message,
      details: error.details,
      timestamp: new Date().toISOString(),
    };
  } else if (error.name === 'FraudError') {
    statusCode = 403;
    errorResponse = {
      error: 'Transaction blocked due to fraud detection',
      code: 'FRAUD_DETECTED',
      message: error.message,
      timestamp: new Date().toISOString(),
    };
  } else if (error.code === 'ECONNREFUSED') {
    statusCode = 503;
    errorResponse = {
      error: 'Service unavailable',
      code: 'SERVICE_UNAVAILABLE',
      message: 'External service connection failed',
      timestamp: new Date().toISOString(),
    };
  } else if (error.code && error.code.startsWith('23')) { // PostgreSQL errors
    if (error.code === '23505') { // Unique violation
      statusCode = 409;
      errorResponse = {
        error: 'Duplicate entry',
        code: 'DUPLICATE_ENTRY',
        message: 'A record with this information already exists',
        timestamp: new Date().toISOString(),
      };
    } else if (error.code === '23503') { // Foreign key violation
      statusCode = 400;
      errorResponse = {
        error: 'Invalid reference',
        code: 'INVALID_REFERENCE',
        message: 'Referenced record does not exist',
        timestamp: new Date().toISOString(),
      };
    } else {
      statusCode = 400;
      errorResponse = {
        error: 'Database constraint violation',
        code: 'CONSTRAINT_VIOLATION',
        timestamp: new Date().toISOString(),
      };
    }
  }

  // Don't expose internal errors in production
  if (process.env.NODE_ENV === 'production' && statusCode === 500) {
    errorResponse.error = 'Internal server error';
    delete errorResponse.message;
    delete errorResponse.details;
  }

  // Add request ID if available
  if (req.id) {
    errorResponse.requestId = req.id;
  }

  res.status(statusCode).json(errorResponse);
};

// Custom error classes
class ValidationError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

class NotFoundError extends Error {
  constructor(message = 'Resource not found') {
    super(message);
    this.name = 'NotFoundError';
    this.status = 404;
  }
}

class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
    this.status = 401;
  }
}

class ForbiddenError extends Error {
  constructor(message = 'Forbidden') {
    super(message);
    this.name = 'ForbiddenError';
    this.status = 403;
  }
}

class ConflictError extends Error {
  constructor(message = 'Conflict') {
    super(message);
    this.name = 'ConflictError';
    this.status = 409;
  }
}

class PaymentError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'PaymentError';
    this.details = details;
  }
}

class FraudError extends Error {
  constructor(message, riskScore, rules) {
    super(message);
    this.name = 'FraudError';
    this.riskScore = riskScore;
    this.rules = rules;
  }
}

// Async error wrapper
const asyncHandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

module.exports = {
  errorHandler,
  ValidationError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  ConflictError,
  PaymentError,
  FraudError,
  asyncHandler,
};