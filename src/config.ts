import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Vertex AI Configuration
 */
export interface VertexConfig {
  enabled: boolean;
  defaultLocation: string;
  credentials: {
    projectId: string;
    credentialsPath: string;
    credentialsData?: Record<string, any>;
  }[];
}

/**
 * OpenRouter Configuration
 */
export interface OpenRouterConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
}

/**
 * Server Configuration
 */
export interface ServerConfig {
  port: number;
  host: string;
  env: 'development' | 'production' | 'test';
  corsOrigin: string | string[];
  requestTimeout: number;
  maxRequestSize: string;
}

/**
 * Application Configuration
 */
export interface AppConfig {
  server: ServerConfig;
  vertex: VertexConfig;
  openRouter: OpenRouterConfig;
  debug: boolean;
}

/**
 * Load and validate configuration
 */
class ConfigManager {
  private config: AppConfig;

  constructor() {
    this.config = this.loadConfig();
  }

  private loadConfig(): AppConfig {
    const env = process.env.NODE_ENV || 'development';

    // Load Vertex credentials from file
    const vertexConfig = this.loadVertexConfig();

    // Load OpenRouter config from environment variables
    const openRouterConfig = this.loadOpenRouterConfig();

    // Server configuration
    const serverConfig: ServerConfig = {
      port: parseInt(process.env.PORT || '3001', 10),
      host: process.env.HOST || '0.0.0.0',
      env: (env as 'development' | 'production' | 'test'),
      corsOrigin: this.parseCorsOrigin(process.env.CORS_ORIGIN || '*'),
      requestTimeout: parseInt(process.env.REQUEST_TIMEOUT || '30000', 10),
      maxRequestSize: process.env.MAX_REQUEST_SIZE || '50mb'
    };

    return {
      server: serverConfig,
      vertex: vertexConfig,
      openRouter: openRouterConfig,
      debug: process.env.DEBUG === 'true'
    };
  }

  /**
   * Load Vertex AI configuration from credentials files
   */
  private loadVertexConfig(): VertexConfig {
    const credentials: VertexConfig['credentials'] = [];
    const credentialsPaths = this.parseCredentialsPaths();

    for (const credPath of credentialsPaths) {
      try {
        const absolutePath = this.resolveCredentialsPath(credPath);
        if (fs.existsSync(absolutePath)) {
          const credentialsData = JSON.parse(fs.readFileSync(absolutePath, 'utf-8'));
          const projectId = credentialsData.project_id;

          if (!projectId) {
            console.warn(`[Config] Vertex credentials file ${credPath} missing project_id`);
            continue;
          }

          credentials.push({
            projectId,
            credentialsPath: absolutePath,
            credentialsData
          });

          console.log(`[Config] Loaded Vertex credentials for project: ${projectId}`);
        } else {
          console.warn(`[Config] Vertex credentials file not found: ${credPath}`);
        }
      } catch (error) {
        console.error(`[Config] Failed to load Vertex credentials from ${credPath}:`, error);
      }
    }

    return {
      enabled: credentials.length > 0 && process.env.VERTEX_ENABLED !== 'false',
      defaultLocation: process.env.VERTEX_DEFAULT_LOCATION || 'us-central1',
      credentials
    };
  }

  /**
   * Load OpenRouter configuration from environment variables
   */
  private loadOpenRouterConfig(): OpenRouterConfig {
    const apiKey = process.env.OPENROUTER_API_KEY || '';
    const enabled = apiKey.length > 0 && process.env.OPENROUTER_ENABLED !== 'false';

    if (enabled) {
      console.log('[Config] OpenRouter is enabled');
    } else {
      console.warn('[Config] OpenRouter is disabled - no API key found');
    }

    return {
      enabled,
      apiKey,
      baseUrl: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
      defaultModel: process.env.OPENROUTER_DEFAULT_MODEL || 'openai/gpt-4'
    };
  }

  /**
   * Parse credentials paths from environment variable
   * Format: VERTEX_CREDENTIALS_PATHS="path1,path2,path3"
   */
  private parseCredentialsPaths(): string[] {
    const pathsEnv = process.env.VERTEX_CREDENTIALS_PATHS || '';
    if (!pathsEnv) {
      // Try default locations
      return [
        './key/cd-1.json',
      ];
    }
    return pathsEnv.split(',').map(p => p.trim());
  }

  /**
   * Resolve credentials file path (relative to project root or absolute)
   */
  private resolveCredentialsPath(credPath: string): string {
    if (path.isAbsolute(credPath)) {
      return credPath;
    }
    // Relative to project root (dvcode-prox directory)
    const projectRoot = path.resolve(__dirname, '..');
    return path.join(projectRoot, credPath);
  }

  /**
   * Parse CORS origin configuration
   */
  private parseCorsOrigin(origin: string): string | string[] {
    if (origin === '*') {
      return '*';
    }
    if (origin.includes(',')) {
      return origin.split(',').map(o => o.trim());
    }
    return origin;
  }

  /**
   * Get the full configuration
   */
  getConfig(): Readonly<AppConfig> {
    return Object.freeze(this.config);
  }

  /**
   * Get Vertex configuration
   */
  getVertexConfig(): Readonly<VertexConfig> {
    return Object.freeze(this.config.vertex);
  }

  /**
   * Get OpenRouter configuration
   */
  getOpenRouterConfig(): Readonly<OpenRouterConfig> {
    return Object.freeze(this.config.openRouter);
  }

  /**
   * Get server configuration
   */
  getServerConfig(): Readonly<ServerConfig> {
    return Object.freeze(this.config.server);
  }

  /**
   * Validate configuration
   */
  validate(): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    if (!this.config.vertex.enabled && !this.config.openRouter.enabled) {
      errors.push('At least one provider (Vertex AI or OpenRouter) must be enabled');
    }

    if (this.config.vertex.enabled && this.config.vertex.credentials.length === 0) {
      errors.push('Vertex AI is enabled but no valid credentials found');
    }

    if (this.config.openRouter.enabled && !this.config.openRouter.apiKey) {
      errors.push('OpenRouter is enabled but no API key provided');
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }

  /**
   * Print configuration summary (safe for logging - omits sensitive keys)
   */
  printSummary(): void {
    console.log('\n=== DVCode Proxy Configuration ===');
    console.log(`Server: ${this.config.server.host}:${this.config.server.port}`);
    console.log(`Environment: ${this.config.server.env}`);
    console.log(`Vertex AI: ${this.config.vertex.enabled ? 'enabled' : 'disabled'} (${this.config.vertex.credentials.length} credentials)`);
    console.log(`OpenRouter: ${this.config.openRouter.enabled ? 'enabled' : 'disabled'}`);
    console.log('====================================\n');
  }
}

// Export singleton instance
export const configManager = new ConfigManager();
