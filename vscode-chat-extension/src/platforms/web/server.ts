import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { AgentEngine } from '../../core/agentEngine';
import { LeadManager } from '../../leads/leadManager';
import { GoogleSheetsLeadSink } from '../../integrations/googleSheetsLeadSink';
import { ChatLogger, ChatLogEvent } from '../../logging/chatLogger';
import { SQLiteStore } from '../../storage/sqliteStore';
import { ClientConfig, ClientConfigManager } from '../../client/clientConfigManager';
import { RateLimiter } from '../../security/rateLimiter';
import { AdminAuth } from '../../security/adminAuth';
import { loadEnvFromFile } from '../../config/env';

interface ChatRequestBody {
    message?: string;
    userId?: string;
    clientId?: string;
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: Record<string, unknown>): void {
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(payload));
}

function sendHtml(res: http.ServerResponse, statusCode: number, html: string): void {
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(html);
}

function sendJs(res: http.ServerResponse, statusCode: number, script: string): void {
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.end(script);
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function parseBoolean(value: string | null, fallback: boolean): boolean {
    if (value === null) {
        return fallback;
    }
    return value.toLowerCase() === 'true' || value === '1';
}

async function parseJsonBody<T>(req: http.IncomingMessage): Promise<T> {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', (chunk) => {
            body += chunk.toString();
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(body) as T);
            } catch (error) {
                reject(error);
            }
        });
        req.on('error', (error) => reject(error));
    });
}

function questionForMissingField(field: string): string {
    const prompts: Record<string, string> = {
        name: 'Could you share your full name?',
        email: 'What is the best email to send details and proposal?',
        phone: 'What is your phone number for a quick follow-up?',
        serviceNeed: 'What service are you looking for right now?',
        budget: 'What budget range are you planning for this project?',
        timeline: 'What timeline are you targeting for launch?'
    };
    return prompts[field] ?? prompts.serviceNeed;
}

function replyMentionsNeededField(reply: string, missingFields: string[]): boolean {
    const lowered = reply.toLowerCase();
    const keywords: Record<string, string[]> = {
        name: ['name'],
        email: ['email'],
        phone: ['phone', 'number', 'call'],
        serviceNeed: ['service', 'looking for', 'need', 'project'],
        budget: ['budget', 'price', 'cost'],
        timeline: ['timeline', 'when', 'deadline', 'launch']
    };

    return missingFields.some((field) => (keywords[field] ?? []).some((keyword) => lowered.includes(keyword)));
}

function buildFallbackSummary(lead: Record<string, unknown>): string {
    const need = typeof lead.serviceNeed === 'string' ? lead.serviceNeed : 'a project';
    const budget = typeof lead.budget === 'string' ? lead.budget : 'not shared';
    const timeline = typeof lead.timeline === 'string' ? lead.timeline : 'not shared';
    return `Lead needs ${need}, budget ${budget}, timeline ${timeline}.`;
}

function sanitizeAcknowledgement(reply: string, capturedFields: string[]): string {
    if (capturedFields.length === 0) {
        return reply;
    }

    let normalized = reply.replace(/\bagain\b/gi, '').replace(/\s{2,}/g, ' ');
    normalized = normalized.replace(/\s+([,.!?])/g, '$1');
    return normalized.trim();
}

function hasQualificationFieldChange(changedFields: string[]): boolean {
    const qualifying = new Set(['name', 'email', 'phone', 'company', 'serviceNeed', 'budget', 'timeline']);
    return changedFields.some((field) => qualifying.has(field));
}

function getRemoteAddress(req: http.IncomingMessage): string {
    return req.socket.remoteAddress ?? 'unknown';
}

function resolveWritablePath(relativeFromSrc: string): string {
    const srcPath = path.join(process.cwd(), 'src', relativeFromSrc);
    if (fs.existsSync(srcPath)) {
        return srcPath;
    }
    return srcPath;
}

function readJsonFile(relativeFromSrc: string): Record<string, unknown> {
    const filePath = resolveWritablePath(relativeFromSrc);
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as Record<string, unknown>;
}

function writeJsonFile(relativeFromSrc: string, payload: Record<string, unknown>): void {
    const filePath = resolveWritablePath(relativeFromSrc);
    fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
}

function getAdminPageHtml(): string {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Bot Admin</title>
  <style>
    :root {
      --ink: #12202a;
      --ink-soft: #526170;
      --surface: #ffffff;
      --surface-soft: #f6f9fb;
      --line: #d5dde6;
      --line-strong: #b7c4d1;
      --brand: #16607a;
      --brand-strong: #0e4256;
      --success: #0b8f66;
      --danger: #b4233f;
      --shadow: 0 16px 36px rgba(16, 34, 46, 0.10);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: var(--ink);
      font-family: "Sora", "Avenir Next", "Segoe UI", sans-serif;
      background:
        radial-gradient(1000px 420px at 5% -10%, #d9edf7 0%, transparent 55%),
        radial-gradient(900px 460px at 95% 0%, #fdecd8 0%, transparent 50%),
        linear-gradient(180deg, #f3f7fa 0%, #eef4f8 100%);
    }
    .wrap { max-width: 1240px; margin: 0 auto; padding: 30px 22px 28px; }
    .topbar { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 18px; }
    h1 { margin: 0; font-size: clamp(1.7rem, 2.2vw, 2.2rem); letter-spacing: 0.2px; }
    .subtitle {
      margin-top: 8px; color: var(--ink-soft); max-width: 760px; line-height: 1.45;
      font-size: 0.98rem;
    }
    .pill {
      border: 1px solid #c7d4df;
      color: #1b4f65;
      background: #edf6fb;
      border-radius: 999px;
      padding: 7px 12px;
      font-size: 0.8rem;
      white-space: nowrap;
    }
    .panel {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 16px;
      box-shadow: var(--shadow);
      padding: 16px;
    }
    .token-row {
      display: grid;
      grid-template-columns: 1fr auto auto;
      gap: 10px;
      align-items: end;
    }
    .grid {
      margin-top: 14px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 14px;
      box-shadow: 0 8px 18px rgba(17, 35, 50, 0.06);
    }
    .card h3 {
      margin: 0 0 10px;
      font-size: 1.15rem;
      letter-spacing: .15px;
    }
    .card p.helper {
      margin: 0 0 12px;
      color: var(--ink-soft);
      font-size: 0.88rem;
      line-height: 1.45;
    }
    .field {
      margin-bottom: 10px;
    }
    .field label {
      display: block;
      margin: 0 0 6px;
      font-size: 0.82rem;
      color: #40505f;
      font-weight: 600;
      letter-spacing: .2px;
      text-transform: uppercase;
    }
    input, textarea {
      width: 100%;
      border: 1px solid var(--line-strong);
      border-radius: 10px;
      background: #fff;
      color: var(--ink);
      font: inherit;
      transition: border-color .15s ease, box-shadow .15s ease;
    }
    input {
      height: 44px;
      padding: 10px 12px;
    }
    textarea {
      min-height: 290px;
      padding: 12px 13px;
      font-family: "JetBrains Mono", "SFMono-Regular", Menlo, monospace;
      font-size: 0.86rem;
      line-height: 1.45;
      resize: vertical;
      background: var(--surface-soft);
    }
    input:focus, textarea:focus {
      outline: none;
      border-color: #6aaec8;
      box-shadow: 0 0 0 3px rgba(42, 133, 170, 0.16);
    }
    .actions {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
    }
    button {
      border: 0;
      border-radius: 10px;
      height: 42px;
      padding: 0 14px;
      font: inherit;
      font-weight: 700;
      cursor: pointer;
      letter-spacing: .15px;
    }
    .btn-primary {
      background: linear-gradient(135deg, var(--brand), var(--brand-strong));
      color: #fff;
    }
    .btn-ghost {
      border: 1px solid var(--line-strong);
      background: #fff;
      color: var(--ink);
    }
    .btn-primary:hover { filter: brightness(1.04); }
    .btn-ghost:hover { background: #f5f8fb; }
    .status {
      margin-top: 14px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: #f6fafc;
      color: #173140;
      min-height: 44px;
      padding: 11px 12px;
      white-space: pre-wrap;
      line-height: 1.45;
    }
    .status.success {
      border-color: #c4ecd9;
      background: #ecf9f3;
      color: #0f5f43;
    }
    .status.error {
      border-color: #f1c4ce;
      background: #fff0f3;
      color: #84263b;
    }
    @media (max-width: 980px) {
      .grid { grid-template-columns: 1fr; }
      .token-row { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main class="wrap">
    <div class="topbar">
      <div>
        <h1>Bot Admin Console</h1>
        <p class="subtitle">
          Manage client theme, persona, and knowledge without redeploying.
          This page stores your admin token in browser localStorage and uses it as the <code>x-admin-token</code> header.
        </p>
      </div>
      <span class="pill">Live Config Panel</span>
    </div>

    <section class="panel">
      <div class="token-row">
        <div class="field" style="margin:0;">
          <label for="token">Admin Token</label>
          <input id="token" placeholder="Enter admin token" />
        </div>
        <button id="saveToken" class="btn-ghost">Save Token</button>
        <button id="loadAll" class="btn-primary">Load Current Config</button>
      </div>
    </section>

    <div class="grid">
      <section class="card">
        <h3>Client Theme</h3>
        <p class="helper">Controls widget branding, colors and launcher icon.</p>

        <div class="field">
          <label for="brandName">Brand Name</label>
          <input id="brandName" placeholder="AMHARS" />
        </div>
        <div class="field">
          <label for="botDisplayName">Bot Display Name</label>
          <input id="botDisplayName" placeholder="AMHARS Sales Assistant" />
        </div>
        <div class="field">
          <label for="primaryColor">Primary Color</label>
          <input id="primaryColor" placeholder="#1f6f8b" />
        </div>
        <div class="field">
          <label for="accentColor">Accent Color</label>
          <input id="accentColor" placeholder="#153e4e" />
        </div>
        <div class="field">
          <label for="backgroundStart">Background Start</label>
          <input id="backgroundStart" placeholder="#f2efe7" />
        </div>
        <div class="field">
          <label for="backgroundEnd">Background End</label>
          <input id="backgroundEnd" placeholder="#eceff1" />
        </div>
        <div class="field">
          <label for="botIcon">Bot Icon</label>
          <input id="botIcon" placeholder="Emoji, image URL, or /path/to/icon.gif" />
        </div>

        <div class="actions">
          <button id="saveTheme" class="btn-primary">Save Theme</button>
        </div>
      </section>

      <section class="card">
        <h3>Persona JSON</h3>
        <p class="helper">Defines voice, behavior and sales tone used by the assistant.</p>
        <textarea id="personaJson"></textarea>
        <div class="actions" style="margin-top:10px;">
          <button id="savePersona" class="btn-primary">Save Persona</button>
        </div>
      </section>
    </div>

    <section class="card" style="margin-top:14px;">
      <h3>Knowledge JSON</h3>
      <p class="helper">Source-of-truth for instructions, Q/A, text blocks, file/website sources.</p>
      <textarea id="knowledgeJson" style="min-height: 360px;"></textarea>
      <div class="actions" style="margin-top:10px;">
        <button id="saveKnowledge" class="btn-primary">Save Knowledge</button>
      </div>
    </section>

    <div class="status" id="status">Ready.</div>
  </main>
  <script>
    const status = document.getElementById('status');
    const tokenInput = document.getElementById('token');
    tokenInput.value = localStorage.getItem('adminToken') || '';

    function headers() {
      return {
        'Content-Type': 'application/json',
        'x-admin-token': localStorage.getItem('adminToken') || ''
      };
    }
    function log(message, kind) {
      status.textContent = message;
      status.classList.remove('success', 'error');
      if (kind === 'success') status.classList.add('success');
      if (kind === 'error') status.classList.add('error');
    }

    async function loadAll() {
      const res = await fetch('/admin/config', { headers: headers() });
      if (!res.ok) { log('Load failed: ' + await res.text(), 'error'); return; }
      const data = await res.json();
      const c = data.clientConfig;
      document.getElementById('brandName').value = c.brandName || '';
      document.getElementById('botDisplayName').value = c.botDisplayName || '';
      document.getElementById('primaryColor').value = c.primaryColor || '';
      document.getElementById('accentColor').value = c.accentColor || '';
      document.getElementById('backgroundStart').value = c.backgroundStart || '';
      document.getElementById('backgroundEnd').value = c.backgroundEnd || '';
      document.getElementById('botIcon').value = c.botIcon || '';
      document.getElementById('personaJson').value = JSON.stringify(data.persona, null, 2);
      document.getElementById('knowledgeJson').value = JSON.stringify(data.knowledge, null, 2);
      log('Loaded current config.', 'success');
    }

    document.getElementById('saveToken').onclick = () => {
      localStorage.setItem('adminToken', tokenInput.value.trim());
      log('Token saved in browser localStorage.', 'success');
    };

    document.getElementById('loadAll').onclick = loadAll;

    document.getElementById('saveTheme').onclick = async () => {
      const payload = {
        brandName: document.getElementById('brandName').value,
        botDisplayName: document.getElementById('botDisplayName').value,
        primaryColor: document.getElementById('primaryColor').value,
        accentColor: document.getElementById('accentColor').value,
        backgroundStart: document.getElementById('backgroundStart').value,
        backgroundEnd: document.getElementById('backgroundEnd').value,
        botIcon: document.getElementById('botIcon').value
      };
      const res = await fetch('/admin/theme', { method: 'PUT', headers: headers(), body: JSON.stringify(payload) });
      log(res.ok ? 'Theme updated.' : 'Theme update failed: ' + await res.text(), res.ok ? 'success' : 'error');
    };

    document.getElementById('savePersona').onclick = async () => {
      try {
        const payload = JSON.parse(document.getElementById('personaJson').value);
        const res = await fetch('/admin/persona', { method: 'PUT', headers: headers(), body: JSON.stringify(payload) });
        log(res.ok ? 'Persona updated.' : 'Persona update failed: ' + await res.text(), res.ok ? 'success' : 'error');
      } catch (e) {
        log('Invalid persona JSON.', 'error');
      }
    };

    document.getElementById('saveKnowledge').onclick = async () => {
      try {
        const payload = JSON.parse(document.getElementById('knowledgeJson').value);
        const res = await fetch('/admin/knowledge', { method: 'PUT', headers: headers(), body: JSON.stringify(payload) });
        log(res.ok ? 'Knowledge updated.' : 'Knowledge update failed: ' + await res.text(), res.ok ? 'success' : 'error');
      } catch (e) {
        log('Invalid knowledge JSON.', 'error');
      }
    };

    if (tokenInput.value.trim()) {
      loadAll();
    }
  </script>
</body>
</html>`;
}

function getWidgetHtml(config: ClientConfig, options: { embedMode: boolean; clientId: string }): string {
    const brandName = escapeHtml(config.brandName);
    const botName = escapeHtml(config.botDisplayName);
    const botIcon = escapeHtml(config.botIcon);
    const primary = escapeHtml(config.primaryColor);
    const accent = escapeHtml(config.accentColor);
    const bgStart = escapeHtml(config.backgroundStart);
    const bgEnd = escapeHtml(config.backgroundEnd);
    const hideHeroCss = options.embedMode ? '.hero{display:none;}' : '';
    const embedCss = options.embedMode
        ? `
    body {
      background: transparent !important;
      min-height: 0 !important;
      overflow: hidden !important;
    }
    body.embed-mode .chat-toggle {
      right: 0 !important;
      bottom: 0 !important;
      width: 100% !important;
      height: 100% !important;
      border-radius: 999px;
    }
    body.embed-mode .chat-panel {
      right: 0 !important;
      bottom: 0 !important;
      width: 100% !important;
      height: 100% !important;
      border-radius: 18px;
    }
    `
        : '';

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${brandName} Assistant</title>
  <style>
    :root {
      --surface: #ffffff;
      --ink: #1f2428;
      --muted: #5a6670;
      --accent: ${primary};
      --accent-strong: ${accent};
      --accent-soft: #d8eef6;
      --border: #d9ddd8;
      --bg-start: ${bgStart};
      --bg-end: ${bgEnd};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: "Avenir Next", "Segoe UI", sans-serif;
      background:
        radial-gradient(circle at 8% 10%, #fef9ed 0%, transparent 40%),
        radial-gradient(circle at 90% 20%, #d9edf6 0%, transparent 35%),
        linear-gradient(135deg, var(--bg-start), var(--bg-end));
      color: var(--ink);
    }
    .hero { max-width: 980px; margin: 0 auto; padding: 64px 24px 120px; }
    .hero h1 { margin: 0 0 12px; font-size: clamp(1.7rem, 3.2vw, 3rem); letter-spacing: .2px; }
    .hero p { margin: 0; color: var(--muted); max-width: 620px; line-height: 1.6; }
    ${hideHeroCss}
    ${embedCss}
    .chat-toggle {
      position: fixed; right: 20px; bottom: 20px; width: 64px; height: 64px;
      border: 0; border-radius: 999px; background: var(--accent); color: #fff;
      cursor: pointer; box-shadow: 0 14px 32px rgba(31,111,139,.36); font-size: 26px;
      display: inline-flex; align-items: center; justify-content: center; overflow: hidden;
      padding: 0;
    }
    .chat-toggle.has-image { background: transparent; }
    .chat-toggle .toggle-image {
      width: 100%; height: 100%; object-fit: cover; border-radius: 999px; display: block;
    }
    .chat-panel {
      position: fixed; right: 20px; bottom: 96px; width: min(380px, calc(100vw - 24px));
      height: min(560px, calc(100vh - 126px)); border-radius: 18px; border: 1px solid var(--border);
      background: var(--surface); box-shadow: 0 28px 58px rgba(20,29,38,.22); display: none; overflow: hidden;
    }
    .chat-panel.open { display: grid; grid-template-rows: auto 1fr auto; }
    .chat-head {
      padding: 14px 16px; border-bottom: 1px solid var(--border);
      display: flex; justify-content: space-between; align-items: center;
      background: linear-gradient(120deg, #fff, #f2f8fb);
    }
    .chat-head strong { font-size: .95rem; }
    .head-close { border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 20px; line-height: 1; }
    .chat-body {
      padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px;
      background: linear-gradient(180deg, #f8faf9 0%, #fefefe 100%);
    }
    .msg {
      max-width: 84%; padding: 10px 12px; border-radius: 14px; line-height: 1.35;
      font-size: .94rem; white-space: pre-wrap; word-wrap: break-word;
    }
    .msg.user { align-self: flex-end; background: var(--accent); color: #fff; border-bottom-right-radius: 6px; }
    .msg.bot { align-self: flex-start; background: var(--accent-soft); color: #0c2732; border-bottom-left-radius: 6px; }
    .chat-form { border-top: 1px solid var(--border); padding: 10px; display: grid; grid-template-columns: 1fr auto; gap: 8px; background: #fff; }
    .chat-input {
      width: 100%; border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px;
      font: inherit; outline: none;
    }
    .chat-input:focus { border-color: #9bc9d8; box-shadow: 0 0 0 2px #ebf6fa; }
    .chat-send {
      border: 0; border-radius: 12px; padding: 0 16px; background: var(--accent-strong);
      color: #fff; font-weight: 600; cursor: pointer;
    }
  </style>
</head>
<body>
  <main class="hero">
    <h1>${brandName}</h1>
    <p>Chat with our assistant for pricing, timelines and project qualification.</p>
  </main>
  <button id="chatToggle" class="chat-toggle" aria-label="Open chat">${botIcon}</button>
  <section id="chatPanel" class="chat-panel" aria-live="polite" aria-label="Chat widget">
    <header class="chat-head">
      <strong>${botName}</strong>
      <button id="chatClose" class="head-close" aria-label="Close chat">×</button>
    </header>
    <div id="chatBody" class="chat-body"></div>
    <form id="chatForm" class="chat-form">
      <input id="chatInput" class="chat-input" type="text" placeholder="Type your message..." autocomplete="off" />
      <button class="chat-send" type="submit">Send</button>
    </form>
  </section>

  <script>
    const chatToggle = document.getElementById('chatToggle');
    const chatClose = document.getElementById('chatClose');
    const chatPanel = document.getElementById('chatPanel');
    const chatForm = document.getElementById('chatForm');
    const chatInput = document.getElementById('chatInput');
    const chatBody = document.getElementById('chatBody');
    const userIdKey = 'web_chat_user_id';
    const userId = localStorage.getItem(userIdKey) || (crypto.randomUUID ? crypto.randomUUID() : 'user-' + Date.now());
    if (!localStorage.getItem(userIdKey)) {
      localStorage.setItem(userIdKey, userId);
    }
    const clientId = ${JSON.stringify(options.clientId)};
    const launcherIcon = ${JSON.stringify(config.botIcon)};

    function looksLikeImageIcon(value) {
      if (!value) return false;
      const v = String(value).trim().toLowerCase();
      if (v.startsWith('http://') || v.startsWith('https://') || v.startsWith('/')) return true;
      return /\\.(gif|png|jpe?g|webp|svg)(\\?.*)?$/.test(v);
    }

    function applyLauncherIcon(iconValue) {
      if (looksLikeImageIcon(iconValue)) {
        chatToggle.classList.add('has-image');
        chatToggle.innerHTML = '';
        const img = document.createElement('img');
        img.className = 'toggle-image';
        img.alt = 'Chat';
        img.src = iconValue;
        chatToggle.appendChild(img);
      } else {
        chatToggle.classList.remove('has-image');
        chatToggle.textContent = iconValue || '💬';
      }
    }

    applyLauncherIcon(launcherIcon);
    const isEmbedMode = ${JSON.stringify(options.embedMode)};

    if (isEmbedMode) {
      document.body.classList.add('embed-mode');
    }

    function setEmbedStateOpen() {
      if (!isEmbedMode) return;
      chatToggle.style.display = 'none';
      chatToggle.setAttribute('aria-hidden', 'true');
    }

    function setEmbedStateClosed() {
      if (!isEmbedMode) return;
      chatToggle.style.display = 'inline-flex';
      chatToggle.setAttribute('aria-hidden', 'false');
    }

    function notifyParent(state) {
      if (!isEmbedMode) return;
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'bot-widget-state', state: state }, '*');
      }
    }

    function addMessage(text, role) {
      const item = document.createElement('div');
      item.className = 'msg ' + role;
      item.textContent = text;
      chatBody.appendChild(item);
      chatBody.scrollTop = chatBody.scrollHeight;
    }

    function openChat() {
      chatPanel.classList.add('open');
      setEmbedStateOpen();
      notifyParent('open');
      chatInput.focus();
      if (!chatBody.hasChildNodes()) {
        addMessage('Hi, I am your ${botName}. Tell me what you are looking to build.', 'bot');
      }
    }

    function closeChat() {
      chatPanel.classList.remove('open');
      setEmbedStateClosed();
      notifyParent('closed');
    }

    chatToggle.addEventListener('click', openChat);
    chatClose.addEventListener('click', closeChat);

    chatForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const message = chatInput.value.trim();
      if (!message) return;

      addMessage(message, 'user');
      chatInput.value = '';
      chatInput.focus();

      try {
        const response = await fetch('/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message, userId, clientId })
        });
        const data = await response.json();
        addMessage(data.reply || 'No response from server.', 'bot');
      } catch (error) {
        addMessage('Network error: could not reach /chat endpoint.', 'bot');
      }
    });

    setEmbedStateClosed();
    notifyParent('closed');
  </script>
</body>
</html>`;
}

function getEmbedScript(defaultConfig: ClientConfig, endpoint: string): string {
    return `(function () {
  var script = document.currentScript;
  if (!script) return;

  var endpoint = (script.dataset.endpoint || ${JSON.stringify(endpoint)} || '').replace(/\\/$/, '');
  var clientId = script.dataset.clientId || ${JSON.stringify(defaultConfig.clientId)};
  var primaryColor = script.dataset.primaryColor || '';
  var accentColor = script.dataset.accentColor || '';
  var bgStart = script.dataset.bgStart || '';
  var bgEnd = script.dataset.bgEnd || '';
  var icon = script.dataset.icon || '';
  var iconUrl = script.dataset.iconUrl || '';
  var botName = script.dataset.botName || '';
  var brand = script.dataset.brand || '';

  var params = new URLSearchParams();
  params.set('embed', '1');
  params.set('clientId', clientId);
  if (primaryColor) params.set('primaryColor', primaryColor);
  if (accentColor) params.set('accentColor', accentColor);
  if (bgStart) params.set('backgroundStart', bgStart);
  if (bgEnd) params.set('backgroundEnd', bgEnd);
  if (iconUrl) params.set('botIcon', iconUrl);
  else if (icon) params.set('botIcon', icon);
  if (botName) params.set('botDisplayName', botName);
  if (brand) params.set('brandName', brand);

  var iframe = document.createElement('iframe');
  iframe.src = endpoint + '/widget?' + params.toString();
  iframe.style.position = 'fixed';
  var right = (script.dataset.right || '16px');
  var bottom = (script.dataset.bottom || '16px');
  var panelWidth = (script.dataset.width || '420px');
  var panelHeight = (script.dataset.height || '640px');
  var bubbleSize = (script.dataset.bubbleSize || '72px');
  iframe.style.right = right;
  iframe.style.bottom = bottom;
  iframe.style.width = bubbleSize;
  iframe.style.height = bubbleSize;
  iframe.style.border = '0';
  iframe.style.zIndex = '2147483647';
  iframe.style.background = 'transparent';
  iframe.style.overflow = 'hidden';
  iframe.setAttribute('title', 'Chat Widget');
  iframe.setAttribute('allow', 'clipboard-write');

  function isMobile() {
    return window.innerWidth <= 640;
  }

  function setOpenState() {
    if (isMobile()) {
      iframe.style.width = '100vw';
      iframe.style.height = '100vh';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      return;
    }
    iframe.style.width = panelWidth;
    iframe.style.height = panelHeight;
    iframe.style.right = right;
    iframe.style.bottom = bottom;
  }

  function setClosedState() {
    iframe.style.width = bubbleSize;
    iframe.style.height = bubbleSize;
    iframe.style.right = right;
    iframe.style.bottom = bottom;
  }

  function applyResponsiveState() {
    if (iframe.dataset.state === 'open') {
      setOpenState();
    } else {
      setClosedState();
    }
  }

  iframe.dataset.state = 'closed';
  applyResponsiveState();
  window.addEventListener('resize', applyResponsiveState);

  window.addEventListener('message', function (event) {
    if (event.source !== iframe.contentWindow) return;
    if (!event.data || event.data.type !== 'bot-widget-state') return;
    if (event.data.state === 'open') {
      iframe.dataset.state = 'open';
      setOpenState();
    } else if (event.data.state === 'closed') {
      iframe.dataset.state = 'closed';
      setClosedState();
    }
  });

  document.body.appendChild(iframe);
})();`;
}

function parseThemeOverrides(config: ClientConfig, requestUrl: URL): ClientConfig {
    return {
        ...config,
        clientId: requestUrl.searchParams.get('clientId') ?? config.clientId,
        brandName: requestUrl.searchParams.get('brandName') ?? config.brandName,
        botDisplayName: requestUrl.searchParams.get('botDisplayName') ?? config.botDisplayName,
        primaryColor: requestUrl.searchParams.get('primaryColor') ?? config.primaryColor,
        accentColor: requestUrl.searchParams.get('accentColor') ?? config.accentColor,
        backgroundStart: requestUrl.searchParams.get('backgroundStart') ?? config.backgroundStart,
        backgroundEnd: requestUrl.searchParams.get('backgroundEnd') ?? config.backgroundEnd,
        botIcon: requestUrl.searchParams.get('botIcon') ?? config.botIcon
    };
}

function adminUnauthorized(res: http.ServerResponse): void {
    sendJson(res, 401, { error: 'admin unauthorized' });
}

export function startWebChatServer(port: number = Number(process.env.PORT ?? 3000)): http.Server {
    loadEnvFromFile();

    const store = new SQLiteStore();
    const clientConfigManager = new ClientConfigManager(store);
    const engine = new AgentEngine();
    const leadManager = new LeadManager();
    const googleSheetsSink = new GoogleSheetsLeadSink();
    const chatLogger = new ChatLogger();
    const adminAuth = new AdminAuth();

    const rateLimiter = new RateLimiter(
        Number(process.env.CHAT_RATE_LIMIT_MAX ?? 45),
        Number(process.env.CHAT_RATE_LIMIT_WINDOW_MS ?? 60_000)
    );

    const server = http.createServer(async (req, res) => {
        const requestUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
        const pathname = requestUrl.pathname;

        if ((pathname.startsWith('/debug') || pathname.startsWith('/admin')) && !adminAuth.isAuthorized(req)) {
            adminUnauthorized(res);
            return;
        }

        if (req.method === 'GET' && (pathname === '/' || pathname === '/widget')) {
            const baseConfig = clientConfigManager.getConfig();
            const themed = parseThemeOverrides(baseConfig, requestUrl);
            const embedMode = parseBoolean(requestUrl.searchParams.get('embed'), false);
            sendHtml(res, 200, getWidgetHtml(themed, { embedMode, clientId: themed.clientId }));
            return;
        }

        if (req.method === 'GET' && pathname === '/embed.js') {
            const config = clientConfigManager.getConfig();
            const endpoint = `${requestUrl.protocol}//${requestUrl.host}`;
            sendJs(res, 200, getEmbedScript(config, endpoint));
            return;
        }

        if (req.method === 'GET' && pathname === '/health') {
            sendJson(res, 200, { ok: true, clientId: clientConfigManager.getClientId() });
            return;
        }

        if (req.method === 'GET' && pathname === '/debug/knowledge') {
            await engine.reply('__warmup__');
            sendJson(res, 200, { stats: engine.getKnowledgeStats() });
            return;
        }

        if (req.method === 'GET' && pathname === '/debug/retrieve') {
            const q = requestUrl.searchParams.get('q') ?? '';
            if (!q.trim()) {
                sendJson(res, 400, { error: 'q query parameter is required' });
                return;
            }
            const payload = await engine.debugRetrieve(q);
            sendJson(res, 200, payload);
            return;
        }

        if (req.method === 'GET' && pathname === '/debug/lead') {
            const userId = requestUrl.searchParams.get('userId');
            const clientId = requestUrl.searchParams.get('clientId') ?? clientConfigManager.getClientId();
            if (!userId) {
                sendJson(res, 400, { error: 'userId query parameter is required' });
                return;
            }
            const sessionKey = `${clientId}:${userId}`;
            const lead = leadManager.getLeadState(sessionKey);
            sendJson(res, 200, { userId, clientId, lead, missingFields: leadManager.getMissingFields(lead) });
            return;
        }

        if (req.method === 'GET' && pathname === '/debug/leads') {
            const clientId = requestUrl.searchParams.get('clientId') ?? clientConfigManager.getClientId();
            sendJson(res, 200, {
                clientId,
                fileLeads: leadManager.getRecentLeads(20),
                dbLeads: store.getRecentLeads(clientId, 20)
            });
            return;
        }

        if (req.method === 'GET' && pathname === '/debug/chatlogs') {
            const limit = Number(requestUrl.searchParams.get('limit') ?? '100');
            const clientId = requestUrl.searchParams.get('clientId') ?? clientConfigManager.getClientId();
            sendJson(res, 200, {
                clientId,
                fileLogs: chatLogger.recent(Math.max(1, Math.min(500, limit))),
                dbLogs: store.getRecentChatLogs(clientId, Math.max(1, Math.min(500, limit)))
            });
            return;
        }

        if (req.method === 'GET' && pathname === '/debug/integrations') {
            sendJson(res, 200, { googleSheets: googleSheetsSink.getStatus() });
            return;
        }

        if (req.method === 'GET' && pathname === '/admin') {
            sendHtml(res, 200, getAdminPageHtml());
            return;
        }

        if (req.method === 'GET' && pathname === '/admin/config') {
            sendJson(res, 200, {
                clientConfig: clientConfigManager.getConfig(),
                persona: readJsonFile(path.join('persona', 'persona.json')),
                knowledge: readJsonFile(path.join('knowledge', 'knowledge.json'))
            });
            return;
        }

        if (req.method === 'PUT' && pathname === '/admin/theme') {
            try {
                const patch = await parseJsonBody<Partial<ClientConfig>>(req);
                const updated = clientConfigManager.updateConfig(patch);
                sendJson(res, 200, { updated });
            } catch {
                sendJson(res, 400, { error: 'invalid JSON body' });
            }
            return;
        }

        if (req.method === 'PUT' && pathname === '/admin/persona') {
            try {
                const payload = await parseJsonBody<Record<string, unknown>>(req);
                writeJsonFile(path.join('persona', 'persona.json'), payload);
                engine.reloadKnowledgeAndPersona();
                sendJson(res, 200, { ok: true });
            } catch {
                sendJson(res, 400, { error: 'invalid JSON body' });
            }
            return;
        }

        if (req.method === 'PUT' && pathname === '/admin/knowledge') {
            try {
                const payload = await parseJsonBody<Record<string, unknown>>(req);
                writeJsonFile(path.join('knowledge', 'knowledge.json'), payload);
                engine.reloadKnowledgeAndPersona();
                sendJson(res, 200, { ok: true });
            } catch {
                sendJson(res, 400, { error: 'invalid JSON body' });
            }
            return;
        }

        if (req.method === 'POST' && pathname === '/chat') {
            try {
                const payload = await parseJsonBody<ChatRequestBody>(req);
                if (!payload.message || !payload.message.trim()) {
                    sendJson(res, 400, { error: 'message is required' });
                    return;
                }

                const clientId = payload.clientId?.trim() || clientConfigManager.getClientId();
                const userId = payload.userId?.trim() || 'anonymous-web-user';
                const sessionKey = `${clientId}:${userId}`;

                const rateKey = `${clientId}:${userId}:${getRemoteAddress(req)}`;
                const rate = rateLimiter.check(rateKey);
                if (!rate.allowed) {
                    sendJson(res, 429, {
                        error: 'rate_limit_exceeded',
                        retryAfterMs: Math.max(0, rate.resetAt - Date.now())
                    });
                    return;
                }

                const sessionBefore = leadManager.getSession(sessionKey);
                const missingBefore = leadManager.getMissingFields(sessionBefore.lead);
                const wasSavedBeforeTurn = sessionBefore.lead.saved === true;
                const expectedField = missingBefore[0];
                const changedFromUserTurn = leadManager.addUserMessage(sessionKey, payload.message, expectedField);

                const sessionAfterUser = leadManager.getSession(sessionKey);
                const extractedFromUserTurn = await engine.extractLeadInsights(
                    sessionAfterUser.history,
                    sessionAfterUser.lead as unknown as Record<string, unknown>
                );
                const changedFromExtraction = leadManager.mergeLeadState(sessionKey, extractedFromUserTurn);

                const sessionForReply = leadManager.getSession(sessionKey);
                const missingForReply = leadManager.getMissingFields(sessionForReply.lead);
                const capturedFields = missingBefore.filter((field) => !missingForReply.includes(field));
                const changedLeadFields = Array.from(new Set([...changedFromUserTurn, ...changedFromExtraction]));
                const qualificationChanged = hasQualificationFieldChange(changedLeadFields);
                const shouldFinalize = !wasSavedBeforeTurn && missingForReply.length === 0;
                const shouldPersistUpdate = wasSavedBeforeTurn && missingForReply.length === 0 && qualificationChanged;

                if (shouldFinalize || shouldPersistUpdate) {
                    const summaryInsight = await engine.summarizeConversation(
                        sessionForReply.history,
                        sessionForReply.lead as unknown as Record<string, unknown>
                    );
                    leadManager.mergeLeadState(sessionKey, summaryInsight);
                }

                let reply = await engine.generateSalesReply(payload.message, {
                    salesMode: true,
                    leadState: sessionForReply.lead,
                    missingLeadFields: missingForReply,
                    conversationHistory: sessionForReply.history,
                    capturedFieldsThisTurn: capturedFields
                });
                reply = sanitizeAcknowledgement(reply, capturedFields);

                if (shouldFinalize) {
                    const leadForSummary = leadManager.getLeadState(sessionKey) as unknown as Record<string, unknown>;
                    const finalSummary = leadManager.getLeadState(sessionKey).summary ?? buildFallbackSummary(leadForSummary);
                    reply = `Perfect. Here is a quick summary of your requirement: ${finalSummary}\n\nOur sales team will contact you shortly with next steps.`;
                } else if (missingForReply.length > 0 && !replyMentionsNeededField(reply, missingForReply)) {
                    reply = `${reply}\n\n${questionForMissingField(missingForReply[0])}`;
                }

                leadManager.addAssistantMessage(sessionKey, reply);

                if (shouldPersistUpdate) {
                    leadManager.markLeadUnsaved(sessionKey);
                }
                const savedLead = shouldFinalize || shouldPersistUpdate ? leadManager.saveIfQualified(sessionKey) : null;
                let sheetSynced = false;
                if (savedLead) {
                    sheetSynced = await googleSheetsSink.appendLead(savedLead);
                    store.insertLead(clientId, savedLead);
                }
                const remaining = leadManager.getMissingFields(leadManager.getSession(sessionKey).lead);

                const logEvent: ChatLogEvent = {
                    timestamp: new Date().toISOString(),
                    userId,
                    userMessage: payload.message,
                    assistantReply: reply,
                    expectedField,
                    missingBefore,
                    missingAfter: remaining,
                    capturedFields,
                    changedLeadFields,
                    leadSnapshot: leadManager.getLeadState(sessionKey) as unknown as Record<string, unknown>,
                    extraction: extractedFromUserTurn as unknown as Record<string, unknown>,
                    googleSheetSynced: savedLead ? sheetSynced : undefined,
                    googleSheetsStatus: googleSheetsSink.getStatus(),
                    conversationTranscript: leadManager.getConversationTranscript(sessionKey)
                };

                chatLogger.append(logEvent);
                store.insertChatLog(clientId, logEvent);

                sendJson(res, 200, {
                    reply,
                    userId,
                    clientId,
                    lead: {
                        missingFields: remaining,
                        captured: Boolean(savedLead) || remaining.length === 0,
                        googleSheetSynced: savedLead ? sheetSynced : null,
                        summary: leadManager.getLeadState(sessionKey).summary ?? null
                    },
                    integrations: {
                        googleSheets: googleSheetsSink.getStatus()
                    }
                });
            } catch {
                sendJson(res, 400, { error: 'invalid JSON body' });
            }
            return;
        }

        sendJson(res, 404, { error: 'not found' });
    });

    server.listen(port, () => {
        console.log(`Web chat server listening on http://localhost:${port}`);
    });

    return server;
}

if (require.main === module) {
    startWebChatServer();
}
