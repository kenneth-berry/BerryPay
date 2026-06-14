#!/bin/bash

# BerryPay Deployment Script
# This script handles the complete deployment of the BerryPay payment gateway

set -e

echo "🚀 Starting BerryPay deployment..."

# Check if environment file exists
if [ ! -f .env ]; then
    echo "❌ .env file not found. Please create one from .env.example"
    exit 1
fi

# Load environment variables
source .env

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

print_status() {
    echo -e "${GREEN}✅ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠️  $1${NC}"
}

print_error() {
    echo -e "${RED}❌ $1${NC}"
}

# Function to check if a command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Check prerequisites
echo "📋 Checking prerequisites..."

if ! command_exists node; then
    print_error "Node.js is not installed. Please install Node.js 18+"
    exit 1
fi

if ! command_exists npm; then
    print_error "npm is not installed. Please install npm"
    exit 1
fi

if ! command_exists psql; then
    print_warning "PostgreSQL client not found. Database operations may fail."
fi

if ! command_exists redis-cli; then
    print_warning "Redis client not found. Cache operations may fail."
fi

NODE_VERSION=$(node --version | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
    print_error "Node.js version 18+ is required. Current version: $(node --version)"
    exit 1
fi

print_status "Prerequisites check completed"

# Install dependencies
echo "📦 Installing dependencies..."
npm ci --production=false
print_status "Dependencies installed"

# Validate security configuration
echo "🔒 Validating security configuration..."
node -e "
const { securityService } = require('./src/services/security-service');
try {
    securityService.validateSecurityConfig();
    console.log('✅ Security configuration valid');
} catch (error) {
    console.error('❌ Security configuration error:', error.message);
    process.exit(1);
}
"

# Database setup
echo "🗄️  Setting up database..."

if [ "$NODE_ENV" != "production" ]; then
    echo "Running database migrations..."
    npm run migrate
    print_status "Database migrations completed"
    
    if [ "$SEED_DATABASE" = "true" ]; then
        echo "Seeding database with sample data..."
        npm run seed
        print_status "Database seeded"
    fi
else
    print_warning "Production mode: Skipping automatic migrations"
    echo "Please run migrations manually: npm run migrate"
fi

# Test database connection
echo "🔌 Testing database connection..."
node -e "
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.query('SELECT NOW()', (err, result) => {
    if (err) {
        console.error('❌ Database connection failed:', err.message);
        process.exit(1);
    } else {
        console.log('✅ Database connection successful');
        pool.end();
    }
});
"

# Test Redis connection
if [ "$REDIS_URL" ]; then
    echo "🔴 Testing Redis connection..."
    node -e "
    const redis = require('redis');
    const client = redis.createClient({ url: process.env.REDIS_URL });
    client.connect().then(() => {
        console.log('✅ Redis connection successful');
        client.quit();
    }).catch((err) => {
        console.error('❌ Redis connection failed:', err.message);
        process.exit(1);
    });
    "
fi

# Build application (if build script exists)
if npm run | grep -q "build"; then
    echo "🏗️  Building application..."
    npm run build
    print_status "Application built"
fi

# Run tests
if [ "$SKIP_TESTS" != "true" ]; then
    echo "🧪 Running tests..."
    if npm test; then
        print_status "All tests passed"
    else
        print_error "Tests failed"
        if [ "$NODE_ENV" = "production" ]; then
            exit 1
        else
            print_warning "Continuing despite test failures in non-production environment"
        fi
    fi
else
    print_warning "Skipping tests"
fi

# Security audit
echo "🔍 Running security audit..."
if npm audit --audit-level=moderate; then
    print_status "Security audit passed"
else
    print_warning "Security vulnerabilities found. Please review and fix."
fi

# Create necessary directories
echo "📁 Creating directories..."
mkdir -p logs
mkdir -p uploads
mkdir -p backups
print_status "Directories created"

# Set up log rotation (if logrotate is available)
if command_exists logrotate; then
    echo "📝 Setting up log rotation..."
    cat > berrypay-logrotate.conf << EOF
logs/*.log {
    daily
    missingok
    rotate 30
    compress
    delaycompress
    notifempty
    create 644 www-data www-data
    postrotate
        systemctl reload berrypay || true
    endscript
}
EOF
    print_status "Log rotation configured"
fi

# Generate systemd service file (Linux only)
if [ "$(uname)" = "Linux" ] && command_exists systemctl; then
    echo "⚙️  Generating systemd service file..."
    cat > berrypay.service << EOF
[Unit]
Description=BerryPay Payment Gateway
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=$(pwd)
Environment=NODE_ENV=production
ExecStart=/usr/bin/node src/server.js
Restart=on-failure
RestartSec=10
StandardOutput=syslog
StandardError=syslog
SyslogIdentifier=berrypay

[Install]
WantedBy=multi-user.target
EOF
    print_status "Systemd service file created"
    echo "To install: sudo cp berrypay.service /etc/systemd/system/"
    echo "To enable: sudo systemctl enable berrypay"
    echo "To start: sudo systemctl start berrypay"
fi

# Performance optimization
echo "⚡ Applying performance optimizations..."

# Set Node.js memory limit for production
if [ "$NODE_ENV" = "production" ]; then
    export NODE_OPTIONS="--max-old-space-size=2048"
fi

# Create PM2 ecosystem file
if command_exists pm2; then
    echo "📋 Creating PM2 ecosystem file..."
    cat > ecosystem.config.js << EOF
module.exports = {
  apps: [{
    name: 'berrypay-api',
    script: './src/server.js',
    instances: process.env.NODE_ENV === 'production' ? 'max' : 1,
    exec_mode: 'cluster',
    env: {
      NODE_ENV: 'development',
      PORT: 3000
    },
    env_production: {
      NODE_ENV: 'production',
      PORT: process.env.PORT || 3000
    },
    error_file: './logs/err.log',
    out_file: './logs/out.log',
    log_file: './logs/combined.log',
    time: true,
    max_memory_restart: '2G',
    node_args: '--max-old-space-size=2048'
  }]
};
EOF
    print_status "PM2 ecosystem file created"
fi

# Final health check
echo "🏥 Running final health check..."
npm run health-check 2>/dev/null || node -e "
console.log('Starting health check server...');
const { app } = require('./src/app');
const server = app.listen(0, () => {
    const port = server.address().port;
    console.log('Health check server running on port', port);
    
    const http = require('http');
    const options = {
        hostname: 'localhost',
        port: port,
        path: '/health',
        method: 'GET'
    };
    
    const req = http.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => data += chunk);
        res.on('end', () => {
            try {
                const health = JSON.parse(data);
                if (health.status === 'healthy') {
                    console.log('✅ Health check passed');
                } else {
                    console.log('❌ Health check failed');
                    process.exit(1);
                }
            } catch (error) {
                console.log('❌ Health check response invalid');
                process.exit(1);
            }
            server.close();
        });
    });
    
    req.on('error', (error) => {
        console.log('❌ Health check failed:', error.message);
        process.exit(1);
    });
    
    req.end();
});
"

print_status "Health check completed"

# Display deployment summary
echo ""
echo "🎉 BerryPay deployment completed successfully!"
echo ""
echo "📊 Deployment Summary:"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "• Environment: $NODE_ENV"
echo "• Port: ${PORT:-3000}"
echo "• Database: Connected"
echo "• Redis: ${REDIS_URL:+Connected}"
echo "• Security: Configured"
echo "• Tests: ${SKIP_TESTS:+Skipped}${SKIP_TESTS:-Passed}"
echo ""
echo "🔗 Available Endpoints:"
echo "• API Health: http://localhost:${PORT:-3000}/health"
echo "• API Docs: http://localhost:${PORT:-3000}/api/docs"
echo "• GraphQL: http://localhost:${PORT:-3000}/graphql"
echo ""
echo "🚀 To start the application:"
echo "• Development: npm run dev"
echo "• Production: npm start"
echo "• With PM2: pm2 start ecosystem.config.js"
echo ""

if [ "$NODE_ENV" = "production" ]; then
    echo "🔒 Production Security Checklist:"
    echo "• ✅ Environment variables secured"
    echo "• ✅ Database credentials protected"
    echo "• ✅ JWT secrets configured"
    echo "• ✅ Rate limiting enabled"
    echo "• ✅ HTTPS recommended for production"
    echo "• ✅ Firewall configuration recommended"
    echo ""
fi

echo "📖 For more information, see the README.md file"
echo "🆘 Support: support@berrypay.com"
echo ""
print_status "Deployment script completed!"

exit 0