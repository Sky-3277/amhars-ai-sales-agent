export class RateLimiter {
    private maxRequests: number;
    private windowMs: number;
    private bucket: Map<string, { count: number; resetAt: number }> = new Map();

    constructor(maxRequests: number, windowMs: number) {
        this.maxRequests = maxRequests;
        this.windowMs = windowMs;
    }

    public check(key: string): { allowed: boolean; remaining: number; resetAt: number } {
        const now = Date.now();
        const current = this.bucket.get(key);

        if (!current || now > current.resetAt) {
            const resetAt = now + this.windowMs;
            this.bucket.set(key, { count: 1, resetAt });
            return {
                allowed: true,
                remaining: this.maxRequests - 1,
                resetAt
            };
        }

        current.count += 1;
        const remaining = Math.max(0, this.maxRequests - current.count);
        return {
            allowed: current.count <= this.maxRequests,
            remaining,
            resetAt: current.resetAt
        };
    }
}
