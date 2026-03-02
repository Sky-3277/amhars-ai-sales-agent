import { KnowledgeBase } from '../knowledge/knowledgeBase';
import { PersonaManager } from '../persona/personaManager';
import { OpenAIClient } from '../llm/openaiClient';

type PersonaShape = Record<string, unknown>;

interface ConversationTurn {
    role: 'user' | 'assistant';
    content: string;
}

interface ReplyOptions {
    salesMode?: boolean;
    leadState?: unknown;
    missingLeadFields?: string[];
    conversationHistory?: ConversationTurn[];
    capturedFieldsThisTurn?: string[];
}

export interface LeadInsight {
    name?: string;
    email?: string;
    phone?: string;
    company?: string;
    serviceNeed?: string;
    budget?: string;
    timeline?: string;
    summary?: string;
    intent?: string;
    nextBestAction?: string;
    readyToClose?: boolean;
    confidence?: number;
}

function toOptionalString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const normalized = value.trim();
    return normalized.length > 0 ? normalized : undefined;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
    const raw = text.trim();
    const directStart = raw.indexOf('{');
    const directEnd = raw.lastIndexOf('}');
    if (directStart >= 0 && directEnd > directStart) {
        const candidate = raw.slice(directStart, directEnd + 1);
        try {
            return JSON.parse(candidate) as Record<string, unknown>;
        } catch {
            return null;
        }
    }
    return null;
}

export class AgentEngine {
    private knowledgeBase: KnowledgeBase;
    private personaManager: PersonaManager;
    private openAIClient: OpenAIClient;

    constructor(
        knowledgeBase: KnowledgeBase = new KnowledgeBase(),
        personaManager: PersonaManager = new PersonaManager(),
        openAIClient: OpenAIClient = new OpenAIClient()
    ) {
        this.knowledgeBase = knowledgeBase;
        this.personaManager = personaManager;
        this.openAIClient = openAIClient;
    }

    public reloadKnowledgeAndPersona(): void {
        this.knowledgeBase.reload();
        this.personaManager.reload();
    }

    // Generic grounded response used by existing debug + knowledge endpoints.
    public async reply(message: string, options: ReplyOptions = {}): Promise<string> {
        const persona = this.personaManager.getPersona() as PersonaShape;
        const instructions = this.knowledgeBase.getInstructions();
        const chunks = await this.knowledgeBase.retrieveRelevant(message, 5);

        if (chunks.length === 0) {
            if (options.salesMode) {
                return this.formatSalesNoContext(persona, options.missingLeadFields ?? []);
            }
            return this.formatNotFound(persona);
        }

        if (!this.openAIClient.isConfigured()) {
            return 'OPENAI_API_KEY is missing. Set it, restart the server, and try again.';
        }

        const contextBlock = chunks
            .map((chunk, index) => `[${index + 1}] ${chunk.text} (source: ${chunk.sourceLabel})`)
            .join('\n\n');

        const personaJson = JSON.stringify(persona, null, 2);
        const systemMessage = [
            'You are a grounded assistant with strict retrieval rules.',
            'Use the persona details exactly for style/tone.',
            'Never invent facts outside CONTEXT.',
            'When CONTEXT exists, answer using only CONTEXT and cite sources like [1], [2].',
            `Persona JSON:\n${personaJson}`,
            instructions ? `Global Instructions:\n${instructions}` : ''
        ]
            .filter(Boolean)
            .join('\n\n');

        const historyBlock = (options.conversationHistory ?? [])
            .map((item) => `${item.role.toUpperCase()}: ${item.content}`)
            .join('\n');

        const userMessage = [
            `User question:\n${message}`,
            `CONTEXT:\n${contextBlock}`,
            historyBlock ? `Recent conversation:\n${historyBlock}` : '',
            'Return a concise response with citations.'
        ]
            .filter(Boolean)
            .join('\n\n');

        try {
            return await this.openAIClient.chat(
                [
                    { role: 'system', content: systemMessage },
                    { role: 'user', content: userMessage }
                ],
                { temperature: 0.2 }
            );
        } catch (error) {
            return `Unable to generate response from OpenAI: ${(error as Error).message}`;
        }
    }

    public async generateSalesReply(message: string, options: ReplyOptions = {}): Promise<string> {
        const persona = this.personaManager.getPersona() as PersonaShape;
        const instructions = this.knowledgeBase.getInstructions();
        const history = options.conversationHistory ?? [];
        const chunks = await this.knowledgeBase.retrieveRelevant(message, 6);
        const contextBlock = chunks.length > 0
            ? chunks.map((chunk, index) => `[${index + 1}] ${chunk.text}`).join('\n\n')
            : 'No directly relevant knowledge chunk found for this message.';

        if (!this.openAIClient.isConfigured()) {
            return this.formatSalesNoContext(persona, options.missingLeadFields ?? []);
        }

        const personaJson = JSON.stringify(persona, null, 2);
        const systemMessage = [
            'You are a human-like front-line sales representative for the business.',
            'Be natural, empathetic, and concise. Avoid robotic repetition.',
            'Never ask for a field that is already present in Current Lead State.',
            'If a field was captured in this turn, acknowledge it as newly provided (not repeated).',
            'At most one follow-up question per turn.',
            'If user asks a business/service question, answer from CONTEXT when possible.',
            'If some detail is missing in CONTEXT, say so briefly without sounding defensive.',
            'Do not use phrases like "I can only answer from knowledge".',
            'Do not include "Not in source."',
            `Persona JSON:\n${personaJson}`,
            `Current Lead State:\n${JSON.stringify(options.leadState ?? {}, null, 2)}`,
            `Missing Lead Fields:\n${(options.missingLeadFields ?? []).join(', ') || 'none'}`,
            `Captured In Latest Message:\n${(options.capturedFieldsThisTurn ?? []).join(', ') || 'none'}`,
            instructions ? `Business Instructions:\n${instructions}` : ''
        ]
            .filter(Boolean)
            .join('\n\n');

        const historyText = history.length > 0
            ? history.map((turn) => `${turn.role.toUpperCase()}: ${turn.content}`).join('\n')
            : 'No previous conversation.';

        const userMessage = [
            `Latest user message:\n${message}`,
            `Conversation so far:\n${historyText}`,
            `Knowledge context:\n${contextBlock}`,
            'Write the assistant reply only.'
        ].join('\n\n');

        try {
            return await this.openAIClient.chat(
                [
                    { role: 'system', content: systemMessage },
                    { role: 'user', content: userMessage }
                ],
                { temperature: 0.6 }
            );
        } catch (error) {
            return `I hit a temporary issue while generating a response. ${(error as Error).message}`;
        }
    }

    public async summarizeConversation(
        conversationHistory: ConversationTurn[],
        leadState: Record<string, unknown>
    ): Promise<LeadInsight> {
        if (!this.openAIClient.isConfigured()) {
            return {};
        }

        const transcript = conversationHistory
            .map((turn) => `${turn.role.toUpperCase()}: ${turn.content}`)
            .join('\n');

        const systemMessage = [
            'You summarize sales conversations for CRM handoff.',
            'Return STRICT JSON only with keys:',
            '{"summary":"","intent":"","nextBestAction":"","readyToClose":false}',
            'summary must be 1-2 sentences and include key need, budget, and timeline when present.'
        ].join('\n');

        const userMessage = [
            `Lead state:\n${JSON.stringify(leadState, null, 2)}`,
            `Conversation:\n${transcript}`
        ].join('\n\n');

        try {
            const raw = await this.openAIClient.chat(
                [
                    { role: 'system', content: systemMessage },
                    { role: 'user', content: userMessage }
                ],
                { temperature: 0.1 }
            );
            const parsed = parseJsonObject(raw);
            if (!parsed) {
                return {};
            }
            return {
                summary: toOptionalString(parsed.summary),
                intent: toOptionalString(parsed.intent),
                nextBestAction: toOptionalString(parsed.nextBestAction),
                readyToClose: typeof parsed.readyToClose === 'boolean' ? parsed.readyToClose : undefined
            };
        } catch {
            return {};
        }
    }

    public async extractLeadInsights(
        conversationHistory: ConversationTurn[],
        existingLeadState: Record<string, unknown>
    ): Promise<LeadInsight> {
        if (!this.openAIClient.isConfigured()) {
            return {};
        }

        const transcript = conversationHistory
            .map((turn) => `${turn.role.toUpperCase()}: ${turn.content}`)
            .join('\n');

        const systemMessage = [
            'You are a CRM extraction engine.',
            'From conversation transcript, extract lead details.',
            'Return STRICT JSON object only, with keys:',
            '{"name":"","email":"","phone":"","company":"","serviceNeed":"","budget":"","timeline":"","summary":"","intent":"","nextBestAction":"","readyToClose":false,"confidence":0}',
            'If a field is unknown, use empty string.',
            'Do not hallucinate.'
        ].join('\n');

        const userMessage = [
            `Existing lead state:\n${JSON.stringify(existingLeadState, null, 2)}`,
            `Conversation transcript:\n${transcript}`
        ].join('\n\n');

        try {
            const raw = await this.openAIClient.chat(
                [
                    { role: 'system', content: systemMessage },
                    { role: 'user', content: userMessage }
                ],
                { temperature: 0.0 }
            );

            const parsed = parseJsonObject(raw);
            if (!parsed) {
                return {};
            }

            return {
                name: toOptionalString(parsed.name),
                email: toOptionalString(parsed.email),
                phone: toOptionalString(parsed.phone),
                company: toOptionalString(parsed.company),
                serviceNeed: toOptionalString(parsed.serviceNeed),
                budget: toOptionalString(parsed.budget),
                timeline: toOptionalString(parsed.timeline),
                summary: toOptionalString(parsed.summary),
                intent: toOptionalString(parsed.intent),
                nextBestAction: toOptionalString(parsed.nextBestAction),
                readyToClose: typeof parsed.readyToClose === 'boolean' ? parsed.readyToClose : undefined,
                confidence: typeof parsed.confidence === 'number' ? parsed.confidence : undefined
            };
        } catch {
            return {};
        }
    }

    public getKnowledgeStats(): Record<string, unknown> {
        return this.knowledgeBase.getStats();
    }

    public async debugRetrieve(query: string): Promise<Record<string, unknown>> {
        const chunks = await this.knowledgeBase.debugRetrieve(query, 5);
        return {
            query,
            chunkCount: chunks.length,
            chunks
        };
    }

    private formatNotFound(persona: PersonaShape): string {
        const botName = String(persona.name ?? 'Assistant');
        return `${botName}: I can only answer from the provided knowledge sources.`;
    }

    private formatSalesNoContext(persona: PersonaShape, missingLeadFields: string[]): string {
        const botName = String(persona.name ?? 'Assistant');
        const nextField = missingLeadFields[0] ?? 'serviceNeed';
        const prompts: Record<string, string> = {
            name: 'Could you share your full name?',
            email: 'What is the best email to send details and proposal?',
            phone: 'What is your phone number for a quick follow-up?',
            serviceNeed: 'What service are you looking for right now?',
            budget: 'What budget range are you planning for this project?',
            timeline: 'What timeline are you targeting for launch?'
        };
        if (missingLeadFields.length === 0) {
            return `${botName}: Perfect, thanks for sharing your details. Our sales team will contact you shortly with next steps.`;
        }
        return `${botName}: ${prompts[nextField] ?? prompts.serviceNeed}`;
    }
}
