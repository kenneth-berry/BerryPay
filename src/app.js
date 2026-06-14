require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { ApolloServer } = require('apollo-server-express');
const winston = require('winston');

// Import routes and middleware
const authRoutes = require('./routes/auth');
const merchantRoutes = require('./routes/merchant');
const paymentRoutes = require('./routes/payment');
const corporateRoutes = require('./routes/corporate');
const adminRoutes = require('./routes/admin');
const webhookRoutes = require('./routes/webhook');

// Import GraphQL setup
const { typeDefs, resolvers } = require('./graphql');

// Import middleware
const { authenticateToken } = require('./middleware/auth');
const { errorHandler } = require('./middleware/error');
const { logger } = require('./utils/logger');

// Import database connection
const { initializeDatabase } = require('./database/connection');
const { initializeRedis } = require('./cache/redis');

class BerryPayApp {
  constructor() {
    this.app = express();
    this.port = process.env.PORT || 3000;
    this.initializeMiddleware();
    this.initializeRoutes();
    this.initializeGraphQL();
    this.initializeErrorHandling();
  }

  initializeMiddleware() {
    // Security middleware
    this.app.use(helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          imgSrc: ["'self'", "data:", "https:"],
        },
      },
    }));

    // CORS configuration
    this.app.use(cors({
      origin: process.env.NODE_ENV === 'production' 
        ? ['https://merchant.berrypay.com', 'https://corporate.berrypay.com', 'https://admin.berrypay.com']
        : ['http://localhost:3001', 'http://localhost:3002', 'http://localhost:3003'],
      credentials: true,
    }));

    // Rate limiting
    const limiter = rateLimit({
      windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000, // 15 minutes
      max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
      message: {
        error: 'Too many requests from this IP, please try again later.',
      },
    });
    this.app.use('/api/', limiter);

    // Body parsing middleware
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '10mb' }));

    // Serve static files from public directory
    this.app.use(express.static('public'));

    // Request logging
    this.app.use((req, res, next) => {
      logger.info(`${req.method} ${req.path}`, {
        ip: req.ip,
        userAgent: req.get('User-Agent'),
        timestamp: new Date().toISOString(),
      });
      next();
    });

    // Health check endpoint
    this.app.get('/health', (req, res) => {
      res.status(200).json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        version: process.env.npm_package_version || '1.0.0',
        environment: process.env.NODE_ENV,
      });
    });
  }

  initializeRoutes() {
    // API routes
    this.app.use('/api/v1/auth', authRoutes);
    this.app.use('/api/v1/merchant', authenticateToken, merchantRoutes);
    this.app.use('/api/v1/payments', paymentRoutes);
    this.app.use('/api/v1/corporate', authenticateToken, corporateRoutes);
    this.app.use('/api/v1/admin', authenticateToken, adminRoutes);
    this.app.use('/api/v1/webhooks', webhookRoutes); // No auth for webhooks

    // API documentation
    if (process.env.ENABLE_SWAGGER === 'true') {
      const swaggerUi = require('swagger-ui-express');
      const swaggerDocument = require('./docs/swagger.json');
      this.app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
    }

    // Serve static files
    this.app.use('/public', express.static('public'));

    // Catch all handler
    this.app.use('*', (req, res) => {
      res.status(404).json({
        error: 'Endpoint not found',
        message: `Cannot ${req.method} ${req.originalUrl}`,
      });
    });
  }

  async initializeGraphQL() {
    const server = new ApolloServer({
      typeDefs,
      resolvers,
      context: ({ req }) => {
        // Add authentication context for GraphQL
        const token = req.headers.authorization?.replace('Bearer ', '');
        return { token, req };
      },
      introspection: process.env.ENABLE_GRAPHQL_PLAYGROUND === 'true',
      playground: process.env.ENABLE_GRAPHQL_PLAYGROUND === 'true',
    });

    await server.start();
    server.applyMiddleware({ 
      app: this.app, 
      path: '/graphql',
      cors: false, // We handle CORS above
    });

    logger.info('GraphQL endpoint available at /graphql');
  }

  initializeErrorHandling() {
    // Error handling middleware (must be last)
    this.app.use(errorHandler);

    // Unhandled promise rejection handler
    process.on('unhandledRejection', (reason, promise) => {
      logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
      process.exit(1);
    });

    // Uncaught exception handler
    process.on('uncaughtException', (error) => {
      logger.error('Uncaught Exception:', error);
      process.exit(1);
    });

    // Graceful shutdown
    process.on('SIGTERM', () => {
      logger.info('SIGTERM received, shutting down gracefully');
      process.exit(0);
    });

    process.on('SIGINT', () => {
      logger.info('SIGINT received, shutting down gracefully');
      process.exit(0);
    });
  }

  async start() {
    try {
      // Initialize database connection
      await initializeDatabase();
      logger.info('Database connected successfully');

      // Initialize Redis connection
      await initializeRedis();
      logger.info('Redis connected successfully');

      // Start server
      this.app.listen(this.port, () => {
        logger.info(`BerryPay Gateway running on port ${this.port}`);
        logger.info(`Environment: ${process.env.NODE_ENV}`);
        logger.info(`GraphQL endpoint: http://localhost:${this.port}/graphql`);
        logger.info(`Health check: http://localhost:${this.port}/health`);
        
        if (process.env.ENABLE_SWAGGER === 'true') {
          logger.info(`API Documentation: http://localhost:${this.port}/api-docs`);
        }
      });
    } catch (error) {
      logger.error('Failed to start BerryPay Gateway:', error);
      process.exit(1);
    }
  }
}

// Create and start the application
const app = new BerryPayApp();
app.start();

module.exports = app;