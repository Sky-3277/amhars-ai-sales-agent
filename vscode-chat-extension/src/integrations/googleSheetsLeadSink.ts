import * as crypto from 'crypto';
import * as fs from 'fs';
import * as https from 'https';
import { loadEnvFromFile } from '../config/env';

interface GoogleOAuthTokenResponse {
    access_token?: string;
}

interface SpreadsheetMetadataResponse {
    sheets?: Array<{
        properties?: {
            title?: string;
        };
    }>;
}

interface LeadRecord {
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
    conversation?: Array<{ role: string; content: string }>;
}

function base64UrlEncode(input: Buffer | string): string {
    const raw = (input instanceof Buffer ? input : Buffer.from(input)).toString('base64');
    return raw.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function httpRequest(
    method: 'GET' | 'POST',
    targetUrl: string,
    headers: Record<string, string>,
    body?: string
): Promise<string> {
    return new Promise((resolve, reject) => {
        const req = https.request(targetUrl, { method, headers }, (res) => {
            let data = '';
            res.on('data', (chunk) => {
                data += chunk.toString();
            });
            res.on('end', () => {
                const statusCode = res.statusCode ?? 500;
                if (statusCode >= 200 && statusCode < 300) {
                    resolve(data);
                    return;
                }
                reject(new Error(`HTTP ${statusCode}: ${data}`));
            });
        });

        req.on('error', (error) => reject(error));
        if (body) {
            req.write(body);
        }
        req.end();
    });
}

export class GoogleSheetsLeadSink {
    private enabled: boolean;
    private spreadsheetId: string;
    private sheetName: string;
    private serviceAccountEmail: string;
    private privateKey: string;
    private lastError: string | null = null;
    private lastSyncAt: string | null = null;

    constructor() {
        loadEnvFromFile();
        this.enabled = (process.env.GOOGLE_SHEETS_ENABLED ?? '').toLowerCase() === 'true';
        this.spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID ?? '';
        this.sheetName = process.env.GOOGLE_SHEETS_SHEET_NAME ?? 'Leads';
        this.serviceAccountEmail = '';
        this.privateKey = '';
        this.loadCredentials();
    }

    public isConfigured(): boolean {
        if (!this.enabled) {
            return false;
        }

        return Boolean(this.spreadsheetId && this.sheetName && this.serviceAccountEmail && this.privateKey);
    }

    public getStatus(): Record<string, unknown> {
        return {
            enabled: this.enabled,
            configured: this.isConfigured(),
            spreadsheetIdSet: Boolean(this.spreadsheetId),
            sheetName: this.sheetName,
            serviceAccountEmailSet: Boolean(this.serviceAccountEmail),
            privateKeySet: Boolean(this.privateKey),
            lastSyncAt: this.lastSyncAt,
            lastError: this.lastError
        };
    }

    public async appendLead(lead: LeadRecord): Promise<boolean> {
        if (!this.isConfigured()) {
            this.lastError = 'Google Sheets is not fully configured.';
            return false;
        }

        try {
            const accessToken = await this.getAccessToken();
            await this.ensureSheetExists(accessToken);
            const range = encodeURIComponent(`'${this.sheetName}'!A1`);
            const targetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${this.spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED`;

            const row = [
                lead.createdAt,
                lead.userId,
                lead.name ?? '',
                lead.email ?? '',
                lead.phone ?? '',
                lead.company ?? '',
                lead.serviceNeed ?? '',
                lead.budget ?? '',
                lead.timeline ?? '',
                lead.intent ?? '',
                lead.nextBestAction ?? '',
                lead.summary ?? '',
                (lead.conversation ?? []).map((item) => `${item.role}: ${item.content}`).join(' | ')
            ];

            const body = JSON.stringify({ values: [row] });
            await httpRequest(
                'POST',
                targetUrl,
                {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body).toString()
                },
                body
            );
            this.lastSyncAt = new Date().toISOString();
            this.lastError = null;
            return true;
        } catch (error) {
            this.lastError = (error as Error).message;
            return false;
        }
    }

    private loadCredentials(): void {
        const jsonPath = process.env.GOOGLE_SERVICE_ACCOUNT_JSON_PATH ?? '';
        if (jsonPath && fs.existsSync(jsonPath)) {
            try {
                const raw = fs.readFileSync(jsonPath, 'utf-8');
                const parsed = JSON.parse(raw) as { client_email?: string; private_key?: string };
                this.serviceAccountEmail = parsed.client_email ?? '';
                this.privateKey = parsed.private_key ?? '';
                return;
            } catch (error) {
                this.lastError = `Failed to parse GOOGLE_SERVICE_ACCOUNT_JSON_PATH: ${(error as Error).message}`;
            }
        }

        this.serviceAccountEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ?? '';
        this.privateKey = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY ?? '').replace(/\\n/g, '\n');
    }

    private async getAccessToken(): Promise<string> {
        const now = Math.floor(Date.now() / 1000);
        const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
        const payload = base64UrlEncode(
            JSON.stringify({
                iss: this.serviceAccountEmail,
                scope: 'https://www.googleapis.com/auth/spreadsheets',
                aud: 'https://oauth2.googleapis.com/token',
                exp: now + 3600,
                iat: now
            })
        );

        const unsigned = `${header}.${payload}`;
        const signer = crypto.createSign('RSA-SHA256');
        signer.update(unsigned);
        signer.end();
        const signature = base64UrlEncode(signer.sign(this.privateKey));
        const assertion = `${unsigned}.${signature}`;

        const formBody =
            `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}` +
            `&assertion=${encodeURIComponent(assertion)}`;

        const raw = await httpRequest(
            'POST',
            'https://oauth2.googleapis.com/token',
            {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(formBody).toString()
            },
            formBody
        );

        const parsed = JSON.parse(raw) as GoogleOAuthTokenResponse;
        if (!parsed.access_token) {
            throw new Error('Google OAuth token response did not include access_token.');
        }
        return parsed.access_token;
    }

    private async ensureSheetExists(accessToken: string): Promise<void> {
        const metadataUrl = `https://sheets.googleapis.com/v4/spreadsheets/${this.spreadsheetId}?fields=sheets.properties.title`;
        const metadataRaw = await httpRequest(
            'GET',
            metadataUrl,
            {
                Authorization: `Bearer ${accessToken}`
            }
        );
        const metadata = JSON.parse(metadataRaw) as SpreadsheetMetadataResponse;
        const titles = (metadata.sheets ?? [])
            .map((sheet) => sheet.properties?.title ?? '')
            .filter((title) => title.length > 0);

        if (titles.includes(this.sheetName)) {
            return;
        }

        const body = JSON.stringify({
            requests: [
                {
                    addSheet: {
                        properties: {
                            title: this.sheetName
                        }
                    }
                }
            ]
        });

        await httpRequest(
            'POST',
            `https://sheets.googleapis.com/v4/spreadsheets/${this.spreadsheetId}:batchUpdate`,
            {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body).toString()
            },
            body
        );
    }
}
