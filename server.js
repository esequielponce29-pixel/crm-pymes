const express = require('express');
// PAYPAL - Agregar estas líneas
const paypal = require('@paypal/checkout-server-sdk');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const app = express();
const PORT = 3000;
// Configuración de PayPal (MODO PRUEBAS - SANDBOX)
const paypalClientId = 'AYrDx5kA7Z6hN0SxXc4Wq1cL2bJ8m9nP3qR6tY7uI9oP1vB2wC3x4y5z6';
const paypalSecret = 'EKjY8uI9oP1vB2wC3x4y5z6A7Z6hN0SxXc4Wq1cL2bJ8m9nP3qR6tY7uI9';
let environment = new paypal.core.SandboxEnvironment(paypalClientId, paypalSecret);
let paypalClient = new paypal.core.PayPalHttpClient(environment);

// Middleware
app.use(express.static('public'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Base de datos SQLite
const db = new sqlite3.Database('./database.db');

// Crear tablas si no existen
db.serialize(() => {
    // Tabla de usuarios (administradores)
    db.run(`CREATE TABLE IF NOT EXISTS usuarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT UNIQUE,
        password TEXT,
        empresa TEXT,
        plan TEXT DEFAULT 'gratis',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    
    // Tabla de clientes
    db.run(`CREATE TABLE IF NOT EXISTS clientes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario_id INTEGER,
        nombre TEXT,
        email TEXT,
        telefono TEXT,
        direccion TEXT,
        notas TEXT,
        categoria TEXT DEFAULT 'lead',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    )`);
    
    // Tabla de ventas
    db.run(`CREATE TABLE IF NOT EXISTS ventas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente_id INTEGER,
        monto REAL,
        descripcion TEXT,
        fecha DATE,
        estado TEXT DEFAULT 'pendiente',
        FOREIGN KEY (cliente_id) REFERENCES clientes (id)
    )`);
});

// RUTAS DE LA API

// 1. Registro de nuevo usuario (empresa)
app.post('/api/registro', (req, res) => {
    const { email, password, empresa } = req.body;
    
    // En producción, aquí deberías encriptar la contraseña
    db.run(
        'INSERT INTO usuarios (email, password, empresa) VALUES (?, ?, ?)',
        [email, password, empresa],
        function(err) {
            if (err) {
                res.status(400).json({ error: err.message });
                return;
            }
            res.json({
                id: this.lastID,
                email: email,
                empresa: empresa
            });
        }
    );
});

// 2. Login
app.post('/api/login', (req, res) => {
    const { email, password } = req.body;
    
    db.get(
        'SELECT * FROM usuarios WHERE email = ? AND password = ?',
        [email, password],
        (err, row) => {
            if (err || !row) {
                res.status(401).json({ error: 'Credenciales incorrectas' });
                return;
            }
            res.json({
                id: row.id,
                email: row.email,
                empresa: row.empresa,
                plan: row.plan
            });
        }
    );
});

// 3. Agregar cliente
app.post('/api/clientes', (req, res) => {
    const { usuario_id, nombre, email, telefono, direccion, notas, categoria } = req.body;
    
    db.run(
        `INSERT INTO clientes (usuario_id, nombre, email, telefono, direccion, notas, categoria) 
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [usuario_id, nombre, email, telefono, direccion, notas, categoria],
        function(err) {
            if (err) {
                res.status(400).json({ error: err.message });
                return;
            }
            res.json({
                id: this.lastID,
                mensaje: 'Cliente agregado correctamente'
            });
        }
    );
});

// 4. Obtener clientes de un usuario
app.get('/api/clientes/:usuario_id', (req, res) => {
    const usuario_id = req.params.usuario_id;
    
    db.all(
        'SELECT * FROM clientes WHERE usuario_id = ? ORDER BY created_at DESC',
        [usuario_id],
        (err, rows) => {
            if (err) {
                res.status(400).json({ error: err.message });
                return;
            }
            res.json(rows);
        }
    );
});

// 5. Estadísticas
app.get('/api/estadisticas/:usuario_id', (req, res) => {
    const usuario_id = req.params.usuario_id;
    
    db.get(
        `SELECT 
            COUNT(*) as total_clientes,
            SUM(CASE WHEN categoria = 'activo' THEN 1 ELSE 0 END) as clientes_activos,
            SUM(CASE WHEN categoria = 'lead' THEN 1 ELSE 0 END) as leads
         FROM clientes WHERE usuario_id = ?`,
        [usuario_id],
        (err, row) => {
            if (err) {
                res.status(400).json({ error: err.message });
                return;
            }
            res.json(row);
        }
    );
});
// ============================================
// RUTAS PARA PAYPAL
// ============================================

// Ruta para crear pago con PayPal
app.post('/api/paypal/crear-pago', async (req, res) => {
    try {
        const { plan, precio, usuario_id } = req.body;
        
        // Convertir ARS a USD (aproximado - ajusta este valor)
        // 1 USD = 1000 ARS (ajusta según cambio real)
        const precioUSD = (parseFloat(precio) / 1000).toFixed(2);
        
        const request = new paypal.orders.OrdersCreateRequest();
        request.prefer("return=representation");
        
        request.requestBody({
            intent: 'CAPTURE',
            purchase_units: [{
                amount: {
                    currency_code: 'USD',
                    value: precioUSD
                },
                description: `Suscripción CRM Pymes - Plan ${plan}`
            }],
            application_context: {
                brand_name: 'CRM Pymes',
                landing_page: 'BILLING',
                user_action: 'PAY_NOW',
                return_url: 'http://localhost:3000/paypal-exitoso',
                cancel_url: 'http://localhost:3000/paypal-cancelado'
            }
        });
        
        const response = await paypalClient.execute(request);
        
        // Buscar el enlace de aprobación
        const approveLink = response.result.links.find(link => link.rel === 'approve');
        
        res.json({
            id: response.result.id,
            status: response.result.status,
            approve_url: approveLink ? approveLink.href : null
        });
        
    } catch (error) {
        console.error('Error PayPal:', error);
        res.status(500).json({ error: error.message });
    }
});

// Ruta para capturar pago
app.post('/api/paypal/capturar-pago/:orderId', async (req, res) => {
    try {
        const { orderId } = req.params;
        const { usuario_id, plan } = req.body;
        
        const request = new paypal.orders.OrdersCaptureRequest(orderId);
        request.requestBody({});
        
        const response = await paypalClient.execute(request);
        
        if (response.result.status === 'COMPLETED') {
            // Actualizar plan del usuario
            db.run('UPDATE usuarios SET plan = ? WHERE id = ?', [plan, usuario_id], (err) => {
                if (err) {
                    console.error('Error actualizando plan:', err);
                }
            });
            
            res.json({
                success: true,
                orderId: response.result.id,
                status: response.result.status,
                payerEmail: response.result.payer.email_address
            });
        } else {
            res.status(400).json({ error: 'Pago no completado' });
        }
        
    } catch (error) {
        console.error('Error capturando pago:', error);
        res.status(500).json({ error: error.message });
    }
});

// Ruta para verificar pago (simplificada para testing)
app.get('/api/paypal/verificar-pago/:orderId', async (req, res) => {
    try {
        const { orderId } = req.params;
        
        const request = new paypal.orders.OrdersGetRequest(orderId);
        const response = await paypalClient.execute(request);
        
        res.json({
            id: response.result.id,
            status: response.result.status,
            create_time: response.result.create_time,
            amount: response.result.purchase_units[0].amount
        });
        
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});
// RUTAS PARA PÁGINAS PAYPAL
app.get('/paypal-exitoso', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'paypal-exitoso.html'));
});

app.get('/paypal-cancelado', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'paypal-cancelado.html'));
});

// Servir archivos estáticos
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Iniciar servidor
app.listen(PORT, () => {
    console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
    console.log(`📊 Base de datos inicializada`);
});