const express = require('express');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');

const app = express();
const PORT = process.env.PORT || 3000;

// Basic middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https:"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https:"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "https:"],
      fontSrc: ["'self'", "https:"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
}));
app.use(cors());
app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Serve static files
app.use(express.static(path.join(__dirname, '../public')));

// Simple mock data for testing
const mockStats = {
  totalTransactions: 15247,
  totalVolume: 2847392.50,
  successRate: 98.7,
  fraudDetection: 23,
  activeUsers: 1247,
  avgTransactionValue: 186.94
};

const mockTransactions = [
  {
    id: 'txn_001',
    amount: 250.00,
    currency: 'USD',
    status: 'completed',
    method: 'visa',
    customer: 'John Doe',
    timestamp: new Date().toISOString()
  },
  {
    id: 'txn_002',
    amount: 125.50,
    currency: 'USD',
    status: 'pending',
    method: 'mpesa',
    customer: 'Jane Smith',
    timestamp: new Date().toISOString()
  }
];

// API Routes
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'BerryPay Enterprise is running' });
});

app.get('/api/stats', (req, res) => {
  res.json(mockStats);
});

app.get('/api/transactions', (req, res) => {
  res.json({
    transactions: mockTransactions,
    total: mockTransactions.length,
    page: 1,
    limit: 10
  });
});

app.post('/api/payment/process', (req, res) => {
  const { amount, currency, method, customer } = req.body;
  
  // Simple validation
  if (!amount || !currency || !method) {
    return res.status(400).json({ 
      error: 'Missing required fields', 
      required: ['amount', 'currency', 'method'] 
    });
  }

  // Mock payment processing
  const transaction = {
    id: `txn_${Date.now()}`,
    amount: parseFloat(amount),
    currency,
    method,
    customer: customer || 'Anonymous',
    status: Math.random() > 0.1 ? 'completed' : 'failed',
    timestamp: new Date().toISOString(),
    fees: parseFloat(amount) * 0.029 + 0.30
  };

  res.json({
    success: true,
    transaction,
    message: 'Payment processed successfully'
  });
});

app.get('/api/payment/methods', (req, res) => {
  res.json({
    methods: [
      {
        id: 'visa',
        name: 'Visa',
        type: 'card',
        enabled: true,
        fees: { percentage: 2.9, fixed: 0.30 }
      },
      {
        id: 'mastercard',
        name: 'Mastercard',
        type: 'card',
        enabled: true,
        fees: { percentage: 2.9, fixed: 0.30 }
      },
      {
        id: 'mpesa',
        name: 'M-Pesa',
        type: 'mobile_money',
        enabled: true,
        fees: { percentage: 1.5, fixed: 0.10 }
      },
      {
        id: 'paypal',
        name: 'PayPal',
        type: 'digital_wallet',
        enabled: true,
        fees: { percentage: 3.5, fixed: 0.50 }
      }
    ]
  });
});

app.get('/api/merchants', (req, res) => {
  res.json({
    merchants: [
      {
        id: 'mer_001',
        name: 'Tech Store Ltd',
        email: 'merchant@techstore.com',
        status: 'active',
        balance: 15420.50,
        volume: 125000.00
      },
      {
        id: 'mer_002',
        name: 'Fashion Hub',
        email: 'payments@fashionhub.com',
        status: 'active',
        balance: 8750.25,
        volume: 87500.00
      }
    ]
  });
});

// Fraud detection mock
app.post('/api/fraud/analyze', (req, res) => {
  const { transaction } = req.body;
  
  const riskScore = Math.random() * 100;
  const riskLevel = riskScore > 80 ? 'high' : riskScore > 50 ? 'medium' : 'low';
  
  res.json({
    transactionId: transaction?.id || 'unknown',
    riskScore: riskScore.toFixed(2),
    riskLevel,
    flags: riskLevel === 'high' ? ['unusual_amount', 'new_location'] : [],
    recommendation: riskLevel === 'high' ? 'review' : 'approve'
  });
});

// Webhook simulation
app.post('/api/webhooks/test', (req, res) => {
  console.log('Webhook received:', req.body);
  res.json({ received: true, timestamp: new Date().toISOString() });
});

// Dashboard route
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/enterprise-dashboard.html'));
});

// Error handling
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ 
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong'
  });
});

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

const server = app.listen(PORT, () => {
  console.log(`\n🚀 BerryPay Enterprise Server running on port ${PORT}`);
  console.log(`📊 Dashboard: http://localhost:${PORT}`);
  console.log(`🔗 API Health: http://localhost:${PORT}/api/health`);
  console.log(`📈 Stats: http://localhost:${PORT}/api/stats`);
  console.log('✅ Server is ready for testing!\n');
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('Shutting down gracefully...');
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

module.exports = app;