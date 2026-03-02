export interface Message {
    userId: string;
    content: string;
    timestamp: Date;
}

export interface Response {
    botId: string;
    content: string;
    timestamp: Date;
}