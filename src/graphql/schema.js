const { gql } = require('apollo-server-express');

const typeDefs = gql`
  scalar Date
  scalar JSON
  scalar Upload

  # Authentication & User Management
  type User {
    id: ID!
    email: String!
    role: UserRole!
    isActive: Boolean!
    createdAt: Date!
    updatedAt: Date!
    profile: UserProfile
  }

  type UserProfile {
    firstName: String
    lastName: String
    phone: String
    country: String
    businessName: String
    businessType: String
  }

  enum UserRole {
    ADMIN
    MERCHANT
    CUSTOMER
  }

  input LoginInput {
    email: String!
    password: String!
    rememberMe: Boolean
  }

  input RegisterInput {
    email: String!
    password: String!
    firstName: String!
    lastName: String!
    phone: String
    businessName: String
    businessType: String
    country: String!
  }

  type AuthPayload {
    token: String!
    user: User!
    expiresIn: Int!
  }

  # Merchant Management
  type Merchant {
    id: ID!
    userId: ID!
    businessName: String!
    businessType: String!
    website: String
    description: String
    country: String!
    kybStatus: KYBStatus!
    kybSubmittedAt: Date
    kybApprovedAt: Date
    isActive: Boolean!
    settings: MerchantSettings
    statistics: MerchantStatistics
    createdAt: Date!
    updatedAt: Date!
  }

  type MerchantSettings {
    allowedPaymentMethods: [PaymentMethod!]!
    defaultCurrency: String!
    webhookUrl: String
    returnUrl: String
    cancelUrl: String
    settlementSchedule: SettlementSchedule!
    riskSettings: RiskSettings
  }

  type MerchantStatistics {
    totalTransactions: Int!
    totalVolume: Float!
    successRate: Float!
    averageTransactionValue: Float!
    monthlyVolume: Float!
    pendingSettlement: Float!
  }

  enum KYBStatus {
    PENDING
    SUBMITTED
    UNDER_REVIEW
    APPROVED
    REJECTED
    SUSPENDED
  }

  enum SettlementSchedule {
    DAILY
    WEEKLY
    MONTHLY
    MANUAL
  }

  type RiskSettings {
    maxTransactionAmount: Float
    dailyTransactionLimit: Float
    monthlyTransactionLimit: Float
    allowInternationalCards: Boolean
    requireCVV: Boolean
    enableFraudDetection: Boolean
  }

  # Payment Processing
  type Payment {
    id: ID!
    merchantId: ID!
    customerId: ID
    amount: Float!
    currency: String!
    status: PaymentStatus!
    paymentMethod: PaymentMethod!
    description: String
    reference: String
    metadata: JSON
    fees: PaymentFees
    timeline: [PaymentTimeline!]!
    createdAt: Date!
    updatedAt: Date!
  }

  type PaymentFees {
    processingFee: Float!
    platformFee: Float!
    total: Float!
  }

  type PaymentTimeline {
    status: PaymentStatus!
    timestamp: Date!
    message: String
    actor: String
  }

  enum PaymentStatus {
    PENDING
    PROCESSING
    SUCCESS
    FAILED
    CANCELLED
    REFUNDED
    PARTIALLY_REFUNDED
  }

  enum PaymentMethod {
    CARD
    MOBILE_MONEY
    BANK_TRANSFER
    PAYONTERMS
  }

  input PaymentInput {
    merchantId: ID!
    amount: Float!
    currency: String!
    paymentMethod: PaymentMethod!
    description: String
    reference: String
    metadata: JSON
    customerDetails: CustomerDetailsInput
    paymentDetails: PaymentDetailsInput!
  }

  input CustomerDetailsInput {
    email: String
    phone: String
    name: String
    address: AddressInput
  }

  input AddressInput {
    street: String
    city: String
    state: String
    country: String
    postalCode: String
  }

  input PaymentDetailsInput {
    # Card payment details
    cardNumber: String
    expiryMonth: String
    expiryYear: String
    cvv: String
    holderName: String
    
    # Mobile money details
    phoneNumber: String
    provider: String
    
    # Bank transfer details
    accountNumber: String
    bankCode: String
    accountName: String
    
    # Pay on terms details
    creditTerms: Int
    creditLimit: Float
  }

  # Corporate Billing
  type CorporateClient {
    id: ID!
    companyName: String!
    contactEmail: String!
    contactPhone: String!
    billingAddress: Address!
    creditLimit: Float!
    availableCredit: Float!
    paymentTerms: Int!
    kybStatus: KYBStatus!
    isActive: Boolean!
    invoices: [Invoice!]!
    createdAt: Date!
    updatedAt: Date!
  }

  type Address {
    street: String!
    city: String!
    state: String!
    country: String!
    postalCode: String!
  }

  type Invoice {
    id: ID!
    clientId: ID!
    invoiceNumber: String!
    amount: Float!
    currency: String!
    dueDate: Date!
    status: InvoiceStatus!
    items: [InvoiceItem!]!
    paymentTerms: Int!
    createdAt: Date!
    updatedAt: Date!
  }

  type InvoiceItem {
    description: String!
    quantity: Int!
    unitPrice: Float!
    total: Float!
  }

  enum InvoiceStatus {
    DRAFT
    SENT
    VIEWED
    PAID
    OVERDUE
    CANCELLED
  }

  # Fraud Detection
  type FraudAlert {
    id: ID!
    transactionId: ID!
    riskScore: Float!
    riskLevel: RiskLevel!
    reasons: [String!]!
    status: AlertStatus!
    reviewedBy: ID
    reviewedAt: Date
    action: FraudAction
    createdAt: Date!
  }

  enum RiskLevel {
    LOW
    MEDIUM
    HIGH
    CRITICAL
  }

  enum AlertStatus {
    OPEN
    UNDER_REVIEW
    RESOLVED
    FALSE_POSITIVE
  }

  enum FraudAction {
    ALLOW
    BLOCK
    REVIEW
    REFUND
  }

  # Analytics & Reporting
  type TransactionAnalytics {
    totalCount: Int!
    totalVolume: Float!
    averageValue: Float!
    successRate: Float!
    byStatus: [StatusCount!]!
    byMethod: [MethodCount!]!
    byCountry: [CountryCount!]!
    timeline: [TimelinePoint!]!
  }

  type StatusCount {
    status: PaymentStatus!
    count: Int!
    volume: Float!
  }

  type MethodCount {
    method: PaymentMethod!
    count: Int!
    volume: Float!
  }

  type CountryCount {
    country: String!
    count: Int!
    volume: Float!
  }

  type TimelinePoint {
    date: Date!
    count: Int!
    volume: Float!
  }

  input AnalyticsFilter {
    startDate: Date
    endDate: Date
    merchantId: ID
    status: [PaymentStatus!]
    paymentMethod: [PaymentMethod!]
    country: String
    minAmount: Float
    maxAmount: Float
  }

  # Admin Operations
  type SystemStats {
    totalMerchants: Int!
    activeMerchants: Int!
    totalTransactions: Int!
    totalVolume: Float!
    systemHealth: SystemHealth!
    recentAlerts: [FraudAlert!]!
  }

  type SystemHealth {
    status: HealthStatus!
    uptime: Float!
    responseTime: Float!
    errorRate: Float!
    databaseConnections: Int!
    redisConnections: Int!
  }

  enum HealthStatus {
    HEALTHY
    DEGRADED
    CRITICAL
  }

  # Webhooks
  type WebhookEndpoint {
    id: ID!
    merchantId: ID!
    url: String!
    events: [WebhookEvent!]!
    secret: String!
    isActive: Boolean!
    createdAt: Date!
  }

  enum WebhookEvent {
    PAYMENT_SUCCESS
    PAYMENT_FAILED
    PAYMENT_REFUNDED
    INVOICE_CREATED
    INVOICE_PAID
    FRAUD_ALERT
  }

  input WebhookEndpointInput {
    url: String!
    events: [WebhookEvent!]!
  }

  # Queries
  type Query {
    # Authentication
    me: User

    # Merchants
    merchant(id: ID!): Merchant
    merchants(limit: Int, offset: Int, search: String): [Merchant!]!
    
    # Payments
    payment(id: ID!): Payment
    payments(filter: AnalyticsFilter, limit: Int, offset: Int): [Payment!]!
    
    # Corporate
    corporateClient(id: ID!): CorporateClient
    corporateClients(limit: Int, offset: Int): [CorporateClient!]!
    invoice(id: ID!): Invoice
    invoices(clientId: ID, status: InvoiceStatus, limit: Int, offset: Int): [Invoice!]!
    
    # Analytics
    transactionAnalytics(filter: AnalyticsFilter!): TransactionAnalytics!
    merchantAnalytics(merchantId: ID!, filter: AnalyticsFilter!): TransactionAnalytics!
    
    # Fraud
    fraudAlert(id: ID!): FraudAlert
    fraudAlerts(status: AlertStatus, riskLevel: RiskLevel, limit: Int, offset: Int): [FraudAlert!]!
    
    # Admin
    systemStats: SystemStats!
    
    # Webhooks
    webhookEndpoints(merchantId: ID!): [WebhookEndpoint!]!
  }

  # Mutations
  type Mutation {
    # Authentication
    login(input: LoginInput!): AuthPayload!
    register(input: RegisterInput!): AuthPayload!
    logout: Boolean!
    refreshToken: AuthPayload!
    
    # Merchant Management
    updateMerchant(id: ID!, input: JSON!): Merchant!
    approveMerchant(id: ID!): Merchant!
    suspendMerchant(id: ID!, reason: String!): Merchant!
    
    # Payment Processing
    processPayment(input: PaymentInput!): Payment!
    refundPayment(paymentId: ID!, amount: Float, reason: String): Payment!
    cancelPayment(paymentId: ID!, reason: String!): Payment!
    
    # Corporate Billing
    createCorporateClient(input: JSON!): CorporateClient!
    updateCorporateClient(id: ID!, input: JSON!): CorporateClient!
    createInvoice(input: JSON!): Invoice!
    payInvoice(invoiceId: ID!, paymentInput: PaymentInput!): Invoice!
    
    # Fraud Management
    reviewFraudAlert(id: ID!, action: FraudAction!, notes: String): FraudAlert!
    addToBlacklist(type: String!, value: String!, reason: String!): Boolean!
    removeFromBlacklist(type: String!, value: String!): Boolean!
    
    # Webhooks
    createWebhookEndpoint(merchantId: ID!, input: WebhookEndpointInput!): WebhookEndpoint!
    updateWebhookEndpoint(id: ID!, input: WebhookEndpointInput!): WebhookEndpoint!
    deleteWebhookEndpoint(id: ID!): Boolean!
    testWebhook(id: ID!): Boolean!
    
    # File Uploads
    uploadKYBDocument(merchantId: ID!, documentType: String!, file: Upload!): Boolean!
  }

  # Subscriptions for real-time updates
  type Subscription {
    paymentUpdated(merchantId: ID): Payment!
    fraudAlertCreated: FraudAlert!
    merchantStatusChanged(merchantId: ID): Merchant!
    invoiceStatusChanged(clientId: ID): Invoice!
    systemHealthChanged: SystemHealth!
  }
`;

module.exports = typeDefs;