const http = require('http');

const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
<!DOCTYPE html>
<html>
<head>
    <title>BerryPay - Connection Test</title>
    <style>
        body { font-family: Arial, sans-serif; margin: 40px; background: #f5f5f5; }
        .container { background: white; padding: 30px; border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
        .success { color: #28a745; font-size: 24px; margin-bottom: 20px; }
        .info { background: #e3f2fd; padding: 15px; border-radius: 5px; margin: 10px 0; }
        a { color: #007bff; text-decoration: none; padding: 10px 20px; background: #007bff; color: white; border-radius: 5px; display: inline-block; margin: 5px; }
        a:hover { background: #0056b3; }
    </style>
</head>
<body>
    <div class="container">
        <h1 class="success">✅ BerryPay Server Connected Successfully!</h1>
        <div class="info">
            <strong>🎉 Great! The connection is working.</strong><br>
            Now you can access the full BerryPay testing interface.
        </div>
        
        <h3>Available Test Interfaces:</h3>
        <a href="/test">🏠 Main Test Interface</a>
        <a href="/merchant">🏪 Merchant Dashboard</a>
        <a href="/admin">👑 Admin Dashboard</a>
        
        <div class="info">
            <strong>Next Steps:</strong><br>
            1. Click on any interface above to start testing<br>
            2. Use test credentials: admin@berrypay.com / admin123<br>
            3. Try the hybrid checkout with different payment methods<br>
            4. Explore the admin and merchant dashboards
        </div>
    </div>
</body>
</html>
    `);
});

const PORT = process.env.PORT || 8080;
server.listen(PORT, 'localhost', () => {
    console.log(`
🚀 Simple Test Server Running!
📍 URL: http://localhost:${PORT}
🔗 Click the link above to test the connection
    `);
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.log(`❌ Port ${PORT} is already in use. Trying port ${PORT + 1}...`);
        server.listen(PORT + 1, 'localhost');
    } else {
        console.error('Server error:', err);
    }
});