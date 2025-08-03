// server.js - Основний файл backend сервера
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const mqtt = require('mqtt');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Google OAuth2 Client
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// JWT Secret
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-this';

// Middleware
app.use(cors({
  origin: '*', // Для локальної розробки дозволяємо всі origins
  credentials: true
}));
app.use(express.json());

// PostgreSQL підключення
const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'solar_controller',
  password: process.env.DB_PASSWORD || 'postgres',
  port: process.env.DB_PORT || 5432,
});

// MQTT підключення (локальний Mosquitto)
const mqttOptions = {
  host: process.env.MQTT_HOST || 'localhost',
  port: process.env.MQTT_PORT || 1883,
  protocol: process.env.MQTT_PROTOCOL || 'mqtt',
  reconnectPeriod: 1000,
};

// Додаємо автентифікацію якщо вона налаштована
if (process.env.MQTT_USERNAME) {
  mqttOptions.username = process.env.MQTT_USERNAME;
  mqttOptions.password = process.env.MQTT_PASSWORD;
}

const mqttClient = mqtt.connect(mqttOptions);

// Зберігаємо статуси пристроїв в пам'яті для швидкого доступу
const deviceStatuses = new Map();
const deviceConfirmationCodes = new Map();

// MQTT обробники
mqttClient.on('connect', () => {
  console.log('✅ Connected to MQTT broker');
  mqttClient.subscribe('solar/+/status');
  mqttClient.subscribe('solar/+/online');
  console.log('📡 Subscribed to solar/+/status and solar/+/online');
});

mqttClient.on('error', (error) => {
  console.error('❌ MQTT connection error:', error);
});

mqttClient.on('message', async (topic, message) => {
  const topicParts = topic.split('/');
  const deviceId = topicParts[1];
  const messageType = topicParts[2];
  
  try {
    if (messageType === 'status') {
      const status = JSON.parse(message.toString());
      
      // Зберігаємо код підтвердження
      if (status.confirmationCode) {
        deviceConfirmationCodes.set(deviceId, status.confirmationCode);
        console.log(`📝 Received confirmation code for ${deviceId}: ${status.confirmationCode}`);
      }
      
      // Оновлюємо статус пристрою
      deviceStatuses.set(deviceId, {
        ...status,
        lastSeen: new Date(),
        online: true
      });
      
      // Перевіряємо чи пристрій зареєстрований в БД
      const deviceExists = await pool.query(
        'SELECT id FROM devices WHERE device_id = $1',
        [deviceId]
      );
      
      if (deviceExists.rows.length > 0) {
        await saveDeviceStatus(deviceId, status);
      }
      
      console.log(`📊 Status update from ${deviceId}:`, {
        relay: status.relayState,
        wifi: status.wifiRSSI,
        uptime: status.uptime
      });
      
    } else if (messageType === 'online') {
      const isOnline = message.toString() === 'true';
      const currentStatus = deviceStatuses.get(deviceId) || {};
      deviceStatuses.set(deviceId, {
        ...currentStatus,
        online: isOnline,
        lastSeen: new Date()
      });
      console.log(`${isOnline ? '🟢' : '🔴'} Device ${deviceId} is ${isOnline ? 'online' : 'offline'}`);
    }
  } catch (error) {
    console.error(`Error processing MQTT message on ${topic}:`, error);
  }
});

// Middleware для перевірки JWT токена
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }
  
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      console.error('JWT verification error:', err);
      return res.status(403).json({ error: 'Invalid token' });
    }
    req.user = user;
    next();
  });
};

// ========== API ROUTES ==========

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    mqtt: mqttClient.connected,
    timestamp: new Date()
  });
});

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    message: 'Solar Controller API',
    version: '1.0.0',
    endpoints: {
      health: '/health',
      auth: '/api/auth/*',
      devices: '/api/devices/*'
    }
  });
});

// ========== AUTH ENDPOINTS ==========

// Google OAuth2 login
app.post('/api/auth/google', async (req, res) => {
  const client = await pool.connect();
  try {
    const { credential } = req.body;
    
    console.log('🔐 Google login attempt...');
    
    // Verify Google token
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID
    });
    
    const payload = ticket.getPayload();
    const googleId = payload['sub'];
    const email = payload['email'];
    const name = payload['name'];
    const picture = payload['picture'];
    
    await client.query('BEGIN');
    
    // Check if user exists
    let user = await client.query(
      'SELECT * FROM users WHERE google_id = $1',
      [googleId]
    );
    
    if (user.rows.length === 0) {
      // Create new user
      console.log(`👤 Creating new user: ${email}`);
      user = await client.query(
        `INSERT INTO users (google_id, email, name, picture, created_at, last_login) 
         VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) 
         RETURNING *`,
        [googleId, email, name, picture]
      );
    } else {
      // Update user info
      console.log(`👤 Updating user: ${email}`);
      user = await client.query(
        `UPDATE users 
         SET email = $2, name = $3, picture = $4, last_login = CURRENT_TIMESTAMP
         WHERE google_id = $1
         RETURNING *`,
        [googleId, email, name, picture]
      );
    }
    
    await client.query('COMMIT');
    
    // Generate JWT token
    const token = jwt.sign(
      { 
        id: user.rows[0].id,
        googleId: user.rows[0].google_id,
        email: user.rows[0].email
      },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    
    console.log(`✅ Login successful for ${email}`);
    
    res.json({
      token,
      user: {
        id: user.rows[0].id,
        email: user.rows[0].email,
        name: user.rows[0].name,
        picture: user.rows[0].picture
      }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error in Google auth:', error);
    res.status(500).json({ error: 'Authentication failed' });
  } finally {
    client.release();
  }
});

// Get current user info
app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, email, name, picture FROM users WHERE id = $1',
      [req.user.id]
    );
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error fetching user:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========== DEVICE ENDPOINTS ==========

// Get all devices for authenticated user
app.get('/api/devices', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT DISTINCT d.*, ud.is_owner, ud.added_at
       FROM devices d
       JOIN user_devices ud ON d.id = ud.device_id
       WHERE ud.user_id = $1
       ORDER BY ud.added_at DESC`,
      [req.user.id]
    );
    
    // Додаємо статуси з пам'яті
    const devices = result.rows.map(device => ({
      ...device,
      status: deviceStatuses.get(device.device_id) || { online: false }
    }));
    
    console.log(`📱 User ${req.user.email} fetched ${devices.length} devices`);
    res.json(devices);
  } catch (error) {
    console.error('Error fetching devices:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Add new device
app.post('/api/devices', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const { deviceId, confirmationCode, name } = req.body;
    
    console.log(`🔗 Adding device ${deviceId} for user ${req.user.email}`);
    
    // Verify confirmation code
    const storedCode = deviceConfirmationCodes.get(deviceId);
    if (!storedCode || storedCode !== confirmationCode) {
      await client.query('ROLLBACK');
      console.log(`❌ Invalid confirmation code for ${deviceId}`);
      return res.status(400).json({ error: 'Invalid confirmation code or device not found' });
    }
    
    // Check if device exists
    let deviceResult = await client.query(
      'SELECT id FROM devices WHERE device_id = $1',
      [deviceId]
    );
    
    let deviceDbId;
    let isNewDevice = false;
    
    if (deviceResult.rows.length === 0) {
      // Create new device
      deviceResult = await client.query(
        'INSERT INTO devices (device_id, name) VALUES ($1, $2) RETURNING id',
        [deviceId, name || `Solar Controller ${deviceId.slice(-4)}`]
      );
      deviceDbId = deviceResult.rows[0].id;
      isNewDevice = true;
      console.log(`✨ Created new device: ${deviceId}`);
    } else {
      deviceDbId = deviceResult.rows[0].id;
      console.log(`🔄 Device already exists: ${deviceId}`);
    }
    
    // Check if user already has access
    const accessCheck = await client.query(
      'SELECT * FROM user_devices WHERE user_id = $1 AND device_id = $2',
      [req.user.id, deviceDbId]
    );
    
    if (accessCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'You already have access to this device' });
    }
    
    // Add user-device relationship
    await client.query(
      'INSERT INTO user_devices (user_id, device_id, is_owner) VALUES ($1, $2, $3)',
      [req.user.id, deviceDbId, isNewDevice]
    );
    
    await client.query('COMMIT');
    
    // Return full device info
    const fullDevice = await client.query(
      `SELECT d.*, ud.is_owner, ud.added_at
       FROM devices d
       JOIN user_devices ud ON d.id = ud.device_id
       WHERE d.id = $1 AND ud.user_id = $2`,
      [deviceDbId, req.user.id]
    );
    
    const device = {
      ...fullDevice.rows[0],
      status: deviceStatuses.get(deviceId) || { online: false }
    };
    
    console.log(`✅ Device ${deviceId} added successfully`);
    res.json(device);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error adding device:', error);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

// Delete device (remove user access)
app.delete('/api/devices/:deviceId', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const { deviceId } = req.params;
    
    console.log(`🗑️  Removing device ${deviceId} for user ${req.user.email}`);
    
    const deviceResult = await client.query(
      'SELECT id FROM devices WHERE device_id = $1',
      [deviceId]
    );
    
    if (deviceResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Device not found' });
    }
    
    const deviceDbId = deviceResult.rows[0].id;
    
    // Remove user-device relationship
    await client.query(
      'DELETE FROM user_devices WHERE user_id = $1 AND device_id = $2',
      [req.user.id, deviceDbId]
    );
    
    // Check if any users remain
    const remainingUsers = await client.query(
      'SELECT COUNT(*) FROM user_devices WHERE device_id = $1',
      [deviceDbId]
    );
    
    // If no users remain, delete device
    if (parseInt(remainingUsers.rows[0].count) === 0) {
      await client.query(
        'DELETE FROM devices WHERE id = $1',
        [deviceDbId]
      );
      console.log(`🗑️  Device ${deviceId} completely removed (no users left)`);
    }
    
    await client.query('COMMIT');
    console.log(`✅ Device ${deviceId} removed for user ${req.user.email}`);
    res.json({ success: true });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error deleting device:', error);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

// Control device
app.post('/api/devices/:deviceId/control', authenticateToken, async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { command, state } = req.body;
    
    console.log(`🎮 Control command for ${deviceId}: ${command} = ${state}`);
    
    // Verify user has access to device
    const accessCheck = await pool.query(
      `SELECT 1 FROM user_devices ud
       JOIN devices d ON d.id = ud.device_id
       WHERE ud.user_id = $1 AND d.device_id = $2`,
      [req.user.id, deviceId]
    );
    
    if (accessCheck.rows.length === 0) {
      return res.status(403).json({ error: 'Access denied' });
    }
    
    const topic = `solar/${deviceId}/command`;
    const payload = JSON.stringify({ command, state });
    
    mqttClient.publish(topic, payload, (error) => {
      if (error) {
        console.error(`❌ MQTT publish error:`, error);
        res.status(500).json({ error: 'Failed to send command' });
      } else {
        console.log(`✅ Command sent to ${deviceId}`);
        res.json({ success: true });
      }
    });
  } catch (error) {
    console.error('Error controlling device:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Share device with another user
app.post('/api/devices/:deviceId/share', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const { deviceId } = req.params;
    const { email } = req.body;
    
    console.log(`🤝 Sharing device ${deviceId} with ${email}`);
    
    // Verify owner has rights
    const ownerResult = await client.query(
      `SELECT ud.is_owner 
       FROM user_devices ud
       JOIN devices d ON d.id = ud.device_id
       WHERE ud.user_id = $1 AND d.device_id = $2`,
      [req.user.id, deviceId]
    );
    
    if (ownerResult.rows.length === 0 || !ownerResult.rows[0].is_owner) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Only owner can share device' });
    }
    
    // Find target user by email
    const targetUser = await client.query(
      'SELECT id FROM users WHERE email = $1',
      [email]
    );
    
    if (targetUser.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'User not found. They need to login first.' });
    }
    
    const targetUserId = targetUser.rows[0].id;
    
    // Find device
    const deviceResult = await client.query(
      'SELECT id FROM devices WHERE device_id = $1',
      [deviceId]
    );
    
    const deviceDbId = deviceResult.rows[0].id;
    
    // Check existing access
    const existingAccess = await client.query(
      'SELECT * FROM user_devices WHERE user_id = $1 AND device_id = $2',
      [targetUserId, deviceDbId]
    );
    
    if (existingAccess.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'User already has access to this device' });
    }
    
    // Add access
    await client.query(
      'INSERT INTO user_devices (user_id, device_id, is_owner) VALUES ($1, $2, false)',
      [targetUserId, deviceDbId]
    );
    
    await client.query('COMMIT');
    console.log(`✅ Device ${deviceId} shared with ${email}`);
    res.json({ success: true });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error sharing device:', error);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

// ========== HELPER FUNCTIONS ==========

async function saveDeviceStatus(deviceId, status) {
  try {
    await pool.query(
      `INSERT INTO device_history (device_id, relay_state, wifi_rssi, uptime, free_heap)
       VALUES ($1, $2, $3, $4, $5)`,
      [deviceId, status.relayState, status.wifiRSSI, status.uptime, status.freeHeap]
    );
  } catch (error) {
    console.error('Error saving device status:', error);
  }
}

// ========== DATABASE INITIALIZATION ==========

async function initDatabase() {
  try {
    console.log('🔍 Checking database connection...');
    
    // Test connection
    const result = await pool.query('SELECT NOW()');
    console.log('✅ Database connected at:', result.rows[0].now);
    
    // Check if tables exist
    const tables = await pool.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public'
    `);
    
    if (tables.rows.length === 0) {
      console.log('⚠️  No tables found. Please run: node reset-database.js');
    } else {
      console.log('📊 Found tables:', tables.rows.map(t => t.table_name).join(', '));
    }
  } catch (error) {
    console.error('❌ Database connection error:', error.message);
    console.log('💡 Make sure PostgreSQL is running and database exists');
    process.exit(1);
  }
}

// ========== PERIODIC TASKS ==========

// Check device online status every 30 seconds
setInterval(() => {
  const now = new Date();
  let onlineCount = 0;
  let offlineCount = 0;
  
  deviceStatuses.forEach((status, deviceId) => {
    const timeSinceLastSeen = now - status.lastSeen;
    if (timeSinceLastSeen > 30000) { // 30 seconds
      if (status.online) {
        status.online = false;
        console.log(`🔴 Device ${deviceId} marked as offline`);
        offlineCount++;
      }
    } else if (status.online) {
      onlineCount++;
    }
  });
  
  if (deviceStatuses.size > 0) {
    console.log(`📊 Device status: ${onlineCount} online, ${offlineCount} offline`);
  }
}, 30000);

// Clean old history data every 24 hours
setInterval(async () => {
  try {
    const result = await pool.query(
      'DELETE FROM device_history WHERE timestamp < NOW() - INTERVAL \'30 days\''
    );
    console.log(`🧹 Cleaned ${result.rowCount} old history records`);
  } catch (error) {
    console.error('Error cleaning old data:', error);
  }
}, 24 * 60 * 60 * 1000);

// ========== START SERVER ==========

app.listen(PORT, async () => {
  console.log('\n🚀 Solar Controller Backend Server');
  console.log('==================================');
  console.log(`📡 Server running on port ${PORT}`);
  console.log(`🌐 API URL: http://localhost:${PORT}`);
  console.log(`🔧 Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`📊 Database: ${process.env.DB_NAME || 'solar_controller'}`);
  console.log(`🔌 MQTT Broker: ${process.env.MQTT_HOST || 'localhost'}:${process.env.MQTT_PORT || 1883}`);
  console.log('==================================\n');
  
  await initDatabase();
});

// ========== GRACEFUL SHUTDOWN ==========

process.on('SIGTERM', () => {
  console.log('\n⚠️  SIGTERM signal received: closing HTTP server');
  
  // Close server
  app.close(() => {
    console.log('✅ HTTP server closed');
  });
  
  // Close MQTT
  mqttClient.end();
  console.log('✅ MQTT connection closed');
  
  // Close database
  pool.end();
  console.log('✅ Database connection closed');
  
  process.exit(0);
});