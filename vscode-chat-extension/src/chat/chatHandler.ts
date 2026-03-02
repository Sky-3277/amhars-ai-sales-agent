import { AgentEngine } from '../core/agentEngine';

export class ChatHandler {
    private engine: AgentEngine;

    constructor() {
        this.engine = new AgentEngine();
    }

    public async handleMessage(message: string): Promise<string> {
        return this.engine.reply(message);
    }
}
