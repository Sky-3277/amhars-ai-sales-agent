import { AgentEngine } from '../../core/agentEngine';

export interface WhatsAppIncomingMessage {
    from: string;
    body: string;
}

export interface WhatsAppOutgoingMessage {
    to: string;
    body: string;
}

// This adapter contains channel mapping only; transport (Twilio/Meta API) can call it.
export async function handleWhatsAppTextMessage(
    engine: AgentEngine,
    incoming: WhatsAppIncomingMessage
): Promise<WhatsAppOutgoingMessage> {
    const body = await engine.reply(incoming.body);
    return {
        to: incoming.from,
        body
    };
}
