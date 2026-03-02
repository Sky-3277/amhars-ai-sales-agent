import { SQLiteStore } from '../storage/sqliteStore';
import { loadEnvFromFile } from '../config/env';

export interface ClientConfig {
    clientId: string;
    brandName: string;
    botDisplayName: string;
    primaryColor: string;
    accentColor: string;
    backgroundStart: string;
    backgroundEnd: string;
    botIcon: string;
}

const COLOR_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function sanitizeColor(value: string, fallback: string): string {
    return COLOR_PATTERN.test(value.trim()) ? value.trim() : fallback;
}

export class ClientConfigManager {
    private store: SQLiteStore;
    private defaultConfig: ClientConfig;

    constructor(store: SQLiteStore) {
        this.store = store;
        loadEnvFromFile();

        this.defaultConfig = {
            clientId: process.env.CLIENT_ID ?? 'default-client',
            brandName: process.env.CLIENT_BRAND_NAME ?? 'Multi-Platform Agent',
            botDisplayName: process.env.CLIENT_BOT_NAME ?? 'Assistant',
            primaryColor: sanitizeColor(process.env.CLIENT_PRIMARY_COLOR ?? '#1f6f8b', '#1f6f8b'),
            accentColor: sanitizeColor(process.env.CLIENT_ACCENT_COLOR ?? '#153e4e', '#153e4e'),
            backgroundStart: sanitizeColor(process.env.CLIENT_BG_START ?? '#f2efe7', '#f2efe7'),
            backgroundEnd: sanitizeColor(process.env.CLIENT_BG_END ?? '#eceff1', '#eceff1'),
            botIcon: process.env.CLIENT_BOT_ICON ?? '💬'
        };

        const existing = this.store.getClientConfig(this.defaultConfig.clientId);
        if (!existing) {
            this.store.upsertClientConfig({
                ...this.defaultConfig,
                updatedAt: new Date().toISOString()
            });
        }
    }

    public getClientId(): string {
        return this.defaultConfig.clientId;
    }

    public getConfig(): ClientConfig {
        const record = this.store.getClientConfig(this.defaultConfig.clientId);
        if (!record) {
            return this.defaultConfig;
        }
        return {
            clientId: record.clientId,
            brandName: record.brandName,
            botDisplayName: record.botDisplayName,
            primaryColor: sanitizeColor(record.primaryColor, this.defaultConfig.primaryColor),
            accentColor: sanitizeColor(record.accentColor, this.defaultConfig.accentColor),
            backgroundStart: sanitizeColor(record.backgroundStart, this.defaultConfig.backgroundStart),
            backgroundEnd: sanitizeColor(record.backgroundEnd, this.defaultConfig.backgroundEnd),
            botIcon: record.botIcon || this.defaultConfig.botIcon
        };
    }

    public updateConfig(patch: Partial<ClientConfig>): ClientConfig {
        const current = this.getConfig();
        const next: ClientConfig = {
            ...current,
            ...patch,
            clientId: current.clientId,
            primaryColor: sanitizeColor(patch.primaryColor ?? current.primaryColor, current.primaryColor),
            accentColor: sanitizeColor(patch.accentColor ?? current.accentColor, current.accentColor),
            backgroundStart: sanitizeColor(patch.backgroundStart ?? current.backgroundStart, current.backgroundStart),
            backgroundEnd: sanitizeColor(patch.backgroundEnd ?? current.backgroundEnd, current.backgroundEnd)
        };

        this.store.upsertClientConfig({
            ...next,
            updatedAt: new Date().toISOString()
        });
        return next;
    }
}
