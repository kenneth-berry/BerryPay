# BerryPay Payment Gateway

A modern, secure payment gateway system designed for African and global markets with hybrid checkout capabilities and corporate billing solutions.

## 🚀 Features

### Core Payment Processing
- **Multi-Currency Support**: KES, USD, UGX, TZS, ZAR, NGN
- **Payment Methods**: Cards (Visa, Mastercard, AmEx), Mobile Money (M-Pesa, Airtel), Bank Transfers, QR Codes
- **Hybrid Checkout**: Instant payments + Pay-on-terms in single flow
- **Corporate Billing Portal**: Dedicated B2B channel with credit management

### Security & Compliance
- **PCI DSS Level 1** compliant architecture
- **Advanced Fraud Detection**: AI-based risk scoring, device fingerprinting
- **KYC/KYB Integration**: Automated business verification
- **Encryption**: AES-256 for sensitive data, JWT authentication

### Developer Experience
- **REST & GraphQL APIs**: Comprehensive API coverage
- **SDKs**: JavaScript, Python, PHP, Node.js
- **Webhooks**: Real-time event notifications
- **Sandbox Environment**: Full test environment with mock data

## 🏗️ Architecture

```
BerryPay Gateway/
├── Gateway API (Express + GraphQL)
├── Payment Processing Service
├── Fraud Detection Engine
├── Merchant Portal (React)
├── Corporate Portal (React)
├── Admin Dashboard (React)
├── Webhook Service
└── Settlement Engine
```

## 🛠️ Technology Stack

- **Backend**: Node.js, Express, GraphQL
- **Database**: PostgreSQL, Redis
- **Frontend**: React, Material-UI
- **Security**: JWT, bcrypt, Helmet
- **Payment Rails**: Visa/Mastercard APIs, M-Pesa Daraja
- **Infrastructure**: Docker, AWS/Azure ready

## 📋 Getting Started

### Prerequisites
- Node.js 16+
- PostgreSQL 13+
- Redis 6+
- Docker (optional)

### Installation

1. Clone the repository
```bash
git clone https://github.com/berrycom/berrypay-gateway.git
cd berrypay-gateway
```

2. Install dependencies
```bash
npm install
```

3. Set up environment variables
```bash
cp .env.example .env
# Edit .env with your configuration
```

4. Run database migrations
```bash
npm run migrate
npm run seed
```

5. Start the application
```bash
# Development
npm run dev

# Production
npm start

# With Docker
npm run docker:up
```

## 🔧 Configuration

### Environment Variables
```env
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://user:pass@localhost:5432/berrypay
REDIS_URL=redis://localhost:6379
JWT_SECRET=your-secret-key
ENCRYPTION_KEY=your-encryption-key
```

### Payment Provider Configuration
```env
# M-Pesa Configuration
MPESA_CONSUMER_KEY=your-key
MPESA_CONSUMER_SECRET=your-secret
MPESA_SHORTCODE=your-shortcode

# Card Processing
VISA_API_KEY=your-visa-key
MASTERCARD_API_KEY=your-mastercard-key
```

## 📚 API Documentation

### Authentication
All API requests require authentication via JWT tokens:
```javascript
Authorization: Bearer <your-jwt-token>
```

### Key Endpoints

#### Payment Processing
```
POST /api/v1/payments/process
POST /api/v1/payments/refund
GET  /api/v1/payments/:id
```

#### Merchant Management
```
POST /api/v1/merchants/register
GET  /api/v1/merchants/profile
POST /api/v1/merchants/verify
```

#### Corporate Billing
```
POST /api/v1/corporate/invoices
GET  /api/v1/corporate/credit-status
POST /api/v1/corporate/payment-terms
```

### GraphQL Endpoint
```
POST /graphql
```

## 🔐 Security Features

### Fraud Prevention
- Real-time risk scoring
- Device fingerprinting
- Velocity checks
- Geographic anomaly detection
- Blacklist management

### Data Protection
- End-to-end encryption
- PCI DSS compliance
- GDPR compliance
- Audit logging
- Secure API key management

## 💼 Business Features

### Hybrid Checkout
- Instant payment options (cards, mobile money, wallets)
- Pay-on-terms with credit approval
- Corporate PO integration
- Fraud risk controls

### Corporate Portal
- Dedicated B2B interface
- Credit limit management
- Invoice tracking and aging
- Payment reconciliation
- Compliance reporting

### Settlement & Reconciliation
- Automated settlement cycles (T+1, T+2)
- Multi-currency wallets
- Bank statement reconciliation
- Dispute management
- Chargeback handling

## 📊 Reporting & Analytics

### Merchant Dashboard
- Real-time transaction monitoring
- Payment success/failure rates
- Revenue analytics
- Customer insights
- Fraud alerts

### Admin Portal
- System-wide transaction overview
- Merchant management
- Risk monitoring
- Compliance reporting
- Settlement tracking

## 🌍 Supported Regions

### Primary Markets
- Kenya (M-Pesa, Equity Bank, KCB)
- Uganda (Airtel Money, MTN Mobile Money)
- Tanzania (Tigo Pesa, Airtel Money)
- South Africa (Standard Bank, FNB)
- Nigeria (GTBank, Zenith Bank)

### Payment Methods by Region
- **East Africa**: M-Pesa, Airtel Money, Bank transfers
- **West Africa**: Bank transfers, Mobile money
- **Global**: Visa, Mastercard, PayPal integration

## 🚀 Deployment

### Docker Deployment
```bash
docker-compose up -d
```

### Cloud Deployment
- AWS ECS/EKS ready
- Azure Container Instances
- Google Cloud Run
- Kubernetes manifests included

## 🧪 Testing

```bash
# Run all tests
npm test

# Run with coverage
npm run test:coverage

# Integration tests
npm run test:integration
```

## 📈 Roadmap

### Phase 1 (Current)
- [x] Core payment processing
- [x] Merchant onboarding
- [x] Basic fraud detection
- [x] Mobile money integration

### Phase 2 (Q1 2024)
- [ ] Advanced fraud AI engine
- [ ] Corporate billing portal
- [ ] Multi-currency settlements
- [ ] Advanced reporting

### Phase 3 (Q2 2024)
- [ ] Cross-border payments
- [ ] Cryptocurrency support
- [ ] BNPL integration
- [ ] Open banking APIs

## 🤝 Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🆘 Support

- **Documentation**: [docs.berrypay.com](https://docs.berrypay.com)
- **API Reference**: [api.berrypay.com](https://api.berrypay.com)
- **Support Email**: support@berrypay.com
- **Developer Forum**: [forum.berrypay.com](https://forum.berrypay.com)

## 🏢 About Berrycom

BerryPay is developed by Berrycom, a leading fintech company focused on African payment solutions and digital financial services.

---

**Built with ❤️ for the African fintech ecosystem**