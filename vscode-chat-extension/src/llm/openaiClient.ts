import * as https from 'https';
import { loadEnvFromFile } from '../config/env';

interface ChatMessage {
    role: 'system' | 'user';
    content: string;
}

interface ChatOptions {
    temperature?: number;
}

interface ChatCompletionResponse {
    choices?: Array<{
        message?: {
            content?: string;
        };
    }>;
}

function postJson(url: string, headers: Record<string, string>, payload: Record<string, unknown>): Promise<string> {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify(payload);
        const request = https.request(
            url,
            {
                method: 'POST',
                headers: {
                    ...headers,
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body).toString()
                }
            },
            (response) => {
                let data = '';
                response.on('data', (chunk) => {
                    data += chunk.toString();
                });
                response.on('end', () => {
                    const statusCode = response.statusCode ?? 500;
                    if (statusCode >= 200 && statusCode < 300) {
                        resolve(data);
                        return;
                    }
                    reject(new Error(`OpenAI API error ${statusCode}: ${data}`));
                });
            }
        );

        request.on('error', (error) => reject(error));
        request.write(body);
        request.end();
    });
}

export class OpenAIClient {
    private apiKey: string | undefined;
    private model: string;

    constructor() {
        loadEnvFromFile();
        this.apiKey = process.env.OPENAI_API_KEY;
        this.model = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';
    }

    public isConfigured(): boolean {
        return Boolean(this.apiKey);
    }

    public async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
        if (!this.apiKey) {
            throw new Error('OPENAI_API_KEY is not set.');
        }

        const temperature = options.temperature ?? 0.2;
        const raw = await postJson(
            'https://api.openai.com/v1/chat/completions',
            {
                Authorization: `Bearer ${this.apiKey}`
            },
            {
                model: this.model,
                temperature,
                messages
            }
        );

        const parsed = JSON.parse(raw) as ChatCompletionResponse;
        const content = parsed.choices?.[0]?.message?.content;
        if (!content) {
            throw new Error('OpenAI response did not include message content.');
        }
        return content.trim();
    }
}
