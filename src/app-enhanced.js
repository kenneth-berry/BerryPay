const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const { ApolloServer } = require('apollo-server-express');
const graphqlUploadExpress = require('graphql-upload/graphqlUploadExpress.js');
const jwt = require('jsonwebtoken');

const typeDefs = require('./graphql/schema');
const resolvers = require('./graphql/resolvers');
const { logger } = require('./utils/logger');
const { redisClient } = require('./config/redis');
const { securityService } = require('./services/security-service');

// Import routes
const authRoutes = require('./routes/auth');
const paymentRoutes = require('./routes/payment');
const merchantRoutes = require('./routes/merchant');
const corporateRoutes = require('./routes/corporate');
const adminRoutes = require('./routes/admin');
const webhookRoutes = require('./routes/webhooks');

const app = express();

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "wss:", "ws:"],
      scriptSrc: ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));

app.use(compression());

// CORS configuration
app.use(cors({
  origin: process.env.NODE_ENV === 'production' 
    ? ['https://merchant.berrypay.com', 'https://admin.berrypay.com']
    : ['http://localhost:3000', 'http://localhost:3001'],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
}));

// Rate limiting
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // Limit each IP to 1000 requests per windowMs
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: redisClient ? {
    incr: (key) => redisClient.incr(key),
    decrement: (key) => redisClient.decr(key),
    resetAll: () => redisClient.flushall(),
  } : undefined,
});

const strictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 50, // Limit each IP to 50 requests per windowMs for sensitive endpoints
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

// Apply rate limiting
app.use('/api/', generalLimiter);
app.use('/api/auth/', strictLimiter);
app.use('/api/payments/', strictLimiter);

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// GraphQL upload middleware
app.use('/graphql', graphqlUploadExpress({ maxFileSize: 10000000, maxFiles: 10 }));

// JWT Authentication middleware
const authenticateToken = async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
      req.user = null;
      return next();
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    // Check if token is blacklisted (for logout functionality)
    const isBlacklisted = await redisClient?.get(`blacklisted_token:${token}`);
    if (isBlacklisted) {
      req.user = null;
      return next();
    }

    req.user = decoded;
    next();
  } catch (error) {
    logger.warn('Invalid token provided', { 
      error: error.message,
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });
    req.user = null;
    next();
  }
};

app.use(authenticateToken);

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV,
    version: process.env.npm_package_version || '1.0.0',
    services: {
      database: 'connected', // Add actual database health check
      redis: redisClient?.ping ? 'connected' : 'disconnected',
      memory: {
        used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + ' MB',
        total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024) + ' MB'
      }
    }
  });
});

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/merchants', merchantRoutes);
app.use('/api/corporate', corporateRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/webhooks', webhookRoutes);

// API documentation endpoint
app.get('/api/docs', (req, res) => {
  res.json({
    name: 'BerryPay Payment Gateway API',
    version: '1.0.0',
    description: 'Comprehensive payment gateway with hybrid checkout and corporate billing',
    endpoints: {
      authentication: {
        login: 'POST /api/auth/login',
        register: 'POST /api/auth/register',
        logout: 'POST /api/auth/logout'
      },
      payments: {
        process: 'POST /api/payments/process',
        details: 'GET /api/payments/:id',
        refund: 'POST /api/payments/:id/refund',
        cancel: 'POST /api/payments/:id/cancel'
      },
      merchants: {
        profile: 'GET /api/merchants/profile',
        update: 'PUT /api/merchants/profile',
        statistics: 'GET /api/merchants/statistics'
      },
      corporate: {
        clients: 'GET /api/corporate/clients',
        createClient: 'POST /api/corporate/clients',
        invoices: 'POST /api/corporate/invoices',
        aging: 'GET /api/corporate/clients/:id/aging'
      },
      admin: {
        dashboard: 'GET /api/admin/dashboard',
        merchants: 'GET /api/admin/merchants',
        transactions: 'GET /api/admin/transactions',
        fraudAlerts: 'GET /api/admin/fraud-alerts'
      },
      webhooks: {
        create: 'POST /api/webhooks/endpoints',
        list: 'GET /api/webhooks/endpoints',
        test: 'POST /api/webhooks/endpoints/:id/test'
      }
    },
    graphql: {
      endpoint: '/graphql',
      playground: process.env.NODE_ENV === 'development' ? '/graphql' : false
    }
  });
});

// GraphQL server setup
async function createApolloServer() {
  const server = new ApolloServer({
    typeDefs,
    resolvers,
    context: ({ req }) => {
      return {
        user: req.user,
        req,
        redisClient,
      };
    },
    introspection: process.env.NODE_ENV === 'development',
    playground: process.env.NODE_ENV === 'development',
    formatError: (error) => {
      logger.error('GraphQL Error', {
        message: error.message,
        path: error.path,
        stack: error.stack,
      });

      // Don't expose internal errors in production
      if (process.env.NODE_ENV === 'production') {
        return new Error('Internal server error');
      }
      
      return error;
    },
    plugins: [
      {
        requestDidStart() {
          return {
            didResolveOperation(requestContext) {
              logger.info('GraphQL Operation', {
                operationName: requestContext.request.operationName,
                query: requestContext.request.query,
                variables: requestContext.request.variables,
              });
            },
            didEncounterErrors(requestContext) {
              logger.error('GraphQL Errors', {
                errors: requestContext.errors,
                operationName: requestContext.request.operationName,
              });
            },
          };
        },
      },
    ],
  });

  await server.start();
  server.applyMiddleware({ 
    app, 
    path: '/graphql',
    cors: false // We're handling CORS at the app level
  });

  return server;
}

// Error handling middleware
app.use((error, req, res, next) => {
  logger.error('Unhandled Error', {
    error: error.message,
    stack: error.stack,
    url: req.url,
    method: req.method,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
    userId: req.user?.id,
  });

  if (res.headersSent) {
    return next(error);
  }

  const isDevelopment = process.env.NODE_ENV === 'development';
  
  res.status(error.status || 500).json({
    success: false,
    message: isDevelopment ? error.message : 'Internal server error',
    ...(isDevelopment && { stack: error.stack }),
    timestamp: new Date().toISOString(),
    requestId: req.id || 'unknown',
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Endpoint not found',
    path: req.originalUrl,
    method: req.method,
    timestamp: new Date().toISOString(),
  });
});

// Graceful shutdown handling
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down gracefully');
  process.exit(0);
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection', {
    reason,
    promise,
  });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception', {
    error: error.message,
    stack: error.stack,
  });
  process.exit(1);
});

module.exports = { app, createApolloServer };