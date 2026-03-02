import * as fs from 'fs';
import * as path from 'path';

let loaded = false;

function parseEnvLine(line: string): [string, string] | null {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
        return null;
    }

    const separatorIndex = trimmed.indexOf('=');
    if (separatorIndex <= 0) {
        return null;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\''))) {
        value = value.slice(1, -1);
    }

    return [key, value];
}

function loadFile(filePath: string): void {
    if (!fs.existsSync(filePath)) {
        return;
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');
    lines.forEach((line) => {
        const parsed = parseEnvLine(line);
        if (!parsed) {
            return;
        }
        const [key, value] = parsed;
        if (!process.env[key]) {
            process.env[key] = value;
        }
    });
}

export function loadEnvFromFile(): void {
    if (loaded) {
        return;
    }

    const candidates = [
        path.join(process.cwd(), '.env.local'),
        path.join(process.cwd(), '.env')
    ];

    candidates.forEach((candidate) => loadFile(candidate));
    loaded = true;
}
