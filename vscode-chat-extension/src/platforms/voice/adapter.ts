import { AgentEngine } from '../../core/agentEngine';

export interface VoiceTurn {
    sessionId: string;
    transcript: string;
}

function normalizeTranscript(transcript: string): string {
    return transcript.trim();
}

export async function handleVoiceTranscript(engine: AgentEngine, turn: VoiceTurn): Promise<string> {
    const text = normalizeTranscript(turn.transcript);
    return engine.reply(text);
}

// Placeholder for future TTS provider integration.
export function textToSpeechPlaceholder(text: string): Buffer {
    return Buffer.from(text, 'utf-8');
}
