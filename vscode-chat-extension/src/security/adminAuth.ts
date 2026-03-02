import * as http from 'http';
import { loadEnvFromFile } from '../config/env';

export class AdminAuth {
    private token: string;

    constructor() {
        loadEnvFromFile();
        this.token = process.env.ADMIN_API_TOKEN ?? '';
    }

    public isEnabled(): boolean {
        return this.token.trim().length > 0;
    }

    public isAuthorized(req: http.IncomingMessage): boolean {
        if (!this.isEnabled()) {
            return true;
        }

        const authHeader = String(req.headers.authorization ?? '');
        if (authHeader.startsWith('Bearer ')) {
            return authHeader.slice('Bearer '.length).trim() === this.token;
        }

        const tokenHeader = String(req.headers['x-admin-token'] ?? '');
        return tokenHeader.trim() === this.token;
    }
}
