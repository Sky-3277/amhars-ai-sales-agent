import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';

interface KnowledgeItem {
    question: string;
    answer: string;
}

interface KnowledgeSource {
    id?: string;
    type: 'text' | 'file' | 'website';
    content?: string;
    path?: string;
    url?: string;
    crawl?: boolean;
    maxPages?: number;
    includePaths?: string[];
    excludePaths?: string[];
}

interface KnowledgeFile {
    instructions?: string;
    knowledge?: KnowledgeItem[];
    texts?: string[];
    sources?: KnowledgeSource[];
}

interface RagDocument {
    id: string;
    sourceLabel: string;
    text: string;
}

export interface RetrievedChunk {
    id: string;
    sourceLabel: string;
    text: string;
    score: number;
}

interface WebsiteSourceStatus {
    id: string;
    url: string;
    crawled: boolean;
    pagesIndexed: number;
    lastError?: string;
}

function normalizeWhitespace(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}

function tokenize(value: string): string[] {
    const stopWords = new Set([
        'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'for', 'from', 'how', 'i', 'in',
        'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'what', 'when', 'where',
        'who', 'why', 'with', 'you', 'your'
    ]);

    const normalizeToken = (token: string): string => {
        if (token.endsWith('ies') && token.length > 4) {
            return `${token.slice(0, -3)}y`;
        }
        if (token.endsWith('ing') && token.length > 5) {
            return token.slice(0, -3);
        }
        if (token.endsWith('ed') && token.length > 4) {
            return token.slice(0, -2);
        }
        if (token.endsWith('es') && token.length > 4) {
            return token.slice(0, -2);
        }
        if (token.endsWith('s') && token.length > 3) {
            return token.slice(0, -1);
        }
        return token;
    };

    return value
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((token) => token.length > 1 && !stopWords.has(token))
        .map((token) => normalizeToken(token));
}

function chunkText(value: string, maxChars: number = 700): string[] {
    const text = normalizeWhitespace(value);
    if (!text) {
        return [];
    }
    if (text.length <= maxChars) {
        return [text];
    }

    const chunks: string[] = [];
    let index = 0;
    while (index < text.length) {
        const end = Math.min(text.length, index + maxChars);
        chunks.push(text.slice(index, end).trim());
        index += Math.floor(maxChars * 0.75);
    }
    return chunks;
}

interface HttpFetchResult {
    body: string;
    contentType: string;
}

function fetchUrl(targetUrl: string): Promise<HttpFetchResult> {
    const client = targetUrl.startsWith('https') ? https : http;

    return new Promise((resolve, reject) => {
        const request = client.get(targetUrl, { headers: { 'User-Agent': 'RAGBot/1.0' } }, (response) => {
            let body = '';
            response.on('data', (chunk) => {
                body += chunk.toString();
            });
            response.on('end', () => {
                const statusCode = response.statusCode ?? 500;
                if (statusCode < 200 || statusCode >= 300) {
                    reject(new Error(`Failed to fetch ${targetUrl}. Status: ${statusCode}`));
                    return;
                }

                const contentType = String(response.headers['content-type'] ?? '');
                resolve({ body, contentType });
            });
        });

        request.setTimeout(10_000, () => {
            request.destroy(new Error(`Timeout while fetching ${targetUrl}`));
        });
        request.on('error', (error) => reject(error));
    });
}

function htmlToText(html: string): string {
    const withoutScripts = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ');
    return normalizeWhitespace(withoutScripts.replace(/<[^>]*>/g, ' '));
}

function extractLinks(html: string): string[] {
    const links: string[] = [];
    const hrefRegex = /href\s*=\s*["']([^"']+)["']/gi;
    let match: RegExpExecArray | null = hrefRegex.exec(html);

    while (match) {
        links.push(match[1]);
        match = hrefRegex.exec(html);
    }

    return links;
}

function extractSitemapUrls(xml: string): string[] {
    const urls: string[] = [];
    const regex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
    let match: RegExpExecArray | null = regex.exec(xml);
    while (match) {
        urls.push(match[1]);
        match = regex.exec(xml);
    }
    return urls;
}

function isSupportedWebUrl(value: string): boolean {
    return value.startsWith('http://') || value.startsWith('https://');
}

function isLikelyDocument(pathname: string): boolean {
    const blockedExt = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.pdf', '.zip', '.mp4', '.mp3'];
    return !blockedExt.some((ext) => pathname.toLowerCase().endsWith(ext));
}

function shouldIncludePath(pathname: string, includePaths: string[], excludePaths: string[]): boolean {
    if (excludePaths.some((prefix) => pathname.startsWith(prefix))) {
        return false;
    }

    if (includePaths.length === 0) {
        return true;
    }

    return includePaths.some((prefix) => pathname.startsWith(prefix));
}

export class KnowledgeBase {
    private config: KnowledgeFile = {};
    private documents: RagDocument[] = [];
    private pendingWebsiteSources: KnowledgeSource[] = [];
    private websitesResolved: boolean = false;
    private knowledgeFilePath: string | null = null;
    private websiteSourceStatus: Record<string, WebsiteSourceStatus> = {};

    constructor() {
        this.loadKnowledge();
    }

    public reload(): void {
        this.loadKnowledge();
    }

    public getInstructions(): string {
        return this.config.instructions ?? '';
    }

    public getStats(): Record<string, unknown> {
        return {
            documentsIndexed: this.documents.length,
            websiteSources: Object.values(this.websiteSourceStatus)
        };
    }

    public async debugRetrieve(query: string, limit: number = 5): Promise<RetrievedChunk[]> {
        return this.retrieveRelevant(query, limit);
    }

    public async retrieveRelevant(query: string, limit: number = 5): Promise<RetrievedChunk[]> {
        await this.resolveWebsiteSources();

        const qTokens = tokenize(query);
        const qTokenSet = new Set(qTokens);
        if (qTokenSet.size === 0) {
            return [];
        }

        const scored = this.documents
            .map((doc) => {
                const tokens = tokenize(doc.text);
                const tokenSet = new Set(tokens);
                let overlap = 0;
                qTokenSet.forEach((token) => {
                    if (tokenSet.has(token)) {
                        overlap += 1;
                    }
                });

                const baseScore = overlap / Math.max(1, Math.sqrt(qTokenSet.size * tokenSet.size));
                const phraseBoost = doc.text.toLowerCase().includes(query.toLowerCase()) ? 0.35 : 0;

                return {
                    id: doc.id,
                    sourceLabel: doc.sourceLabel,
                    text: doc.text,
                    score: baseScore + phraseBoost,
                    overlap,
                    phraseBoost
                };
            })
            .filter((entry) => entry.phraseBoost > 0 || (entry.overlap >= 1 && entry.score > 0.08))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);

        return scored;
    }

    private loadKnowledge() {
        this.knowledgeFilePath = this.resolveKnowledgeFilePath();
        if (!this.knowledgeFilePath) {
            console.warn('Knowledge file not found; using empty knowledge base.');
            return;
        }

        const data = fs.readFileSync(this.knowledgeFilePath, 'utf-8');
        this.config = JSON.parse(data) as KnowledgeFile;
        this.documents = [];
        this.pendingWebsiteSources = [];
        this.websitesResolved = false;
        this.websiteSourceStatus = {};

        const qaList = this.config.knowledge ?? [];
        qaList.forEach((item, index) => {
            const text = `Question: ${item.question}\nAnswer: ${item.answer}`;
            this.addDocument(`qa-${index + 1}`, 'knowledge.qa', text);
        });

        const textBlocks = this.config.texts ?? [];
        textBlocks.forEach((text, index) => {
            this.addChunkedDocument(`text-${index + 1}`, `knowledge.texts[${index}]`, text);
        });

        const sources = this.config.sources ?? [];
        sources.forEach((source, index) => {
            const sourceId = source.id ?? `source-${index + 1}`;
            if (source.type === 'text' && source.content) {
                this.addChunkedDocument(sourceId, `source:text:${sourceId}`, source.content);
                return;
            }

            if (source.type === 'file' && source.path) {
                this.loadFileSource(sourceId, source.path);
                return;
            }

            if (source.type === 'website' && source.url) {
                this.addDocument(
                    `${sourceId}-site-meta`,
                    `source:website:${source.url}`,
                    `Website source domain is ${new URL(source.url).hostname}. Base URL is ${source.url}.`
                );
                this.websiteSourceStatus[sourceId] = {
                    id: sourceId,
                    url: source.url,
                    crawled: false,
                    pagesIndexed: 0
                };

                if (source.content) {
                    this.addChunkedDocument(sourceId, `source:website:${source.url}`, source.content);
                } else {
                    this.pendingWebsiteSources.push(source);
                }
            }
        });
    }

    private async resolveWebsiteSources(): Promise<void> {
        if (this.websitesResolved || this.pendingWebsiteSources.length === 0) {
            this.websitesResolved = true;
            return;
        }

        const sources = [...this.pendingWebsiteSources];
        this.pendingWebsiteSources = [];

        for (let index = 0; index < sources.length; index += 1) {
            const source = sources[index];
            if (!source.url) {
                continue;
            }

            const sourceId = source.id ?? `website-${index + 1}`;
            try {
                if (source.crawl) {
                    await this.crawlWebsiteSource(sourceId, source);
                } else {
                    const result = await fetchUrl(source.url);
                    const content = result.contentType.includes('text/html') ? htmlToText(result.body) : normalizeWhitespace(result.body);
                    this.addChunkedDocument(sourceId, `source:website:${source.url}`, content);
                    this.websiteSourceStatus[sourceId] = {
                        ...this.websiteSourceStatus[sourceId],
                        crawled: true,
                        pagesIndexed: (this.websiteSourceStatus[sourceId]?.pagesIndexed ?? 0) + 1
                    };
                }
            } catch (error) {
                this.websiteSourceStatus[sourceId] = {
                    ...this.websiteSourceStatus[sourceId],
                    lastError: (error as Error).message
                };
                console.warn(`Unable to fetch website source ${source.url}: ${(error as Error).message}`);
            }
        }

        this.websitesResolved = true;
    }

    private async crawlWebsiteSource(sourceId: string, source: KnowledgeSource): Promise<void> {
        if (!source.url) {
            return;
        }

        const startUrl = new URL(source.url);
        const maxPages = Math.max(1, source.maxPages ?? 20);
        const includePaths = source.includePaths ?? [];
        const excludePaths = source.excludePaths ?? [];

        const queue: string[] = [startUrl.toString()];
        const visited = new Set<string>();

        const sitemapCandidates = [
            `${startUrl.origin}/sitemap.xml`,
            `${startUrl.origin}/sitemap_index.xml`,
            `${startUrl.origin}/wp-sitemap.xml`
        ];
        for (const sitemapUrl of sitemapCandidates) {
            try {
                const sitemap = await fetchUrl(sitemapUrl);
                const sitemapLinks = extractSitemapUrls(sitemap.body);
                for (const link of sitemapLinks) {
                    if (queue.length >= maxPages) {
                        break;
                    }
                    let parsed: URL;
                    try {
                        parsed = new URL(link);
                    } catch {
                        continue;
                    }
                    if (parsed.hostname !== startUrl.hostname) {
                        continue;
                    }
                    if (!isLikelyDocument(parsed.pathname)) {
                        continue;
                    }
                    if (!shouldIncludePath(parsed.pathname, includePaths, excludePaths)) {
                        continue;
                    }
                    const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') || parsed.origin;
                    if (!queue.includes(normalized)) {
                        queue.push(normalized);
                    }
                }
            } catch (_error) {
                // Ignore missing sitemap candidates.
            }
        }

        while (queue.length > 0 && visited.size < maxPages) {
            const current = queue.shift();
            if (!current || visited.has(current)) {
                continue;
            }
            visited.add(current);

            try {
                const result = await fetchUrl(current);
                const isHtml = result.contentType.includes('text/html');
                const pageText = isHtml ? htmlToText(result.body) : normalizeWhitespace(result.body);
                this.addChunkedDocument(`${sourceId}-${visited.size}`, `source:website:${current}`, pageText);
                this.websiteSourceStatus[sourceId] = {
                    ...this.websiteSourceStatus[sourceId],
                    crawled: true,
                    pagesIndexed: visited.size
                };

                if (!isHtml) {
                    continue;
                }

                const links = extractLinks(result.body);
                for (const rawLink of links) {
                    if (queue.length + visited.size >= maxPages) {
                        break;
                    }
                    if (!rawLink || rawLink.startsWith('#') || rawLink.startsWith('mailto:') || rawLink.startsWith('tel:')) {
                        continue;
                    }

                    let resolved: URL;
                    try {
                        resolved = new URL(rawLink, current);
                    } catch {
                        continue;
                    }

                    if (!isSupportedWebUrl(resolved.toString())) {
                        continue;
                    }
                    if (resolved.hostname !== startUrl.hostname) {
                        continue;
                    }
                    if (!isLikelyDocument(resolved.pathname)) {
                        continue;
                    }
                    if (!shouldIncludePath(resolved.pathname, includePaths, excludePaths)) {
                        continue;
                    }

                    const normalizedUrl = `${resolved.origin}${resolved.pathname}`.replace(/\/+$/, '') || resolved.origin;
                    if (!visited.has(normalizedUrl) && !queue.includes(normalizedUrl)) {
                        queue.push(normalizedUrl);
                    }
                }
            } catch (error) {
                this.websiteSourceStatus[sourceId] = {
                    ...this.websiteSourceStatus[sourceId],
                    lastError: (error as Error).message
                };
                console.warn(`Unable to crawl page ${current}: ${(error as Error).message}`);
            }
        }
    }

    private loadFileSource(sourceId: string, sourcePath: string): void {
        if (!this.knowledgeFilePath) {
            return;
        }

        const baseDir = path.dirname(this.knowledgeFilePath);
        const resolvedPath = path.isAbsolute(sourcePath) ? sourcePath : path.resolve(baseDir, sourcePath);
        if (!fs.existsSync(resolvedPath)) {
            console.warn(`Knowledge file source not found: ${resolvedPath}`);
            return;
        }

        const extension = path.extname(resolvedPath).toLowerCase();
        const raw = fs.readFileSync(resolvedPath, 'utf-8');
        const content = extension === '.json' ? JSON.stringify(JSON.parse(raw), null, 2) : raw;
        this.addChunkedDocument(sourceId, `source:file:${resolvedPath}`, content);
    }

    private addDocument(id: string, sourceLabel: string, text: string): void {
        const normalized = normalizeWhitespace(text);
        if (!normalized) {
            return;
        }
        this.documents.push({ id, sourceLabel, text: normalized });
    }

    private addChunkedDocument(id: string, sourceLabel: string, text: string): void {
        const chunks = chunkText(text);
        chunks.forEach((chunk, index) => {
            this.addDocument(`${id}-chunk-${index + 1}`, sourceLabel, chunk);
        });
    }

    private resolveKnowledgeFilePath(): string | null {
        const candidates = [
            path.join(__dirname, 'knowledge.json'),
            path.join(process.cwd(), 'src', 'knowledge', 'knowledge.json'),
            path.join(process.cwd(), 'out', 'knowledge', 'knowledge.json')
        ];

        for (const candidate of candidates) {
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }

        return null;
    }
}
