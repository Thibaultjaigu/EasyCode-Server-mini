import { UnifiedChatRequest, UnifiedChatResponse, Content, Part } from '../types.js';

export class OpenRouterClient {
  private readonly baseUrl: string;
  // State for accumulating tool_calls - aligns with parent project (openai.ts)
  private accumulatedToolCalls: Map<number, {
    id?: string;
    type?: string;
    function: { name?: string; arguments: string };
    isComplete: boolean;
    sent: boolean;  // Track if already sent to prevent duplicates
  }> = new Map();

  constructor(baseUrl: string = 'https://openrouter.ai/api/v1') {
    this.baseUrl = baseUrl;
  }

  async chat(request: UnifiedChatRequest, apiKey: string): Promise<Response> {
    const url = `${this.baseUrl}/chat/completions`;

    const headers = {
      'Content-Type': 'application/json',
      'Authorization': apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://github.com/deepx-labs/dvcode-prox',
      'X-Title': 'DeepV Code Proxy'
    };

    // Convert Google format to OpenAI format
    const openAIBody = this.transformRequest(request);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(openAIBody)
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`OpenRouter API Error: ${response.status} ${response.statusText} - ${errorText}`);
      }

      return response;
    } catch (error) {
      console.error('[OpenRouter] Request failed:', error);
      throw error;
    }
  }

  // Transform Google Request -> OpenAI Request
  private transformRequest(request: UnifiedChatRequest): any {
    const messages: any[] = [];

    // Handle System Instruction
    if (request.systemInstruction) {
      let systemText = '';
      if ('parts' in request.systemInstruction) {
        systemText = request.systemInstruction.parts.map(p => p.text).join('');
      }
      messages.push({ role: 'system', content: systemText });
    }

    // Handle Contents
    for (const content of request.contents) {
      const role = content.role === 'model' ? 'assistant' : 'user';
      const text = content.parts.map(p => p.text).join('');
      messages.push({ role, content: text });
    }

    const body: any = {
      model: request.model,
      messages,
      stream: request.stream || false,
      temperature: request.generationConfig?.temperature,
      max_tokens: request.generationConfig?.maxOutputTokens,
      top_p: request.generationConfig?.topP,
      stop: request.generationConfig?.stopSequences
    };

    // Transform tools from Google Generative AI format to OpenAI format
    if (request.tools && request.tools.length > 0) {
      const openaiTools: any[] = [];
      for (const tool of request.tools) {
        if (tool.functionDeclarations) {
          for (const func of tool.functionDeclarations) {
            openaiTools.push({
              type: 'function',
              function: {
                name: func.name,
                description: func.description || '',
                parameters: this.transformParameters(func.parameters)
              }
            });
          }
        }
      }
      if (openaiTools.length > 0) {
        body.tools = openaiTools;
      }
    }

    // Handle toolConfig
    if (request.toolConfig?.functionCallingConfig) {
      const config = request.toolConfig.functionCallingConfig;
      if (config.mode === 'ANY') {
        body.tool_choice = 'required';
      } else if (config.mode === 'NONE') {
        body.tool_choice = 'none';
      } else {
        body.tool_choice = 'auto';
      }
    }

    return body;
  }

  // Normalize parameters to OpenAI schema standard (consistent with parent project)
  private transformParameters(params: Record<string, any> | undefined): Record<string, any> {
    if (!params || typeof params !== 'object') {
      return {
        type: 'object',
        properties: {},
        required: []
      };
    }

    return this.normalizeSchemaObject(params);
  }

  // Recursively normalize JSON Schema object - aligned with parent project
  private normalizeSchemaObject(obj: any): any {
    if (!obj || typeof obj !== 'object') {
      return obj;
    }

    const normalized: any = {};

    // Process type field - convert to lowercase
    if (obj.type) {
      normalized.type = this.normalizeTypeName(obj.type);
    } else {
      normalized.type = 'object'; // Default type
    }

    // Process properties
    if (obj.properties && typeof obj.properties === 'object') {
      normalized.properties = {};
      for (const [key, value] of Object.entries(obj.properties)) {
        normalized.properties[key] = this.normalizeSchemaObject(value);
      }
    } else if (normalized.type === 'object') {
      normalized.properties = {};
    }

    // Process items for array types
    if (obj.items && normalized.type === 'array') {
      normalized.items = this.normalizeSchemaObject(obj.items);
    }

    // Process required array
    if (obj.required && Array.isArray(obj.required)) {
      normalized.required = [...obj.required];
    } else if (normalized.type === 'object' && normalized.properties) {
      normalized.required = [];
    }

    // Copy other valid fields with type validation
    const validFields = [
      { name: 'description', type: 'string' },
      { name: 'enum', type: 'array' },
      { name: 'minimum', type: 'number' },
      { name: 'maximum', type: 'number' },
      { name: 'minLength', type: 'number' },
      { name: 'maxLength', type: 'number' },
      { name: 'minItems', type: 'number' },
      { name: 'maxItems', type: 'number' },
      { name: 'pattern', type: 'string' },
      { name: 'default', type: 'any' }
    ];

    for (const fieldSpec of validFields) {
      const { name, type: expectedType } = fieldSpec;
      if (obj[name] !== undefined) {
        const value = obj[name];

        // Validate and convert types
        if (expectedType === 'number') {
          // Numeric fields must be numbers, not strings
          if (typeof value === 'number') {
            normalized[name] = value;
          } else if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) {
            // If it's a numeric string, convert to number
            normalized[name] = parseFloat(value);
          }
          // Otherwise skip this invalid field
        } else if (expectedType === 'string') {
          if (typeof value === 'string') {
            normalized[name] = value;
          }
        } else if (expectedType === 'array') {
          if (Array.isArray(value)) {
            normalized[name] = value;
          }
        } else if (expectedType === 'any') {
          // default can be any type
          normalized[name] = value;
        }
      }
    }

    return normalized;
  }

  // Normalize type name to lowercase (handles STRING, BOOLEAN, etc.)
  private normalizeTypeName(type: string): string {
    if (typeof type !== 'string') {
      return 'string';
    }

    const typeMap: Record<string, string> = {
      'OBJECT': 'object',
      'STRING': 'string',
      'NUMBER': 'number',
      'INTEGER': 'integer',
      'BOOLEAN': 'boolean',
      'ARRAY': 'array',
      'NULL': 'null'
    };

    const upperType = type.toUpperCase();
    return typeMap[upperType] || type.toLowerCase();
  }

  // Transform OpenAI Response -> Google Response
  public async transformResponse(response: Response): Promise<UnifiedChatResponse> {
    const data = await response.json();

    const candidates = data.choices?.map((choice: any, index: number) => ({
      index: choice.index || index,
      finishReason: choice.finish_reason?.toUpperCase() || 'STOP',
      content: {
        role: 'model',
        parts: [{ text: choice.message?.content || '' }]
      }
    })) || [];

    return {
      candidates,
      usageMetadata: {
        promptTokenCount: data.usage?.prompt_tokens || 0,
        candidatesTokenCount: data.usage?.completion_tokens || 0,
        totalTokenCount: data.usage?.total_tokens || 0
      }
    };
  }

  // Transform OpenAI Stream Chunk -> Google Stream Chunk (SSE format)
  // Aligns with parent project's processAndForwardChunk implementation
  public transformStreamChunk(chunkStr: string, finishReason?: string): string {
    // Input is a raw SSE data line value (JSON string) from OpenAI
    // Output should be a SSE data line value (JSON string) in Google format
    // Note: tool_calls arguments come in incremental chunks, need to accumulate

    try {
      if (chunkStr === '[DONE]') {
        // Clear state on stream end
        this.accumulatedToolCalls.clear();
        return '[DONE]';
      }

      const chunk = JSON.parse(chunkStr);
      const choice = chunk.choices?.[0];
      const delta = choice?.delta || {};

      if (!choice) return '';

      // Build content parts
      const parts: any[] = [];

      // Add text content
      if (delta.content) {
        parts.push({ text: delta.content });
      }

      // Accumulate tool_calls (参考父级项目的实现)
      if (delta.tool_calls && delta.tool_calls.length > 0) {
        for (const toolCall of delta.tool_calls) {
          const index = toolCall.index ?? 0;

          // Initialize accumulator for this index
          if (!this.accumulatedToolCalls.has(index)) {
            this.accumulatedToolCalls.set(index, {
              id: toolCall.id,
              type: toolCall.type || 'function',
              function: {
                name: toolCall.function?.name || '',
                arguments: ''
              },
              isComplete: false,
              sent: false
            });
          }

          const accumulated = this.accumulatedToolCalls.get(index)!;

          // Accumulate id (usually only in first chunk)
          if (toolCall.id) {
            accumulated.id = toolCall.id;
          }

          // Accumulate function name (usually only in first chunk)
          if (toolCall.function?.name) {
            accumulated.function.name = toolCall.function.name;
          }

          // Key: accumulate function arguments (split across multiple chunks)
          if (toolCall.function?.arguments) {
            accumulated.function.arguments += toolCall.function.arguments;

            // Try to parse JSON to detect if complete
            if (accumulated.function.arguments.trim()) {
              try {
                JSON.parse(accumulated.function.arguments);
                accumulated.isComplete = true;
              } catch (parseError) {
                // JSON still incomplete, keep accumulating
              }
            }
          }
        }
      }

      // Handle reasoning (OpenAI format -> GenAI format)
      if (delta.reasoning) {
        parts.push({
          reasoning: delta.reasoning
        });
      }

      // Get finish reason from the chunk or parameter
      const chunkFinishReason = choice?.finish_reason || finishReason;

      // Add tool calls only when finish_reason === 'tool_calls' (like parent project)
      if (chunkFinishReason === 'tool_calls' && this.accumulatedToolCalls.size > 0) {
        for (const [index, toolCall] of this.accumulatedToolCalls.entries()) {
          // Only send complete, unsent tool calls with valid names
          if (toolCall.isComplete && !toolCall.sent && toolCall.function.name) {
            parts.push({
              functionCall: {
                id: toolCall.id || `call_${Date.now()}_${index}`,
                name: toolCall.function.name,
                args: this.parseToolCallArguments(toolCall.function.arguments)
              }
            });

            // Mark as sent to prevent duplicates (key: 父级项目的防重复机制)
            toolCall.sent = true;
          }
        }
      }

      // If no content, skip this chunk
      if (parts.length === 0) return '';

      // Google Stream format: Array of candidates
      const googleChunk: UnifiedChatResponse = {
        candidates: [{
          index: choice.index || 0,
          content: {
            role: 'model',
            parts
          }
        }]
      };

      // Add finish reason if present
      if (chunkFinishReason && googleChunk.candidates) {
        googleChunk.candidates[0].finishReason = chunkFinishReason.toUpperCase();
      }

      // Add usage metadata if present (usually in the final chunk)
      if (chunk.usage) {
        googleChunk.usageMetadata = {
          promptTokenCount: chunk.usage.prompt_tokens || 0,
          candidatesTokenCount: chunk.usage.completion_tokens || 0,
          totalTokenCount: chunk.usage.total_tokens || 0
        };
      }

      return JSON.stringify(googleChunk);
    } catch (e) {
      console.error('[OpenRouter] Error transforming stream chunk:', e);
      return '';
    }
  }

  // Parse tool call arguments safely (aligned with parent project)
  private parseToolCallArguments(argumentsJson: string | undefined): Record<string, any> {
    if (!argumentsJson || typeof argumentsJson !== 'string') {
      return {};
    }

    try {
      return JSON.parse(argumentsJson);
    } catch (error) {
      console.warn('[OpenRouter] Tool call arguments JSON parse failed', {
        error: error instanceof Error ? error.message : String(error),
        argumentsLength: argumentsJson.length,
        preview: argumentsJson.substring(0, 100)
      });
      // Return empty object instead of throwing to avoid interrupting response
      return {};
    }
  }

  }