import express from 'express';
import cors from 'cors';
import os from 'os';
import fs from 'fs';
import { OpenRouterClient } from './clients/openrouter.js';
import { VertexClient } from './clients/vertex.js';
import { UnifiedChatRequest, VertexCredentials } from './types.js';
import { configManager } from './config.js';
import { getMessages } from './i18n.js';
import apiRouter from './routes.js';

const appConfig = configManager.getConfig();
const serverConfig = appConfig.server;
const vertexConfig = appConfig.vertex;
const openRouterConfig = appConfig.openRouter;

// Validate configuration on startup
const validation = await configManager.validate();
if (!validation.valid) {
  const { getMessages } = await import('./i18n.js');
  const i18n = getMessages();
  console.error(i18n.configValidationFailed);
  validation.errors.forEach(error => {
    console.error(`  • ${error}`);
  });
  console.error('');
  process.exit(1);
}

const app = express();

app.use(cors({ origin: serverConfig.corsOrigin }));
app.use(express.json({ limit: serverConfig.maxRequestSize }));

// 注册 API 路由
app.use(apiRouter);

const openRouterClient = new OpenRouterClient(openRouterConfig.baseUrl);
const vertexClient = new VertexClient();

// Helper to handle streaming response
const handleStream = async (res: express.Response, upstreamResponse: Response, provider: 'vertex' | 'openrouter') => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  if (!upstreamResponse.body) {
    res.end();
    return;
  }

  const reader = upstreamResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });

      if (provider === 'vertex') {
        // Vertex stream is already in Google format (array of JSON objects)
        // But it might be raw JSON array elements, not SSE.
        // Vertex REST API returns a JSON array stream: [ {...}, {...} ]
        // We need to parse this and convert to SSE "data: {...}"

        buffer += chunk;

        if (buffer.trim().startsWith('[')) {
           buffer = buffer.trim().substring(1);
        }

        let braceCount = 0;
        let startIndex = 0;
        let inString = false;
        let escape = false;

        for (let i = 0; i < buffer.length; i++) {
          const char = buffer[i];
          if (escape) { escape = false; continue; }
          if (char === '\\') { escape = true; continue; }
          if (char === '"') { inString = !inString; continue; }

          if (!inString) {
            if (char === '{') {
              if (braceCount === 0) startIndex = i;
              braceCount++;
            } else if (char === '}') {
              braceCount--;
              if (braceCount === 0) {
                const jsonStr = buffer.substring(startIndex, i + 1);
                try {
                  // Verify it's valid JSON
                  JSON.parse(jsonStr);
                  // Send as SSE
                  res.write(`data: ${jsonStr}\n\n`);
                } catch (e) {
                  // Ignore parsing errors
                }
                buffer = buffer.substring(i + 1);
                i = -1;
                if (buffer.trim().startsWith(',')) {
                   buffer = buffer.trim().substring(1);
                }
              }
            }
          }
        }
      } else {
        // OpenRouter (OpenAI format) -> Google Format SSE
        // OpenRouter sends SSE: data: {...}
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // Keep incomplete line

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const dataStr = line.substring(6).trim();
            if (dataStr === '[DONE]') {
              res.write('data: [DONE]\n\n');
              continue;
            }

            // Extract finish_reason from chunk to pass to transformStreamChunk
            let finishReason: string | undefined;
            try {
              const chunkObj = JSON.parse(dataStr);
              finishReason = chunkObj.choices?.[0]?.finish_reason;
            } catch (e) {
              // Parse error, continue without finish_reason
            }

            const googleChunk = openRouterClient.transformStreamChunk(dataStr, finishReason);
            if (googleChunk) {
              res.write(`data: ${googleChunk}\n\n`);
            }
          } else if (line.trim() !== '') {
             // Keep alive or other events, ignore or pass
          }
        }
      }
    }

    if (provider === 'vertex') {
        // Vertex doesn't send [DONE] explicitly in JSON stream, so we append it
        // But only if we haven't already (logic above handles stream end)
    }
    // Always end with [DONE] for SSE clients if not sent
    // res.write('data: [DONE]\n\n'); // Optional, depending on client strictness

  } catch (error) {
    res.write(`data: {"error": "${String(error)}"}\n\n`);
  } finally {
    res.end();
  }
};

const handleChat = async (req: express.Request, res: express.Response) => {
  try {
    const provider = req.headers['x-provider'] as string;
    const body = req.body as UnifiedChatRequest;
    const isStream = body.stream || req.path.includes('/stream');

    let response: Response;

    if (provider === 'openrouter') {
      if (!openRouterConfig.enabled) {
        return res.status(503).json({ error: 'OpenRouter provider is disabled' });
      }

      const apiKey = req.headers['authorization'] || req.headers['x-api-key'] || openRouterConfig.apiKey;
      if (!apiKey) {
        return res.status(401).json({ error: 'Missing Authorization, x-api-key header, or OPENROUTER_API_KEY environment variable' });
      }

      response = await openRouterClient.chat(body, apiKey as string);
    } else if (provider === 'vertex') {
      if (!vertexConfig.enabled) {
        return res.status(503).json({ error: 'Vertex AI provider is disabled' });
      }

      // Priority: request header > environment-configured credentials
      const credentialsStr = req.headers['x-vertex-credentials'] as string;
      const location = (req.headers['x-vertex-location'] as string) || vertexConfig.defaultLocation;

      let credentials: VertexCredentials;

      if (credentialsStr) {
        // Use credentials from header
        try {
          credentials = JSON.parse(credentialsStr);
        } catch (e) {
          return res.status(400).json({ error: 'Invalid x-vertex-credentials JSON' });
        }
      } else {
        // Use first configured credential from config
        if (vertexConfig.credentials.length === 0) {
          return res.status(401).json({ error: 'No Vertex credentials available. Provide x-vertex-credentials header or configure VERTEX_CREDENTIALS_PATHS' });
        }

        const configuredCred = vertexConfig.credentials[0];
        credentials = configuredCred.credentialsData || JSON.parse(
          fs.readFileSync(configuredCred.credentialsPath, 'utf-8')
        );
      }

      response = await vertexClient.chat(body, credentials, location);
    } else {
      return res.status(400).json({
        error: 'Invalid or missing x-provider header',
        supported: ['vertex', 'openrouter'],
        enabled: {
          vertex: vertexConfig.enabled,
          openrouter: openRouterConfig.enabled
        }
      });
    }

    if (isStream) {
      await handleStream(res, response, provider as 'vertex' | 'openrouter');
    } else {
      if (provider === 'vertex') {
        // Vertex returns Google format directly
        const data = await response.json();
        res.json(data);
      } else {
        // OpenRouter returns OpenAI format, convert to Google format
        const data = await openRouterClient.transformResponse(response);
        res.json(data);
      }
    }

  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Internal Server Error' });
  }
};

app.post('/v1/chat/messages', handleChat);
app.post('/v1/chat/stream', handleChat);

app.get('/', (req, res) => {
  res.json({ message: 'Mini server for DeepV Code服务器运行中' });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'dvcode-prox' });
});

app.listen(serverConfig.port, serverConfig.host, () => {
  const i18n = getMessages();
  const protocol = serverConfig.env === 'production' ? 'https' : 'http';
  const displayHost = serverConfig.host === '0.0.0.0' ? 'localhost' : serverConfig.host;
  const serverUrl = `${protocol}://${displayHost}:${serverConfig.port}`;

  // Get local IP address for LAN access
  // Prioritize real network interfaces: Ethernet (eth/en) > WiFi (wlan) > others
  const interfaces = os.networkInterfaces();
  let lanIp = '';
  const realIfacePatterns = /^(eth|en|wlan|eno|ens|enp|wlp)/i;

  // First pass: look for real network interfaces
  for (const name of Object.keys(interfaces)) {
    if (!realIfacePatterns.test(name)) continue;
    const addrs = interfaces[name];
    if (!addrs) continue;
    for (const iface of addrs) {
      if (iface.family === 'IPv4' && !iface.internal) {
        lanIp = iface.address;
        break;
      }
    }
    if (lanIp) break;
  }

  // Second pass: fallback to any non-loopback IPv4 if no real interface found
  if (!lanIp) {
    for (const name of Object.keys(interfaces)) {
      const addrs = interfaces[name];
      if (!addrs) continue;
      for (const iface of addrs) {
        if (iface.family === 'IPv4' && !iface.internal) {
          lanIp = iface.address;
          break;
        }
      }
      if (lanIp) break;
    }
  }

  const lanUrl = lanIp ? `${protocol}://${lanIp}:${serverConfig.port}` : '';

  console.log('\n' + i18n.separator);
  console.log(i18n.success);
  console.log(i18n.separator);
  console.log(`${i18n.localAccess}${serverUrl}`);
  if (lanUrl) {
    console.log(`${i18n.lanAccess}${lanUrl}`);
  }
  console.log(`${i18n.environment}${serverConfig.env}`);
  console.log(`${i18n.bindAddress}${serverConfig.host}:${serverConfig.port}`);
  console.log('');
  console.log(i18n.clientGuide);
  console.log(i18n.readmeSection);
  console.log(i18n.cliConfig);
  console.log(i18n.vscodeConfig);
  console.log(`${i18n.serverUrl}${serverUrl}`);
  if (lanUrl) {
    console.log(`${i18n.lanAddress}${lanUrl}`);
  }
  console.log('');
  console.log('⭐ ' + i18n.starSupport);
  console.log('🍴 ' + i18n.forkContribute);
  console.log(i18n.separator + '\n');

  // Notify PM2 that the app is ready
  if (process.send) {
    process.send('ready');
  }
});