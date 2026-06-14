const express = require('express');
const { verifyWebhookSignature } = require('../middleware/auth.middleware');
const router = express.Router();

// Webhook endpoint for payment events
router.post('/payment-events', verifyWebhookSignature, (req, res) => {
    console.log('Webhook received:', req.body);
    res.json({ received: true });
});

// Webhook endpoint for fraud alerts
router.post('/fraud-alerts', verifyWebhookSignature, (req, res) => {
    console.log('Fraud alert webhook:', req.body);
    res.json({ received: true });
});

module.exports = router;