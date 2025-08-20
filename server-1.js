const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const fetch = require('node-fetch');
const winston = require('winston');
const os = require('os');

const app = express();
const PORT = 3000;

// Настройка логирования
const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.simple()
    ),
    transports: [
        new winston.transports.Console(),
        new winston.transports.File({ filename: 'app.log' })
    ]
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Конфигурация
let config = {
    remonlineUrl: '',
    workshopName: 'Наша мастерская',
    refreshInterval: 300000, // 5 минут
    timezone: 'Europe/Kiev'
};

// Загрузка конфигурации
const configFile = './config.json';
if (fs.existsSync(configFile)) {
    try {
        const savedConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        config = { ...config, ...savedConfig };
        logger.info('Конфигурация загружена');
    } catch (error) {
        logger.error('Ошибка загрузки конфигурации:', error.message);
    }
}

// API endpoints
app.get('/api/config', (req, res) => {
    res.json(config);
});

app.post('/api/config', (req, res) => {
    config = { ...config, ...req.body };
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
    logger.info('Конфигурация сохранена');
    res.json({ success: true });
});

// Проверка доступности Remonline
app.get('/api/health', async (req, res) => {
    try {
        if (!config.remonlineUrl) {
            return res.json({ 
                status: 'error', 
                message: 'URL не настроен' 
            });
        }

        const response = await fetch(config.remonlineUrl, { 
            timeout: 10000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
        });
        
        res.json({
            status: 'ok',
            remonline: response.ok ? 'online' : 'offline',
            responseTime: response.ok ? 'good' : 'slow',
            uptime: Math.round(process.uptime()),
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        logger.error('Health check failed:', error.message);
        res.json({
            status: 'error',
            message: error.message,
            uptime: Math.round(process.uptime())
        });
    }
});

// Принудительное обновление
app.post('/api/refresh', (req, res) => {
    logger.info('Принудительное обновление календаря');
    res.json({ 
        success: true, 
        message: 'Команда на обновление отправлена',
        timestamp: new Date().toISOString()
    });
});

// Главная страница календаря
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Админ панель
app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// Статус для мобильных устройств
app.get('/mobile', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'mobile.html'));
});

// Запуск сервера
app.listen(PORT, '0.0.0.0', () => {
    const getLocalIP = () => {
        const interfaces = os.networkInterfaces();
        for (const name of Object.keys(interfaces)) {
            for (const iface of interfaces[name]) {
                if (iface.family === 'IPv4' && !iface.internal) {
                    return iface.address;
                }
            }
        }
        return 'localhost';
    };
    
    const localIP = getLocalIP();
    
    logger.info(`🚀 Remonline TV Server запущен`);
    
    console.log('='.repeat(60));
    console.log('🎯 СЕРВЕР ГОТОВ К РАБОТЕ!');
    console.log('='.repeat(60));
    console.log(`📺 Локально: http://localhost:${PORT}`);
    console.log(`📱 С других устройств: http://${localIP}:${PORT}`);
    console.log(`⚙️  Настройки: http://${localIP}:${PORT}/admin`);
    console.log(`📱 Мобильное управление: http://${localIP}:${PORT}/mobile`);
    console.log(`🌐 IP адрес этого компьютера: ${localIP}`);
    console.log('='.repeat(60));
    console.log(`💡 Нажмите Ctrl+C для остановки`);
    console.log('='.repeat(60));
});
// Proxy для обхода CORS и iframe ограничений
app.get('/api/calendar-proxy', async (req, res) => {
    try {
        const targetUrl = req.query.url;
        if (!targetUrl) {
            return res.status(400).send('URL не указан');
        }

        const response = await fetch(targetUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; RemonlineTV/1.0)',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'uk-UA,uk;q=0.8,en-US;q=0.5,en;q=0.3',
                'Cookie': req.headers.cookie || ''
            }
        });

        const html = await response.text();
        
        // Модифицируем HTML для работы в iframe
        const modifiedHtml = html
            .replace(/X-Frame-Options/gi, '')
            .replace(/frame-ancestors/gi, '')
            .replace(/Content-Security-Policy/gi, 'X-Content-Security-Policy-Disabled');

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Frame-Options', 'ALLOWALL');
        res.send(modifiedHtml);
        
    } catch (error) {
        logger.error('Proxy error:', error.message);
        res.status(500).send(`
            <html><body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial;background:#f0f0f0;">
                <div style="text-align:center;padding:40px;">
                    <h2>⚠️ Помилка завантаження</h2>
                    <p>Не вдалося завантажити календар Remonline</p>
                    <p style="color:#666;font-size:14px;">${error.message}</p>
                    <button onclick="window.location.reload()" style="margin-top:20px;padding:10px 20px;background:#3498db;color:white;border:none;border-radius:5px;">Спробувати знову</button>
                </div>
            </body></html>
        `);
    }
});

// Проверка авторизации
app.post('/api/check-auth', async (req, res) => {
    try {
        const { url } = req.body;
        
        const response = await fetch(url, {
            method: 'HEAD',
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; RemonlineTV/1.0)',
                'Cookie': req.headers.cookie || ''
            }
        });
        
        // Если получили редирект на страницу авторизации, значит не авторизованы
        const authenticated = response.status === 200 && !response.url.includes('login');
        
        res.json({ authenticated, status: response.status });
        
    } catch (error) {
        res.json({ authenticated: false, error: error.message });
    }
});

// Страница авторизации
app.get('/auth', (req, res) => {
    if (!config.remonlineUrl) {
        return res.send(`
            <html><body style="font-family:Arial;padding:40px;text-align:center;">
                <h2>❌ URL не настроен</h2>
                <p>Настройте URL Remonline в <a href="/admin">админ-панели</a></p>
            </body></html>
        `);
    }
    
    res.send(`
        <html>
        <head>
            <title>Авторизация Remonline</title>
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <style>
                body { font-family: Arial; margin: 0; padding: 20px; background: #f5f5f5; }
                .container { max-width: 600px; margin: 0 auto; background: white; padding: 40px; border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
                h1 { color: #2c3e50; text-align: center; margin-bottom: 30px; }
                .instructions { background: #e3f2fd; padding: 20px; border-radius: 8px; margin: 20px 0; }
                .button { display: inline-block; background: #3498db; color: white; padding: 15px 30px; text-decoration: none; border-radius: 8px; font-size: 18px; margin: 10px; }
                .success { background: #d4edda; color: #155724; padding: 15px; border-radius: 8px; margin: 20px 0; display: none; }
            </style>
        </head>
        <body>
            <div class="container">
                <h1>🔐 Авторизація Remonline</h1>
                
                <div class="instructions">
                    <h3>📋 Інструкція:</h3>
                    <ol>
                        <li>Натисніть кнопку "Відкрити Remonline" нижче</li>
                        <li>Авторизуйтесь своїм логіном і паролем</li>
                        <li>Після успішного входу календар з'явиться на всіх телевізорах</li>
                        <li>Цю сторінку можна закрити</li>
                    </ol>
                </div>
                
                <div style="text-align: center;">
                    <a href="${config.remonlineUrl}" target="_blank" class="button" onclick="showSuccess()">
                        🚀 Відкрити Remonline
                    </a>
                </div>
                
                <div class="success" id="success">
                    ✅ Відмінно! Тепер поверніться до телевізорів - календар повинен з'явитися автоматично.
                </div>
                
                <div style="text-align: center; margin-top: 30px; color: #666;">
                    <p>📱 Управління системою: <a href="/mobile">${req.get('host')}/mobile</a></p>
                    <p>⚙️ Налаштування: <a href="/admin">${req.get('host')}/admin</a></p>
                </div>
            </div>
            
            <script>
                function showSuccess() {
                    setTimeout(() => {
                        document.getElementById('success').style.display = 'block';
                    }, 2000);
                }
            </script>
        </body>
        </html>
    `);
});

// === НОВЫЕ ENDPOINTS ДЛЯ TV ФУНКЦИОНАЛЬНОСТИ ===

// Proxy для обхода CORS и iframe ограничений
app.get('/api/calendar-proxy', async (req, res) => {
    try {
        const targetUrl = req.query.url;
        if (!targetUrl) {
            return res.status(400).send('URL не указан');
        }

        const response = await fetch(targetUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; RemonlineTV/1.0)',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'uk-UA,uk;q=0.8,en-US;q=0.5,en;q=0.3',
                'Cookie': req.headers.cookie || ''
            }
        });

        const html = await response.text();
        
        // Модифицируем HTML для работы в iframe
        const modifiedHtml = html
            .replace(/X-Frame-Options/gi, '')
            .replace(/frame-ancestors/gi, '')
            .replace(/Content-Security-Policy/gi, 'X-Content-Security-Policy-Disabled');

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Frame-Options', 'ALLOWALL');
        res.send(modifiedHtml);
        
    } catch (error) {
        logger.error('Proxy error:', error.message);
        res.status(500).send(`
            <html><body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial;background:#f0f0f0;">
                <div style="text-align:center;padding:40px;">
                    <h2>⚠️ Помилка завантаження</h2>
                    <p>Не вдалося завантажити календар Remonline</p>
                    <p style="color:#666;font-size:14px;">${error.message}</p>
                    <button onclick="window.location.reload()" style="margin-top:20px;padding:10px 20px;background:#3498db;color:white;border:none;border-radius:5px;">Спробувати знову</button>
                </div>
            </body></html>
        `);
    }
});

// Проверка авторизации
app.post('/api/check-auth', async (req, res) => {
    try {
        const { url } = req.body;
        
        const response = await fetch(url, {
            method: 'HEAD',
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; RemonlineTV/1.0)',
                'Cookie': req.headers.cookie || ''
            }
        });
        
        // Если получили редирект на страницу авторизации, значит не авторизованы
        const authenticated = response.status === 200 && !response.url.includes('login');
        
        res.json({ authenticated, status: response.status });
        
    } catch (error) {
        res.json({ authenticated: false, error: error.message });
    }
});

// Страница авторизации
app.get('/auth', (req, res) => {
    if (!config.remonlineUrl) {
        return res.send(`
            <html><body style="font-family:Arial;padding:40px;text-align:center;">
                <h2>❌ URL не настроен</h2>
                <p>Настройте URL Remonline в <a href="/admin">админ-панели</a></p>
            </body></html>
        `);
    }
    
    res.send(`
        <html>
        <head>
            <title>Авторизация Remonline</title>
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <style>
                body { font-family: Arial; margin: 0; padding: 20px; background: #f5f5f5; }
                .container { max-width: 600px; margin: 0 auto; background: white; padding: 40px; border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
                h1 { color: #2c3e50; text-align: center; margin-bottom: 30px; }
                .instructions { background: #e3f2fd; padding: 20px; border-radius: 8px; margin: 20px 0; }
                .button { display: inline-block; background: #3498db; color: white; padding: 15px 30px; text-decoration: none; border-radius: 8px; font-size: 18px; margin: 10px; }
                .success { background: #d4edda; color: #155724; padding: 15px; border-radius: 8px; margin: 20px 0; display: none; }
            </style>
        </head>
        <body>
            <div class="container">
                <h1>🔐 Авторизація Remonline</h1>
                
                <div class="instructions">
                    <h3>📋 Інструкція:</h3>
                    <ol>
                        <li>Натисніть кнопку "Відкрити Remonline" нижче</li>
                        <li>Авторизуйтесь своїм логіном і паролем</li>
                        <li>Після успішного входу календар з'явиться на всіх телевізорах</li>
                        <li>Цю сторінку можна закрити</li>
                    </ol>
                </div>
                
                <div style="text-align: center;">
                    <a href="${config.remonlineUrl}" target="_blank" class="button" onclick="showSuccess()">
                        🚀 Відкрити Remonline
                    </a>
                </div>
                
                <div class="success" id="success">
                    ✅ Відмінно! Тепер поверніться до телевізорів - календар повинен з'явитися автоматично.
                </div>
                
                <div style="text-align: center; margin-top: 30px; color: #666;">
                    <p>📱 Управління системою: <a href="/mobile">${req.get('host')}/mobile</a></p>
                    <p>⚙️ Налаштування: <a href="/admin">${req.get('host')}/admin</a></p>
                </div>
            </div>
            
            <script>
                function showSuccess() {
                    setTimeout(() => {
                        document.getElementById('success').style.display = 'block';
                    }, 2000);
                }
            </script>
        </body>
        </html>
    `);
});

// TV Client страница
app.get('/tv', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'tv.html'));
});
// Graceful shutdown
process.on('SIGINT', () => {
    logger.info('Сервер останавливается...');
    process.exit(0);
});

