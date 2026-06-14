const crypto = require('crypto');

class SecurityService {
  constructor() {
    this.encryptionKey = process.env.ENCRYPTION_KEY;
    this.algorithm = 'aes-256-gcm';
  }

  // PCI-DSS compliant card data encryption
  encryptSensitiveData(data) {
    try {
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipher(this.algorithm, this.encryptionKey);
      cipher.setAAD(Buffer.from('BerryPay', 'utf8'));

      let encrypted = cipher.update(JSON.stringify(data), 'utf8', 'hex');
      encrypted += cipher.final('hex');
      
      const authTag = cipher.getAuthTag();
      
      return {
        encrypted,
        iv: iv.toString('hex'),
        authTag: authTag.toString('hex'),
      };
    } catch (error) {
      throw new Error('Encryption failed: ' + error.message);
    }
  }

  decryptSensitiveData(encryptedData) {
    try {
      const { encrypted, iv, authTag } = encryptedData;
      const decipher = crypto.createDecipher(this.algorithm, this.encryptionKey);
      
      decipher.setAAD(Buffer.from('BerryPay', 'utf8'));
      decipher.setAuthTag(Buffer.from(authTag, 'hex'));
      
      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      
      return JSON.parse(decrypted);
    } catch (error) {
      throw new Error('Decryption failed: ' + error.message);
    }
  }

  // Tokenize card numbers for PCI compliance
  tokenizeCardNumber(cardNumber) {
    const hash = crypto.createHash('sha256');
    hash.update(cardNumber + this.encryptionKey);
    return 'tok_' + hash.digest('hex').substring(0, 24);
  }

  // Mask sensitive data for logging
  maskCardNumber(cardNumber) {
    if (!cardNumber || cardNumber.length < 8) return cardNumber;
    return cardNumber.substring(0, 4) + '****' + cardNumber.substring(cardNumber.length - 4);
  }

  maskEmail(email) {
    if (!email || !email.includes('@')) return email;
    const [local, domain] = email.split('@');
    return local.substring(0, 2) + '***@' + domain;
  }

  maskPhone(phone) {
    if (!phone || phone.length < 6) return phone;
    return phone.substring(0, 3) + '***' + phone.substring(phone.length - 2);
  }

  // Generate secure random tokens
  generateSecureToken(length = 32) {
    return crypto.randomBytes(length).toString('hex');
  }

  // Hash passwords with salt
  hashPassword(password, salt = null) {
    const actualSalt = salt || crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync(password, actualSalt, 100000, 32, 'sha256');
    return {
      hash: hash.toString('hex'),
      salt: actualSalt,
    };
  }

  verifyPassword(password, hashedPassword, salt) {
    const hash = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256');
    return hash.toString('hex') === hashedPassword;
  }

  // Generate HMAC signatures for API authentication
  generateHMACSignature(data, secret) {
    return crypto.createHmac('sha256', secret)
      .update(JSON.stringify(data))
      .digest('hex');
  }

  verifyHMACSignature(data, signature, secret) {
    const expectedSignature = this.generateHMACSignature(data, secret);
    return crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  }

  // Data sanitization
  sanitizeInput(input) {
    if (typeof input !== 'string') return input;
    
    // Remove potentially dangerous characters
    return input
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/[<>\"']/g, '')
      .trim();
  }

  // Validate and sanitize card data
  sanitizeCardData(cardData) {
    return {
      number: cardData.number?.replace(/\D/g, ''),
      expiryMonth: cardData.expiryMonth?.replace(/\D/g, '').substring(0, 2),
      expiryYear: cardData.expiryYear?.replace(/\D/g, '').substring(0, 4),
      cvv: cardData.cvv?.replace(/\D/g, '').substring(0, 4),
      holderName: this.sanitizeInput(cardData.holderName),
    };
  }

  // IP address validation and geolocation
  isValidIPAddress(ip) {
    const ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    const ipv6Regex = /^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$/;
    return ipv4Regex.test(ip) || ipv6Regex.test(ip);
  }

  // Check if IP is from a known proxy/VPN service
  isProxyIP(ip) {
    // In production, integrate with IP intelligence services
    const knownProxyRanges = [
      '10.0.0.0/8',
      '172.16.0.0/12',
      '192.168.0.0/16',
    ];
    
    // Simple check - in production use proper IP range checking
    return knownProxyRanges.some(range => ip.startsWith(range.split('/')[0].split('.').slice(0, 2).join('.')));
  }

  // Rate limiting helpers
  generateRateLimitKey(identifier, action) {
    return `ratelimit:${action}:${crypto.createHash('md5').update(identifier).digest('hex')}`;
  }

  // Secure session management
  generateSessionId() {
    return crypto.randomBytes(32).toString('hex');
  }

  // Data integrity verification
  generateChecksum(data) {
    return crypto.createHash('sha256')
      .update(JSON.stringify(data))
      .digest('hex');
  }

  verifyChecksum(data, expectedChecksum) {
    const actualChecksum = this.generateChecksum(data);
    return actualChecksum === expectedChecksum;
  }

  // Secure file upload validation
  validateFileUpload(file) {
    const allowedTypes = ['image/jpeg', 'image/png', 'application/pdf', 'application/msword'];
    const maxSize = 5 * 1024 * 1024; // 5MB

    if (!allowedTypes.includes(file.mimetype)) {
      throw new Error('File type not allowed');
    }

    if (file.size > maxSize) {
      throw new Error('File size too large');
    }

    // Check file signature (magic numbers)
    const fileSignatures = {
      'image/jpeg': [0xFF, 0xD8, 0xFF],
      'image/png': [0x89, 0x50, 0x4E, 0x47],
      'application/pdf': [0x25, 0x50, 0x44, 0x46],
    };

    if (fileSignatures[file.mimetype]) {
      const signature = Array.from(file.buffer.slice(0, 4));
      const expectedSignature = fileSignatures[file.mimetype];
      
      if (!expectedSignature.every((byte, index) => byte === signature[index])) {
        throw new Error('File signature mismatch');
      }
    }

    return true;
  }

  // SQL injection prevention helpers
  escapeSQL(value) {
    if (typeof value === 'string') {
      return value.replace(/'/g, "''");
    }
    return value;
  }

  // XSS prevention
  escapeHTML(text) {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    };
    return text.replace(/[&<>"']/g, m => map[m]);
  }

  // CSRF token generation and validation
  generateCSRFToken(sessionId) {
    const timestamp = Date.now().toString();
    const data = sessionId + timestamp;
    const signature = crypto.createHmac('sha256', this.encryptionKey)
      .update(data)
      .digest('hex');
    
    return Buffer.from(JSON.stringify({
      timestamp,
      signature
    })).toString('base64');
  }

  verifyCSRFToken(token, sessionId, maxAge = 3600000) { // 1 hour default
    try {
      const decoded = JSON.parse(Buffer.from(token, 'base64').toString());
      const { timestamp, signature } = decoded;
      
      // Check token age
      if (Date.now() - parseInt(timestamp) > maxAge) {
        return false;
      }
      
      // Verify signature
      const data = sessionId + timestamp;
      const expectedSignature = crypto.createHmac('sha256', this.encryptionKey)
        .update(data)
        .digest('hex');
      
      return crypto.timingSafeEqual(
        Buffer.from(signature, 'hex'),
        Buffer.from(expectedSignature, 'hex')
      );
    } catch (error) {
      return false;
    }
  }

  // Audit logging helpers
  generateAuditHash(auditData) {
    const data = {
      ...auditData,
      timestamp: Date.now(),
    };
    
    return {
      data,
      hash: crypto.createHash('sha256')
        .update(JSON.stringify(data))
        .digest('hex')
    };
  }

  // Secure configuration validation
  validateSecurityConfig() {
    const requiredEnvVars = [
      'JWT_SECRET',
      'ENCRYPTION_KEY',
      'WEBHOOK_SECRET',
    ];

    const missing = requiredEnvVars.filter(varName => !process.env[varName]);
    
    if (missing.length > 0) {
      throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }

    // Validate key lengths
    if (process.env.JWT_SECRET.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters long');
    }

    if (process.env.ENCRYPTION_KEY.length < 32) {
      throw new Error('ENCRYPTION_KEY must be at least 32 characters long');
    }

    return true;
  }
}

const securityService = new SecurityService();

module.exports = { securityService };