const express = require('express');
const path = require('path');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;

// Enable CORS for all origins in development
app.use(cors());

// Serve static files from public directory
app.use(express.static(path.join(__dirname, '../public')));

// Parse JSON bodies
app.use(express.json());

// Mock API endpoints for testing
app.get('/health', (req, res) => {
    res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        services: {
            database: 'connected',
            redis: 'connected',
            payment_processors: 'operational'
        }
    });
});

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
                refund: 'POST /api/payments/:id/refund'
            },
            corporate: {
                clients: 'GET /api/corporate/clients',
                createClient: 'POST /api/corporate/clients',
                invoices: 'POST /api/corporate/invoices'
            },
            admin: {
                dashboard: 'GET /api/admin/dashboard',
                merchants: 'GET /api/admin/merchants',
                transactions: 'GET /api/admin/transactions'
            }
        }
    });
});

// Mock authentication endpoint
app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body;
    
    // Mock authentication
    if (email && password) {
        res.json({
            success: true,
            token: 'mock_jwt_token_' + Date.now(),
            user: {
                id: 'user_123',
                email: email,
                role: email.includes('admin') ? 'ADMIN' : 'MERCHANT',
                isActive: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            },
            expiresIn: 86400
        });
    } else {
        res.status(400).json({
            success: false,
            message: 'Email and password are required'
        });
    }
});

// Mock registration endpoint
app.post('/api/auth/register', (req, res) => {
    const { email, businessName } = req.body;
    
    res.json({
        success: true,
        token: 'mock_jwt_token_' + Date.now(),
        user: {
            id: 'user_' + Date.now(),
            email: email,
            role: businessName ? 'MERCHANT' : 'CUSTOMER',
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        },
        expiresIn: 86400
    });
});

// Mock payment processing endpoint
app.post('/api/payments/process', (req, res) => {
    const { amount, currency, paymentMethod } = req.body;
    
    // Simulate processing delay
    setTimeout(() => {
        const success = Math.random() > 0.1; // 90% success rate
        
        if (success) {
            res.json({
                success: true,
                data: {
                    id: 'pay_' + Date.now(),
                    amount: amount,
                    currency: currency,
                    status: 'SUCCESS',
                    paymentMethod: paymentMethod,
                    createdAt: new Date().toISOString(),
                    fees: {
                        processingFee: amount * 0.035,
                        platformFee: amount * 0.005,
                        total: amount * 0.04
                    }
                }
            });
        } else {
            res.json({
                success: false,
                message: 'Payment failed - Insufficient funds',
                data: {
                    id: 'pay_' + Date.now(),
                    amount: amount,
                    currency: currency,
                    status: 'FAILED',
                    paymentMethod: paymentMethod,
                    createdAt: new Date().toISOString()
                }
            });
        }
    }, 2000);
});

// Mock corporate client creation
app.post('/api/corporate/clients', (req, res) => {
    const { companyName, creditLimit } = req.body;
    
    res.json({
        success: true,
        data: {
            id: 'client_' + Date.now(),
            companyName: companyName,
            creditLimit: creditLimit,
            availableCredit: creditLimit,
            kybStatus: 'PENDING',
            isActive: true,
            createdAt: new Date().toISOString()
        }
    });
});

// Mock invoice generation
app.post('/api/corporate/invoices', (req, res) => {
    const { clientId, items } = req.body;
    const total = items.reduce((sum, item) => sum + item.total, 0);
    
    res.json({
        success: true,
        data: {
            id: 'inv_' + Date.now(),
            clientId: clientId,
            invoiceNumber: 'INV-' + Date.now(),
            amount: total,
            currency: 'KES',
            status: 'SENT',
            items: items,
            createdAt: new Date().toISOString(),
            dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
        }
    });
});

// Mock admin dashboard
app.get('/api/admin/dashboard', (req, res) => {
    res.json({
        success: true,
        data: {
            totalMerchants: 1247,
            activeMerchants: 1156,
            totalTransactions: 45623,
            totalVolume: 12567890,
            fraudAlerts: 23,
            successRate: 0.965,
            systemHealth: {
                status: 'HEALTHY',
                uptime: 99.98,
                responseTime: 145,
                errorRate: 0.02
            }
        }
    });
});

// Mock merchant statistics
app.get('/api/merchants/statistics', (req, res) => {
    res.json({
        success: true,
        data: {
            totalTransactions: 1234,
            totalVolume: 567890,
            successRate: 0.965,
            totalCustomers: 456,
            monthlyVolume: 123456,
            averageTransactionValue: 4567
        }
    });
});

// Mock payment list
app.get('/api/payments', (req, res) => {
    const mockPayments = [
        {
            id: 'pay_001',
            amount: 15000,
            currency: 'KES',
            status: 'SUCCESS',
            paymentMethod: 'CARD',
            createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString()
        },
        {
            id: 'pay_002',
            amount: 8500,
            currency: 'KES',
            status: 'PENDING',
            paymentMethod: 'MOBILE_MONEY',
            createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString()
        },
        {
            id: 'pay_003',
            amount: 25000,
            currency: 'KES',
            status: 'FAILED',
            paymentMethod: 'BANK_TRANSFER',
            createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString()
        }
    ];
    
    res.json({
        success: true,
        data: mockPayments
    });
});

// Mock fraud alerts
app.get('/api/admin/fraud-alerts', (req, res) => {
    res.json({
        success: true,
        data: [
            {
                id: 'alert_001',
                riskScore: 85,
                riskLevel: 'HIGH',
                reasons: ['Multiple failed attempts', 'Unusual location'],
                status: 'OPEN',
                createdAt: new Date(Date.now() - 15 * 60 * 1000).toISOString()
            }
        ]
    });
});

// Serve the main test interface
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Serve merchant dashboard
app.get('/merchant', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/merchant-dashboard.html'));
});

// Serve admin dashboard
app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/admin-dashboard.html'));
});

// 404 handler
app.use('*', (req, res) => {
    res.status(404).json({
        success: false,
        message: 'Endpoint not found',
        path: req.originalUrl
    });
});

// Error handler
app.use((error, req, res, next) => {
    console.error('Server error:', error);
    res.status(500).json({
        success: false,
        message: 'Internal server error'
    });
});

// Start server
app.listen(PORT, () => {
    console.log(`
🚀 BerryPay Test Server Running!

📍 Server URL: http://localhost:${PORT}

🌐 Available Interfaces:
┌─────────────────────────────────────────────────┐
│  🏠 Main Test Interface: http://localhost:${PORT}/     │
│  🏪 Merchant Dashboard:  http://localhost:${PORT}/merchant │
│  👑 Admin Dashboard:     http://localhost:${PORT}/admin    │
└─────────────────────────────────────────────────┘

🔧 API Endpoints:
• Health Check:    GET  /health
• API Docs:        GET  /api/docs
• Login:           POST /api/auth/login
• Process Payment: POST /api/payments/process
• Admin Dashboard: GET  /api/admin/dashboard

✨ Features Available for Testing:
• Hybrid checkout (Card, M-Pesa, Bank Transfer, Pay-on-Terms)
• Corporate billing and invoice generation
• Fraud detection simulation (90% success rate)
• Admin dashboard with system overview
• Merchant dashboard with analytics
• Real-time API response monitoring

📝 Test Credentials:
• Admin: admin@berrypay.com / admin123
• Merchant: merchant@berrypay.com / merchant123

Happy Testing! 🎉
    `);
});

module.exports = app;