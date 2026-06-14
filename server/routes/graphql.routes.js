const express = require('express');
const router = express.Router();

// GraphQL placeholder - will be implemented later
router.post('/', (req, res) => {
    res.json({
        data: {
            message: 'GraphQL endpoint - implementation in progress'
        }
    });
});

module.exports = router;