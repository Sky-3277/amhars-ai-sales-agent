import * as fs from 'fs';
import * as path from 'path';
import { SavedLeadRecord } from '../leads/leadManager';
import { ChatLogEvent } from '../logging/chatLogger';

type SQLiteDatabase = {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
        run: (...args: unknown[]) => unknown;
        all: (...args: unknown[]) => Array<Record<string, unknown>>;
    };
};

interface ClientConfigRecord {
    clientId: string;
    brandName: string;
    botDisplayName: string;
    primaryColor: string;
    accentColor: string;
    backgroundStart: string;
    backgroundEnd: string;
    botIcon: string;
    updatedAt: string;
}

interface SQLiteModule {
    DatabaseSync: new (filename: string) => SQLiteDatabase;
}

export class SQLiteStore {
    private db: SQLiteDatabase;

    constructor(dbFilePath: string = path.join(process.cwd(), 'data', 'app.db')) {
        const dir = path.dirname(dbFilePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const sqlite = require('node:sqlite') as SQLiteModule;
        this.db = new sqlite.DatabaseSync(dbFilePath);
        this.initializeSchema();
    }

    public insertLead(clientId: string, lead: SavedLeadRecord): void {
        const statement = this.db.prepare(`
            INSERT INTO leads (
                client_id, user_id, created_at, name, email, phone, company, service_need, budget, timeline,
                summary, intent, next_best_action, conversation_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        statement.run(
            clientId,
            lead.userId,
            lead.createdAt,
            lead.name ?? '',
            lead.email ?? '',
            lead.phone ?? '',
            lead.company ?? '',
            lead.serviceNeed ?? '',
            lead.budget ?? '',
            lead.timeline ?? '',
            lead.summary ?? '',
            lead.intent ?? '',
            lead.nextBestAction ?? '',
            JSON.stringify(lead.conversation ?? [])
        );
    }

    public insertChatLog(clientId: string, event: ChatLogEvent): void {
        const statement = this.db.prepare(`
            INSERT INTO chat_logs (
                client_id, timestamp, user_id, user_message, assistant_reply, expected_field,
                missing_before_json, missing_after_json, captured_fields_json, lead_snapshot_json,
                extraction_json, conversation_transcript, google_sheet_synced, google_sheets_status_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        statement.run(
            clientId,
            event.timestamp,
            event.userId,
            event.userMessage,
            event.assistantReply,
            event.expectedField ?? '',
            JSON.stringify(event.missingBefore ?? []),
            JSON.stringify(event.missingAfter ?? []),
            JSON.stringify(event.capturedFields ?? []),
            JSON.stringify(event.leadSnapshot ?? {}),
            JSON.stringify(event.extraction ?? {}),
            event.conversationTranscript ?? '',
            event.googleSheetSynced === undefined ? null : event.googleSheetSynced ? 1 : 0,
            JSON.stringify(event.googleSheetsStatus ?? {})
        );
    }

    public getRecentLeads(clientId: string, limit: number = 50): Array<Record<string, unknown>> {
        const statement = this.db.prepare(`
            SELECT
                client_id as clientId,
                user_id as userId,
                created_at as createdAt,
                name, email, phone, company,
                service_need as serviceNeed,
                budget, timeline, summary, intent,
                next_best_action as nextBestAction
            FROM leads
            WHERE client_id = ?
            ORDER BY id DESC
            LIMIT ?
        `);
        return statement.all(clientId, limit);
    }

    public getRecentChatLogs(clientId: string, limit: number = 100): Array<Record<string, unknown>> {
        const statement = this.db.prepare(`
            SELECT
                client_id as clientId,
                timestamp,
                user_id as userId,
                user_message as userMessage,
                assistant_reply as assistantReply,
                expected_field as expectedField,
                missing_before_json as missingBefore,
                missing_after_json as missingAfter,
                captured_fields_json as capturedFields,
                lead_snapshot_json as leadSnapshot,
                extraction_json as extraction,
                conversation_transcript as conversationTranscript,
                google_sheet_synced as googleSheetSynced,
                google_sheets_status_json as googleSheetsStatus
            FROM chat_logs
            WHERE client_id = ?
            ORDER BY id DESC
            LIMIT ?
        `);
        return statement.all(clientId, limit);
    }

    public getClientConfig(clientId: string): ClientConfigRecord | null {
        const statement = this.db.prepare(`
            SELECT
                client_id as clientId, brand_name as brandName, bot_display_name as botDisplayName,
                primary_color as primaryColor, accent_color as accentColor,
                background_start as backgroundStart, background_end as backgroundEnd,
                bot_icon as botIcon, updated_at as updatedAt
            FROM client_config
            WHERE client_id = ?
        `);
        const rows = statement.all(clientId);
        if (rows.length === 0) {
            return null;
        }
        return rows[0] as unknown as ClientConfigRecord;
    }

    public upsertClientConfig(config: ClientConfigRecord): void {
        const statement = this.db.prepare(`
            INSERT INTO client_config (
                client_id, brand_name, bot_display_name, primary_color, accent_color,
                background_start, background_end, bot_icon, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(client_id) DO UPDATE SET
                brand_name=excluded.brand_name,
                bot_display_name=excluded.bot_display_name,
                primary_color=excluded.primary_color,
                accent_color=excluded.accent_color,
                background_start=excluded.background_start,
                background_end=excluded.background_end,
                bot_icon=excluded.bot_icon,
                updated_at=excluded.updated_at
        `);

        statement.run(
            config.clientId,
            config.brandName,
            config.botDisplayName,
            config.primaryColor,
            config.accentColor,
            config.backgroundStart,
            config.backgroundEnd,
            config.botIcon,
            config.updatedAt
        );
    }

    private initializeSchema(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS leads (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                client_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                name TEXT,
                email TEXT,
                phone TEXT,
                company TEXT,
                service_need TEXT,
                budget TEXT,
                timeline TEXT,
                summary TEXT,
                intent TEXT,
                next_best_action TEXT,
                conversation_json TEXT
            );
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS chat_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                client_id TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                user_id TEXT NOT NULL,
                user_message TEXT NOT NULL,
                assistant_reply TEXT NOT NULL,
                expected_field TEXT,
                missing_before_json TEXT,
                missing_after_json TEXT,
                captured_fields_json TEXT,
                lead_snapshot_json TEXT,
                extraction_json TEXT,
                conversation_transcript TEXT,
                google_sheet_synced INTEGER,
                google_sheets_status_json TEXT
            );
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS client_config (
                client_id TEXT PRIMARY KEY,
                brand_name TEXT NOT NULL,
                bot_display_name TEXT NOT NULL,
                primary_color TEXT NOT NULL,
                accent_color TEXT NOT NULL,
                background_start TEXT NOT NULL,
                background_end TEXT NOT NULL,
                bot_icon TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
        `);
    }
}
