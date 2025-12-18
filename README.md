# DVCode Proxy (deepx-mini-server)

这是一个为 **dvcode** 工具提供的基础服务项目，作为一个轻量级的 AI 代理服务器，支持 **Vertex AI** 和 **OpenRouter**。

## 项目说明

本项目旨在为 dvcode 提供统一的 AI 接口访问层，处理不同 AI 供应商（如 Google Vertex AI 和 OpenRouter）的鉴权、请求转发和响应格式转换。

### 主要功能

- **多供应商支持**：集成 Google Vertex AI 和 OpenRouter。
- **统一接口**：提供统一的聊天接口，支持流式（Streaming）和非流式响应。
- **格式转换**：自动将不同供应商的响应格式转换为统一的 Google AI 格式。
- **Mock 鉴权**：内置 Mock JWT 登录接口，方便开发和测试。

## 敏感信息清理建议

在提交或公开代码前，请确保以下信息已处理：

1.  **环境变量**：`.env` 文件已在 `.gitignore` 中，请确保不要将其提交。
2.  **密钥文件**：`key/` 目录下的所有 JSON 凭证文件已在 `.gitignore` 中。
3.  **调试日志**：建议将 `.deepvcode/` 目录添加到 `.gitignore` 中，因为它包含请求和响应的详细日志（可能包含 API Key 或私有数据）。
4.  **Mock 数据**：`src/routes.ts` 中的 `deepvlab-login` 接口包含硬编码的测试邮箱和头像信息，建议根据需要进行清理或脱敏。

## 快速开始

### 环境要求

- Node.js (建议 v18+)
- npm 或 yarn

### 安装依赖

```bash
npm install
```

### 配置环境

1. 复制环境变量模板：
   ```bash
   cp .env.example .env
   ```
2. 编辑 `.env` 文件，填入必要的配置信息：
   - `OPENROUTER_API_KEY`: 你的 OpenRouter API 密钥。
   - `VERTEX_CREDENTIALS_PATHS`: Vertex AI 服务账号 JSON 文件的路径。
   - `GOOGLE_API_KEY`: (可选) Google API 密钥。

### 启动项目

#### 开发模式 (支持热重载)

```bash
npm run dev
```

#### 调试模式 (输出详细日志)

```bash
npm run dev:debug
```

#### 生产模式

```bash
npm run build
npm start
```

## 接口说明

- **POST `/v1/chat/messages`**: 统一聊天接口。
- **POST `/v1/chat/stream`**: 统一流式聊天接口。
- **POST `/auth/jwt/deepvlab-login`**: Mock 登录接口，返回测试用的 JWT Token。
- **GET `/health`**: 健康检查接口。

## 技术栈

- **Express**: Web 框架。
- **TypeScript**: 编程语言。
- **tsx**: 开发环境运行工具。
- **Google Auth Library**: 处理 Google Cloud 鉴权。
