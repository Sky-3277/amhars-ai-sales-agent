import * as fs from 'fs';
import * as path from 'path';

export interface ChatTurn {
    role: 'user' | 'assistant';
    content: string;
}

export interface LeadState {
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
    saved?: boolean;
}

export interface SavedLeadRecord {
    userId: string;
    createdAt: string;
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
    conversation?: ChatTurn[];
}

interface SessionState {
    history: ChatTurn[];
    lead: LeadState;
}

const qualificationFields: Array<keyof LeadState> = ['name', 'email', 'phone', 'serviceNeed', 'budget', 'timeline', 'company'];

export class LeadManager {
    private sessions: Map<string, SessionState> = new Map();
    private leadsFilePath: string;

    constructor() {
        const leadsDir = path.join(process.cwd(), 'data');
        if (!fs.existsSync(leadsDir)) {
            fs.mkdirSync(leadsDir, { recursive: true });
        }
        this.leadsFilePath = path.join(leadsDir, 'leads.jsonl');
    }

    public getSession(userId: string): SessionState {
        if (!this.sessions.has(userId)) {
            this.sessions.set(userId, { history: [], lead: {} });
        }
        return this.sessions.get(userId) as SessionState;
    }

    public addUserMessage(userId: string, message: string, expectedField?: string): string[] {
        const session = this.getSession(userId);
        const before = this.snapshotLeadFields(session.lead);
        session.history.push({ role: 'user', content: message });
        this.extractLeadData(session.lead, message, expectedField);
        session.history = session.history.slice(-16);
        return this.diffLeadFields(before, this.snapshotLeadFields(session.lead));
    }

    public addAssistantMessage(userId: string, message: string): void {
        const session = this.getSession(userId);
        session.history.push({ role: 'assistant', content: message });
        session.history = session.history.slice(-16);
    }

    public mergeLeadState(userId: string, update: Partial<LeadState>): string[] {
        const session = this.getSession(userId);
        const filtered = Object.entries(update).reduce<Record<string, unknown>>((acc, [key, value]) => {
            if (value !== undefined && value !== null) {
                acc[key] = value;
            }
            return acc;
        }, {});

        const changedFields: string[] = [];
        Object.entries(filtered).forEach(([key, value]) => {
            if (key === 'saved') {
                return;
            }
            const previousValue = (session.lead as Record<string, unknown>)[key];
            if (previousValue !== value) {
                changedFields.push(key);
            }
        });

        session.lead = {
            ...session.lead,
            ...(filtered as Partial<LeadState>)
        };

        if (
            session.lead.saved === true &&
            changedFields.some((field) => qualificationFields.includes(field as keyof LeadState))
        ) {
            session.lead.saved = false;
        }

        return changedFields;
    }

    public getConversation(userId: string): ChatTurn[] {
        return [...this.getSession(userId).history];
    }

    public getConversationTranscript(userId: string): string {
        return this.getConversation(userId)
            .map((turn) => `${turn.role.toUpperCase()}: ${turn.content}`)
            .join('\n');
    }

    public getMissingFields(lead: LeadState): string[] {
        const required: Array<keyof LeadState> = ['name', 'email', 'phone', 'serviceNeed', 'budget', 'timeline'];
        return required.filter((field) => !lead[field]);
    }

    public getLeadState(userId: string): LeadState {
        return this.getSession(userId).lead;
    }

    public markLeadUnsaved(userId: string): void {
        const session = this.getSession(userId);
        session.lead.saved = false;
    }

    public getRecentLeads(limit: number = 20): Array<Record<string, unknown>> {
        if (!fs.existsSync(this.leadsFilePath)) {
            return [];
        }

        const lines = fs.readFileSync(this.leadsFilePath, 'utf-8')
            .split('\n')
            .filter((line) => line.trim().length > 0);

        return lines
            .slice(-limit)
            .map((line) => {
                try {
                    return JSON.parse(line) as Record<string, unknown>;
                } catch {
                    return { raw: line };
                }
            });
    }

    public saveIfQualified(userId: string): SavedLeadRecord | null {
        const session = this.getSession(userId);
        const missing = this.getMissingFields(session.lead);
        if (session.lead.saved || missing.length > 0) {
            return null;
        }

        const payload: SavedLeadRecord = {
            userId,
            createdAt: new Date().toISOString(),
            name: session.lead.name,
            email: session.lead.email,
            phone: session.lead.phone,
            company: session.lead.company,
            serviceNeed: session.lead.serviceNeed,
            budget: session.lead.budget,
            timeline: session.lead.timeline,
            summary: session.lead.summary,
            intent: session.lead.intent,
            nextBestAction: session.lead.nextBestAction,
            conversation: [...session.history]
        };
        fs.appendFileSync(this.leadsFilePath, `${JSON.stringify(payload)}\n`, 'utf-8');
        session.lead.saved = true;
        return payload;
    }

    private extractLeadData(lead: LeadState, message: string, expectedField?: string): void {
        const text = message.trim();

        const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
        if (email) {
            lead.email = email;
        }

        const phone = text.match(/(?:\+?\d[\d\s().-]{7,}\d)/)?.[0];
        if (phone) {
            lead.phone = phone.trim();
        }

        const nameMatch = text.match(/(?:my name is|i am|this is)\s+([a-z][a-z\s'-]{1,40})/i);
        if (nameMatch) {
            lead.name = nameMatch[1].trim().replace(/\s+/g, ' ');
        } else if (
            expectedField === 'name' &&
            /^[a-z][a-z\s'-]{1,40}$/i.test(text) &&
            !/@/.test(text) &&
            !/\d/.test(text)
        ) {
            const normalized = text.toLowerCase().trim();
            const invalidNameWords = new Set([
                'hello', 'hi', 'hey', 'yo', 'good morning', 'good afternoon', 'good evening',
                'thanks', 'thank you', 'ok', 'okay', 'sure', 'looking for', 'website', 'chat bot'
            ]);
            const looksLikeIntentText = /(looking|need|want|website|app|chatbot|budget|timeline|project|service)/i.test(normalized);
            if (!invalidNameWords.has(normalized) && !looksLikeIntentText) {
                lead.name = text.replace(/\s+/g, ' ');
            }
        }

        const companyMatch = text.match(/(?:company|business|from)\s*(?:is|:)?\s*([a-z0-9&.,\s'-]{2,60})/i);
        if (companyMatch) {
            lead.company = companyMatch[1].trim().replace(/\s+/g, ' ');
        }

        const budgetMatch = text.match(/(?:budget|around|about)\s*(?:is|:)?\s*([$€£]?\s?[\d,.]+\s?[kKmM]?)/i);
        if (budgetMatch) {
            lead.budget = budgetMatch[1].replace(/\s+/g, ' ').trim();
        } else if (expectedField === 'budget') {
            const inferredBudget = text.match(/([$€£]\s?[\d,.]+\s?[kKmM]?|\b\d{3,6}\b)/);
            if (inferredBudget) {
                lead.budget = inferredBudget[1].replace(/\s+/g, ' ').trim();
            }
        }

        const timelineMatch = text.match(/(?:timeline|by|within|in)\s*(?:is|:)?\s*([a-z0-9\s-]{2,40}(?:days?|weeks?|months?|asap|urgent))/i);
        if (timelineMatch) {
            lead.timeline = timelineMatch[1].replace(/\s+/g, ' ').trim();
        }

        const serviceMatch = text.match(/(?:need|looking for|want)\s+(.*)/i);
        if (serviceMatch && serviceMatch[1].trim().length > 5) {
            this.upsertServiceNeed(lead, serviceMatch[1].trim(), text);
        }

        if (expectedField === 'serviceNeed' && !lead.serviceNeed && text.length >= 3) {
            this.upsertServiceNeed(lead, text, text);
        }
    }

    private upsertServiceNeed(lead: LeadState, candidate: string, originalText: string): void {
        const nextNeed = candidate.replace(/\s+/g, ' ').trim();
        if (!nextNeed) {
            return;
        }

        const existingNeed = (lead.serviceNeed ?? '').replace(/\s+/g, ' ').trim();
        if (!existingNeed) {
            lead.serviceNeed = nextNeed;
            return;
        }

        const existingLower = existingNeed.toLowerCase();
        const nextLower = nextNeed.toLowerCase();
        if (existingLower.includes(nextLower)) {
            return;
        }

        const additive = /\b(also|too|as well|add|another|one more)\b/i.test(originalText);
        lead.serviceNeed = additive ? `${existingNeed}; ${nextNeed}` : nextNeed;
    }

    private snapshotLeadFields(lead: LeadState): Record<string, string> {
        return {
            name: lead.name ?? '',
            email: lead.email ?? '',
            phone: lead.phone ?? '',
            company: lead.company ?? '',
            serviceNeed: lead.serviceNeed ?? '',
            budget: lead.budget ?? '',
            timeline: lead.timeline ?? '',
            summary: lead.summary ?? '',
            intent: lead.intent ?? '',
            nextBestAction: lead.nextBestAction ?? ''
        };
    }

    private diffLeadFields(before: Record<string, string>, after: Record<string, string>): string[] {
        return Object.keys(after).filter((key) => before[key] !== after[key]);
    }
}
