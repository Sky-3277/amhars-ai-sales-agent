import * as fs from 'fs';
import * as path from 'path';

export interface ChatLogEvent {
    timestamp: string;
    userId: string;
    userMessage: string;
    assistantReply: string;
    missingBefore: string[];
    missingAfter: string[];
    leadSnapshot: Record<string, unknown>;
    expectedField?: string;
    capturedFields?: string[];
    changedLeadFields?: string[];
    extraction?: Record<string, unknown>;
    conversationTranscript?: string;
    googleSheetSynced?: boolean;
    googleSheetsStatus?: Record<string, unknown>;
}

export class ChatLogger {
    private logFilePath: string;

    constructor() {
        const dataDir = path.join(process.cwd(), 'data');
        if (!fs.existsSync(dataDir)) {
            fs.mkdirSync(dataDir, { recursive: true });
        }
        this.logFilePath = path.join(dataDir, 'chat_logs.jsonl');
    }

    public append(event: ChatLogEvent): void {
        fs.appendFileSync(this.logFilePath, `${JSON.stringify(event)}\n`, 'utf-8');
    }

    public recent(limit: number = 100): Array<Record<string, unknown>> {
        if (!fs.existsSync(this.logFilePath)) {
            return [];
        }
        const lines = fs.readFileSync(this.logFilePath, 'utf-8')
            .split('\n')
            .filter((line) => line.trim().length > 0);
        return lines.slice(-limit).map((line) => {
            try {
                return JSON.parse(line) as Record<string, unknown>;
            } catch {
                return { raw: line };
            }
        });
    }
}
