import * as fs from 'fs';
import * as path from 'path';

export class PersonaManager {
    private persona: Record<string, unknown> = {};

    constructor() {
        this.loadPersona();
    }

    public reload(): void {
        this.loadPersona();
    }

    private loadPersona() {
        const personaPath = this.resolvePersonaFilePath();
        if (personaPath) {
            const data = fs.readFileSync(personaPath, 'utf-8');
            this.persona = JSON.parse(data);
        } else {
            console.warn('Persona file not found; using default persona.');
            this.persona = {};
        }
    }

    private resolvePersonaFilePath(): string | null {
        const candidates = [
            path.join(__dirname, 'persona.json'),
            path.join(process.cwd(), 'src', 'persona', 'persona.json'),
            path.join(process.cwd(), 'out', 'persona', 'persona.json')
        ];

        for (const candidate of candidates) {
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }

        return null;
    }

    public getPersona(): Record<string, unknown> {
        return this.persona;
    }
}
