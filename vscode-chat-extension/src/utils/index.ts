export function logMessage(message: string): void {
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}] ${message}`);
}

export function formatResponse(response: string): string {
    return response.trim();
}
