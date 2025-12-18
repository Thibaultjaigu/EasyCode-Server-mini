import { GoogleAuth } from 'google-auth-library';
import { UnifiedChatRequest, VertexCredentials, UnifiedChatResponse } from '../types.js';

export class VertexClient {

  async chat(request: UnifiedChatRequest, credentials: VertexCredentials, location: string = 'us-central1'): Promise<Response> {
    const projectId = credentials.project_id;
    const model = request.model;

    const auth = new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/cloud-platform']
    });

    const client = await auth.getClient();
    const accessToken = await client.getAccessToken();

    if (!accessToken.token) {
      throw new Error('Failed to generate Vertex AI access token');
    }

    // Claude models use 'anthropic' publisher with rawPredict/streamRawPredict, us-east5 region
    // Reference: https://docs.cloud.google.com/vertex-ai/generative-ai/docs/partner-models/claude/use-claude
    // Gemini models use 'google' publisher with generateContent/streamGenerateContent, global region
    const isClaude = model.toLowerCase().includes('claude');
    const publisher = isClaude ? 'anthropic' : 'google';
    const actualLocation = isClaude ? 'us-east5' : 'global';
    const domain = isClaude
      ? 'https://us-east5-aiplatform.googleapis.com'
      : 'https://aiplatform.googleapis.com';
    const method = isClaude
      ? (request.stream ? 'streamRawPredict' : 'rawPredict')
      : (request.stream ? 'streamGenerateContent' : 'generateContent');
    // Gemini streaming requires ?alt=sse parameter
    const sseParam = (!isClaude && request.stream) ? '?alt=sse' : '';
    const url = `${domain}/v1/projects/${projectId}/locations/${actualLocation}/publishers/${publisher}/models/${model}:${method}${sseParam}`;

    // Vertex API expects the exact body structure of UnifiedChatRequest (Google format)
    // We just need to ensure systemInstruction is handled if it's in the request
    // The request body from client is expected to be already in Google format.

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken.token}`
        },
        body: JSON.stringify(request)
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Vertex AI API Error: ${response.status} ${response.statusText} - ${errorText}`);
      }

      return response;
    } catch (error) {
      console.error('[Vertex] Request failed:', error);
      throw error;
    }
  }
}