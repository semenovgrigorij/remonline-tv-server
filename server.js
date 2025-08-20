const express = require("express");
const path = require("path");
const fs = require("fs");
const cors = require("cors");
const fetch = require("node-fetch");
const winston = require("winston");
const os = require("os");

const app = express();
const PORT = 3000;

// Настройка логирования
const logger = winston.createLogger({
  level: "info",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.simple()
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: "app.log" }),
  ],
});

// Middleware
app.use(
  cors({
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Cookie"],
  })
);
app.use(express.json());
app.use(express.static("public"));

// Конфигурация
let config = {
  remonlineUrl: "",
  workshopName: "Наша мастерская",
  refreshInterval: 300000, // 5 минут
  timezone: "Europe/Kiev",
};

// Загрузка конфигурации
const configFile = "./config.json";
if (fs.existsSync(configFile)) {
  try {
    const savedConfig = JSON.parse(fs.readFileSync(configFile, "utf8"));
    config = { ...config, ...savedConfig };
    logger.info("Конфигурация загружена");
  } catch (error) {
    logger.error("Ошибка загрузки конфигурации:", error.message);
  }
}

// API endpoints
app.get("/api/config", (req, res) => {
  res.json(config);
});

app.post("/api/config", (req, res) => {
  config = { ...config, ...req.body };
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  logger.info("Конфигурация сохранена");
  res.json({ success: true });
});

// Проверка доступности Remonline
app.get("/api/health", async (req, res) => {
  try {
    if (!config.remonlineUrl) {
      return res.json({
        status: "error",
        message: "URL не настроен",
      });
    }

    const response = await fetch(config.remonlineUrl, {
      timeout: 10000,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
    });

    res.json({
      status: "ok",
      remonline: response.ok ? "online" : "offline",
      responseTime: response.ok ? "good" : "slow",
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Health check failed:", error.message);
    res.json({
      status: "error",
      message: error.message,
      uptime: Math.round(process.uptime()),
    });
  }
});

// Принудительное обновление
app.post("/api/refresh", (req, res) => {
  logger.info("Принудительное обновление календаря");
  res.json({
    success: true,
    message: "Команда на обновление отправлена",
    timestamp: new Date().toISOString(),
  });
});

// Proxy для обхода CORS и iframe ограничений (ИСПРАВЛЕННАЯ ВЕРСИЯ)
app.get("/api/calendar-proxy", async (req, res) => {
  try {
    let targetUrl = req.query.url;
    if (!targetUrl) {
      return res.status(400).send("URL не указан");
    }

    logger.info(`Proxy request to: ${targetUrl}`);

    // Передаем все cookies от клиента
    const cookieHeader = req.headers.cookie;
    let currentUrl = targetUrl;
    let redirectCount = 0;
    const maxRedirects = 5;

    // Ручная обработка редиректов с сохранением cookies
    while (redirectCount < maxRedirects) {
      const fetchOptions = {
        method: "GET",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8",
          "Accept-Language": "uk-UA,uk;q=0.9,en-US;q=0.8,en;q=0.7,ru;q=0.6",
          "Accept-Encoding": "gzip, deflate, br",
          DNT: "1",
          Connection: "keep-alive",
          "Upgrade-Insecure-Requests": "1",
          "Sec-Fetch-Dest": "document",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Site": "none",
        },
        redirect: "manual", // Обрабатываем редиректы вручную
        timeout: 30000,
      };

      // Добавляем cookies
      if (cookieHeader) {
        fetchOptions.headers["Cookie"] = cookieHeader;
      }

      const response = await fetch(currentUrl, fetchOptions);

      logger.info(`Response: ${response.status} for ${currentUrl}`);

      // Если это редирект
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location) {
          // Конвертируем относительный URL в абсолютный
          if (location.startsWith("/")) {
            const urlObj = new URL(currentUrl);
            currentUrl = `${urlObj.protocol}//${urlObj.host}${location}`;
          } else if (location.startsWith("http")) {
            currentUrl = location;
          } else {
            const urlObj = new URL(currentUrl);
            currentUrl = `${urlObj.protocol}//${urlObj.host}/${location}`;
          }

          logger.info(`Following redirect to: ${currentUrl}`);
          redirectCount++;
          continue;
        }
      }

      // Если получили финальный ответ
      if (response.status === 200) {
        const html = await response.text();

        // Проверяем, не является ли это страницей логина
        if (
          html.includes("login") ||
          html.includes("auth") ||
          html.includes("sign-in") ||
          currentUrl.includes("login") ||
          currentUrl.includes("auth")
        ) {
          logger.warn("Detected login page - user not authenticated");
          return res.status(401).send(`
                        <html><body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial;background:#fff3cd;">
                            <div style="text-align:center;padding:40px;background:white;border-radius:10px;box-shadow:0 4px 6px rgba(0,0,0,0.1);">
                                <h2>🔐 Необхідна авторизація</h2>
                                <p>Для перегляду календаря потрібно авторизуватися в Remonline</p>
                                <p style="color:#666;font-size:14px;">Поточний URL: ${currentUrl}</p>
                                <a href="/auth" style="display:inline-block;margin-top:20px;padding:15px 30px;background:#007bff;color:white;text-decoration:none;border-radius:5px;">Авторизуватися</a>
                            </div>
                        </body></html>
                    `);
        }

        // Модифицируем HTML для работы в iframe
        const modifiedHtml = html
          .replace(
            /<meta[^>]*http-equiv\s*=\s*["']X-Frame-Options["'][^>]*>/gi,
            ""
          )
          .replace(/X-Frame-Options[^;]*;?/gi, "")
          .replace(/frame-ancestors[^;]*;?/gi, "")
          .replace(
            /Content-Security-Policy/gi,
            "X-Content-Security-Policy-Disabled"
          )
          .replace(
            /<script[^>]*>[^<]*if\s*\(\s*self\s*[!=]==?\s*top\s*\)[^<]*<\/script>/gi,
            ""
          )
          // Фиксим относительные ссылки для нового домена
          .replace(/src="\//g, `src="${new URL(currentUrl).origin}/`)
          .replace(/href="\//g, `href="${new URL(currentUrl).origin}/`)
          .replace(/url\(\//g, `url(${new URL(currentUrl).origin}/`);

        // Устанавливаем правильные заголовки
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
        res.setHeader("Content-Security-Policy", "frame-ancestors *");

        // Передаем cookies обратно клиенту
        const setCookieHeader = response.headers.get("set-cookie");
        if (setCookieHeader) {
          res.setHeader("Set-Cookie", setCookieHeader);
        }

        logger.info(`Successfully loaded content from: ${currentUrl}`);
        return res.send(modifiedHtml);
      } else {
        // Если не 200 и не редирект - ошибка
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
    }

    throw new Error("Too many redirects");
  } catch (error) {
    logger.error("Proxy error:", error.message);
    res.status(500).send(`
            <html><body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial;background:#f8d7da;">
                <div style="text-align:center;padding:40px;background:white;border-radius:10px;">
                    <h2>⚠️ Помилка завантаження</h2>
                    <p>Не вдалося завантажити календар Remonline</p>
                    <p style="color:#666;font-size:14px;">${error.message}</p>
                    <button onclick="window.location.reload()" style="margin-top:20px;padding:10px 20px;background:#dc3545;color:white;border:none;border-radius:5px;cursor:pointer;">Спробувати знову</button>
                </div>
            </body></html>
        `);
  }
});

// Проверка авторизации (ИСПРАВЛЕННАЯ ВЕРСИЯ)
app.post("/api/check-auth", async (req, res) => {
  try {
    let { url } = req.body;

    if (!url) {
      return res.json({ authenticated: false, error: "URL не указан" });
    }

    logger.info(`Auth check for: ${url}`);

    let currentUrl = url;
    let redirectCount = 0;
    const maxRedirects = 5;

    // Следуем по редиректам
    while (redirectCount < maxRedirects) {
      const fetchOptions = {
        method: "HEAD",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        },
        redirect: "manual",
        timeout: 15000,
      };

      // Передаем cookies от клиента
      if (req.headers.cookie) {
        fetchOptions.headers["Cookie"] = req.headers.cookie;
      }

      const response = await fetch(currentUrl, fetchOptions);

      logger.info(`Auth check: ${response.status} for ${currentUrl}`);

      // Если редирект
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location) {
          // Конвертируем относительный URL в абсолютный
          if (location.startsWith("/")) {
            const urlObj = new URL(currentUrl);
            currentUrl = `${urlObj.protocol}//${urlObj.host}${location}`;
          } else if (location.startsWith("http")) {
            currentUrl = location;
          } else {
            const urlObj = new URL(currentUrl);
            currentUrl = `${urlObj.protocol}//${urlObj.host}/${location}`;
          }

          // Проверяем, не редирект ли это на страницу логина
          if (
            currentUrl.includes("login") ||
            currentUrl.includes("auth") ||
            currentUrl.includes("signin") ||
            currentUrl.includes("sign-in")
          ) {
            logger.info(`Redirected to login page: ${currentUrl}`);
            return res.json({
              authenticated: false,
              status: response.status,
              finalUrl: currentUrl,
              redirectedToLogin: true,
              message: "Redirected to login page",
            });
          }

          redirectCount++;
          continue;
        }
      }

      // Финальный ответ
      const authenticated = response.status === 200;

      return res.json({
        authenticated,
        status: response.status,
        originalUrl: url,
        finalUrl: currentUrl,
        redirectCount,
        timestamp: new Date().toISOString(),
      });
    }

    // Слишком много редиректов
    res.json({
      authenticated: false,
      error: "Too many redirects",
      finalUrl: currentUrl,
      redirectCount,
    });
  } catch (error) {
    logger.error("Auth check error:", error.message);
    res.json({ authenticated: false, error: error.message });
  }
});

// Обновляем конфигурацию для нового домена
app.post("/api/update-domain", async (req, res) => {
  try {
    // Автоматически обновляем домен с .app на .io
    if (config.remonlineUrl && config.remonlineUrl.includes("remonline.app")) {
      const newUrl = config.remonlineUrl.replace("remonline.app", "roapp.io");
      config.remonlineUrl = newUrl;
      fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
      logger.info(`URL автоматически обновлен: ${newUrl}`);

      return res.json({
        success: true,
        oldUrl: req.body.oldUrl,
        newUrl: newUrl,
        message: "URL автоматически обновлен на новый домен",
      });
    }

    res.json({ success: true, message: "URL уже актуальный" });
  } catch (error) {
    res.json({ success: false, error: error.message });
  }
});

// Страница авторизации (УЛУЧШЕННАЯ ВЕРСИЯ)
app.get("/auth", (req, res) => {
  if (!config.remonlineUrl) {
    return res.send(`
            <html><body style="font-family:Arial;padding:40px;text-align:center;">
                <h2>❌ URL не настроен</h2>
                <p>Настройте URL Remonline в <a href="https://web.roapp.io/orders/schedule">админ-панели</a></p>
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
                .button { display: inline-block; background: #007bff; color: white; padding: 15px 30px; text-decoration: none; border-radius: 8px; font-size: 18px; margin: 10px; }
                .success { background: #d4edda; color: #155724; padding: 15px; border-radius: 8px; margin: 20px 0; display: none; }
                .warning { background: #fff3cd; color: #856404; padding: 15px; border-radius: 8px; margin: 20px 0; }
            </style>
        </head>
        <body>
            <div class="container">
                <h1>🔐 Авторизація Remonline</h1>
                
                <div class="warning">
                    <strong>⚠️ Важливо:</strong> Авторизуйтесь в тому ж браузері, з якого відкриваєте календар на телевізорі!
                </div>
                
                <div class="instructions">
                    <h3>📋 Інструкція:</h3>
                    <ol>
                        <li>Натисніть кнопку "Відкрити Remonline" нижче</li>
                        <li>Авторизуйтесь своїм логіном і паролем</li>
                        <li><strong>НЕ ЗАКРИВАЙТЕ</strong> вкладку з Remonline</li>
                        <li>Поверніться до календаря - він повинен з'явитися</li>
                    </ol>
                </div>
                
                <div style="text-align: center;">
                    <a href="${
                      config.remonlineUrl
                    }" target="_blank" class="button" onclick="showSuccess()">
                        🚀 Відкрити Remonline
                    </a>
                    <br>
                    <button onclick="checkAuth()" style="margin-top:15px;padding:10px 20px;background:#28a745;color:white;border:none;border-radius:5px;cursor:pointer;">
                        ✅ Перевірити авторизацію
                    </button>
                </div>
                
                <div class="success" id="success">
                    ✅ Відмінно! Календар повинен з'явитися на телевізорах.
                </div>
                
                <div style="text-align: center; margin-top: 30px; color: #666;">
                    <p>📱 Управління: <a href="/mobile">${req.get(
                      "host"
                    )}/mobile</a></p>
                    <p>⚙️ Налаштування: <a href="https://web.roapp.io/orders/schedule">${req.get(
                      "host"
                    )}https://web.roapp.io/orders/schedule</a></p>
                </div>
            </div>
            
            <script>
                function showSuccess() {
                    setTimeout(() => {
                        document.getElementById('success').style.display = 'block';
                    }, 3000);
                }
                
                async function checkAuth() {
                    try {
                        const response = await fetch('/api/check-auth', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ url: '${
                              config.remonlineUrl
                            }' })
                        });
                        const result = await response.json();
                        
                        if (result.authenticated) {
                            alert('✅ Авторизація успішна! Календар має працювати.');
                            document.getElementById('success').style.display = 'block';
                        } else {
                            alert('❌ Авторизація не пройшла. Спробуйте ще раз.');
                        }
                    } catch (error) {
                        alert('❌ Помилка перевірки: ' + error.message);
                    }
                }
            </script>
        </body>
        </html>
    `);
});

// Главная страница календаря
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Админ панель
app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "admin.html"));
});

// Статус для мобильных устройств
app.get("/mobile", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "mobile.html"));
});

// TV Client страница
app.get("/tv", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "tv.html"));
});

// Диагностическая страница
app.get("/debug", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "debug.html"));
});

/*--------------------------------*/
// Добавьте эти endpoints в ваш server.js для диагностики

// Детальная диагностика авторизации
app.post("/api/debug-auth", async (req, res) => {
  try {
    const { url } = req.body;

    logger.info("=== DEBUG AUTH START ===");
    logger.info(`Target URL: ${url}`);
    logger.info(`Client cookies: ${req.headers.cookie || "none"}`);
    logger.info(`Client IP: ${req.ip}`);
    logger.info(`User Agent: ${req.headers["user-agent"]}`);

    const fetchOptions = {
      method: "GET", // Изменил на GET для полной проверки
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "uk-UA,uk;q=0.9,en;q=0.8",
      },
      redirect: "manual",
      timeout: 15000,
    };

    if (req.headers.cookie) {
      fetchOptions.headers["Cookie"] = req.headers.cookie;
    }

    const response = await fetch(url, fetchOptions);

    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    const locationHeader = response.headers.get("location");
    const setCookieHeaders = response.headers.get("set-cookie");

    logger.info(`Response status: ${response.status}`);
    logger.info(`Response location: ${locationHeader || "none"}`);
    logger.info(`Response cookies: ${setCookieHeaders || "none"}`);
    logger.info(`Final URL: ${response.url}`);

    // Попробуем получить частичный контент для анализа
    let bodyPreview = "";
    try {
      const body = await response.text();
      bodyPreview = body.substring(0, 500);
      logger.info(`Body preview (first 500 chars): ${bodyPreview}`);
    } catch (e) {
      logger.info("Could not read response body");
    }

    const debugInfo = {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
      location: locationHeader,
      setCookie: setCookieHeaders,
      finalUrl: response.url,
      bodyPreview,
      requestHeaders: fetchOptions.headers,
      clientCookies: req.headers.cookie,
      isRedirectToLogin:
        locationHeader &&
        (locationHeader.includes("login") || locationHeader.includes("auth")),
      authenticated:
        response.status === 200 &&
        !(
          locationHeader &&
          (locationHeader.includes("login") || locationHeader.includes("auth"))
        ),
      timestamp: new Date().toISOString(),
    };

    logger.info("=== DEBUG AUTH END ===");

    res.json(debugInfo);
  } catch (error) {
    logger.error("Debug auth error:", error);
    res.json({
      error: error.message,
      stack: error.stack,
      authenticated: false,
    });
  }
});

// Тест прямого подключения к Remonline
app.get("/api/test-direct/:domain", async (req, res) => {
  try {
    const domain = req.params.domain;
    const testUrls = [
      `https://${domain}.remonline.ru`,
      `https://${domain}.remonline.ua`,
      `https://${domain}.remonline.com`,
      `http://${domain}.remonline.ru`,
      `http://${domain}.remonline.ua`,
    ];

    const results = [];

    for (const testUrl of testUrls) {
      try {
        logger.info(`Testing: ${testUrl}`);

        const response = await fetch(testUrl, {
          method: "HEAD",
          timeout: 10000,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          },
        });

        results.push({
          url: testUrl,
          status: response.status,
          statusText: response.statusText,
          accessible: response.status < 400,
          headers: Object.fromEntries(response.headers.entries()),
        });
      } catch (error) {
        results.push({
          url: testUrl,
          error: error.message,
          accessible: false,
        });
      }
    }

    res.json({
      domain,
      results,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.json({ error: error.message });
  }
});

// Показать все заголовки запроса от клиента
app.get("/api/debug-headers", (req, res) => {
  res.json({
    headers: req.headers,
    ip: req.ip,
    ips: req.ips,
    method: req.method,
    url: req.url,
    cookies: req.headers.cookie,
    timestamp: new Date().toISOString(),
  });
});

// Тест сохранения cookies
app.post("/api/test-cookies", (req, res) => {
  // Устанавливаем тестовые cookies
  res.cookie("test-cookie", "test-value", {
    maxAge: 900000,
    httpOnly: false,
    domain: req.hostname,
  });

  res.json({
    message: "Test cookies set",
    receivedCookies: req.headers.cookie,
    hostname: req.hostname,
    timestamp: new Date().toISOString(),
  });
});

// Проверка работы с конкретным URL
app.post("/api/debug-url", async (req, res) => {
  try {
    const { url } = req.body;

    // Массив разных методов проверки
    const tests = [
      { name: "HEAD request", method: "HEAD" },
      { name: "GET request", method: "GET" },
      { name: "GET with redirect follow", method: "GET", redirect: "follow" },
    ];

    const results = [];

    for (const test of tests) {
      try {
        const options = {
          method: test.method,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
          redirect: test.redirect || "manual",
          timeout: 15000,
        };

        if (req.headers.cookie) {
          options.headers["Cookie"] = req.headers.cookie;
        }

        const response = await fetch(url, options);

        results.push({
          test: test.name,
          status: response.status,
          statusText: response.statusText,
          finalUrl: response.url,
          location: response.headers.get("location"),
          setCookie: response.headers.get("set-cookie"),
          success: true,
        });
      } catch (error) {
        results.push({
          test: test.name,
          error: error.message,
          success: false,
        });
      }
    }

    res.json({
      url,
      tests: results,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.json({ error: error.message });
  }
});

/*--------------------------------*/
// Запуск сервера
app.listen(PORT, "0.0.0.0", () => {
  const getLocalIP = () => {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === "IPv4" && !iface.internal) {
          return iface.address;
        }
      }
    }
    return "localhost";
  };

  const localIP = getLocalIP();

  logger.info(`🚀 Remonline TV Server запущен`);

  console.log("=".repeat(60));
  console.log("🎯 СЕРВЕР ГОТОВ К РАБОТЕ!");
  console.log("=".repeat(60));
  console.log(`📺 Локально: http://localhost:${PORT}`);
  console.log(`📱 С других устройств: http://${localIP}:${PORT}`);
  console.log(`⚙️  Настройки: http://${localIP}:${PORT}/admin`);
  console.log(`📱 Мобильное управление: http://${localIP}:${PORT}/mobile`);
  console.log(`🔐 Авторизация: http://${localIP}:${PORT}/auth`);
  console.log(`🌐 IP адрес этого компьютера: ${localIP}`);
  console.log("=".repeat(60));
  console.log(`💡 Нажмите Ctrl+C для остановки`);
  console.log("=".repeat(60));
});

// Graceful shutdown
process.on("SIGINT", () => {
  logger.info("Сервер останавливается...");
  process.exit(0);
});
