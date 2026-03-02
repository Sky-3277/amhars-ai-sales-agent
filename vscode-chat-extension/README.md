# VS Code Chat Extension + Multi-Platform Agent Core (RAG + Persona)

This project started as a VS Code chat extension. It now includes a shared agent core that can be reused across channels:

- VS Code command (`extension.startChat`)
- Web chatbot API (`POST /chat`)
- Web chat widget UI (`GET /` or `GET /widget`)
- WhatsApp adapter scaffold
- Voice adapter scaffold

The bot now uses:

- OpenAI model as the reasoning engine ("brain")
- Persona from `src/persona/persona.json`
- RAG retrieval from `src/knowledge/knowledge.json` (text, file, website sources)
- Strict grounding: it only answers using retrieved knowledge context
- Human-like sales conversation flow
- Conversation-wide GPT lead extraction + end-of-chat summary
- Lead qualification flow (name, email, phone, need, budget, timeline)
- SQLite persistence for leads and chat logs
- Client branding/theme config + embeddable widget script
- Admin auth + chat rate limiting

## Project Structure

```
vscode-chat-extension
├── src
│   ├── extension.ts           # VS Code entry point
│   ├── core
│   │   └── agentEngine.ts     # Shared bot logic for all channels
│   ├── chat
│   │   ├── chatHandler.ts     # VS Code chat handler
│   │   └── index.ts           # Exports ChatHandler class
│   ├── knowledge
│   │   ├── knowledgeBase.ts   # Manages the knowledge base
│   │   └── knowledge.json     # Contains knowledge base data
│   ├── persona
│   │   ├── personaManager.ts  # Loads bot persona
│   │   └── persona.json       # Contains persona data
│   ├── platforms
│   │   ├── web
│   │   │   └── server.ts      # HTTP server for web chatbot access
│   │   ├── whatsapp
│   │   │   └── adapter.ts     # WhatsApp mapping layer (transport-agnostic)
│   │   └── voice
│   │       └── adapter.ts     # Voice transcript mapping layer
│   ├── types
│   │   └── index.ts           # Defines project types
│   └── utils
│       └── index.ts           # Utility functions
├── package.json               # npm configuration
├── tsconfig.json              # TypeScript configuration
├── .vscode
│   └── launch.json            # Debugging configuration
└── README.md                  # Project documentation
```

## Installation

1. Clone the repository:
   ```
   git clone https://github.com/your-repo/vscode-chat-extension.git
   ```
2. Navigate to the project directory:
   ```
   cd vscode-chat-extension
   ```
3. Install the dependencies:
   ```
   npm install
   ```
4. Create an env file:
   ```
   cp .env.example .env
   ```
5. Add your OpenAI API key in `.env`:
   ```
   OPENAI_API_KEY="sk-..."
   ```
6. Optional model override in `.env`:
   ```
   OPENAI_MODEL="gpt-4o-mini"
   ```
7. You can also set env vars directly in terminal if preferred:
   ```
   export OPENAI_API_KEY="sk-..."
   export OPENAI_MODEL="gpt-4o-mini"
   ```

## Usage

1. Open the project in Visual Studio Code.
2. Press `F5` to start debugging the extension.
3. Interact with the chatbot in the chat panel.

### Web chatbot API

1. Build the project:
   ```
   npm run build
   ```
2. Start the web server:
   ```
   npm run start:web
   ```
3. Test:
   ```
   curl -X POST http://localhost:3000/chat \
     -H "Content-Type: application/json" \
     -d '{"message":"What is the capital of France?"}'
   ```

### Web chat widget interface

1. Build and start:
   ```
   npm run build
   npm run start:web
   ```
2. Open:
   ```
   http://localhost:3000/
   ```
   (or `http://localhost:3000/widget`)
3. Click the chat bubble in the bottom-right and send messages.

### Website Embed Snippet (For Client Sites)

Use this in your client's website (before `</body>`):

```html
<script
  src="https://YOUR-BOT-DOMAIN/embed.js"
  data-endpoint="https://YOUR-BOT-DOMAIN"
  data-client-id="client-acme"
  data-primary-color="#0f766e"
  data-accent-color="#0b3b3b"
  data-bg-start="#f7fafc"
  data-bg-end="#edf2f7"
  data-icon="💬"
  data-icon-url="https://YOUR-CDN/amhar_bot.gif"
  data-bot-name="ACME Sales Assistant"
  data-brand="ACME"
  data-width="420px"
  data-height="640px"
  data-bubble-size="72px"
></script>
```

For mobile, widget auto-expands to full screen.

Icon notes:

- Use `data-icon-url` for GIF/PNG/JPG/SVG launcher images.
- Keep image square for best circular bubble crop (for example `512x512`).
- If `data-icon-url` is set, it overrides `data-icon`.

## Persona + RAG Configuration

### Persona file

Edit:

- `src/persona/persona.json`

This controls style and tone. It is injected into the system prompt for every answer.

### Knowledge file

Edit:

- `src/knowledge/knowledge.json`

Supported sections:

- `instructions`: global rules for answer behavior
- `knowledge`: question/answer pairs
- `texts`: inline text blocks
- `sources` with:
  - `type: "text"` + `content`
  - `type: "file"` + relative `path` (for example `./docs/bot-policy.txt`)
  - `type: "website"` + `url`
  - Website options:
    - `crawl: true` to crawl same-domain pages
    - `maxPages` to limit crawl depth by page count
    - `includePaths` to keep only selected path prefixes
    - `excludePaths` to skip noisy paths

The retriever chunks these sources, picks the most relevant snippets, and the model answers from those snippets only. If nothing relevant is found, it refuses.

### Make Bot For A Whole Website

For `https://www.amhars.com/`, use a website source like:

```json
{
  "id": "amhars-site",
  "type": "website",
  "url": "https://www.amhars.com/",
  "crawl": true,
  "maxPages": 40,
  "includePaths": ["/"],
  "excludePaths": ["/wp-content/", "/cdn-cgi/"]
}
```

Then:

1. Save `src/knowledge/knowledge.json`
2. Restart the server (`npm run start:web`)
3. Ask a question in the widget/API.  
   First query may be slower because it fetches and indexes site pages.

Debug endpoints:

- `GET /debug/knowledge` shows indexed document count and website crawl status/errors.
- `GET /debug/retrieve?q=your+question` shows which chunks matched a query.
- `GET /debug/lead?userId=...` shows captured lead fields for one user.
- `GET /debug/leads` shows recently saved qualified leads.
- `GET /debug/chatlogs` shows recent chat logs (`?limit=200` optional).
- `GET /debug/integrations` shows Google Sheets configuration/sync status.

Admin endpoints (protected by `ADMIN_API_TOKEN`):

- `GET /admin` admin UI
- `GET /admin/config` current theme/persona/knowledge
- `PUT /admin/theme` update theme
- `PUT /admin/persona` update persona
- `PUT /admin/knowledge` update knowledge

Qualified leads are persisted to:

- `data/leads.jsonl`
- Includes summary + full conversation transcript snapshot

### Google Sheets Auto Sync For Leads

You can auto-push qualified leads to Google Sheets.

1. Create a Google Cloud service account with Sheets API enabled.
2. Create a Google Sheet and note the spreadsheet ID from URL.
3. Share that sheet with service account email (Editor access).
4. Set these values in `.env`:

```env
GOOGLE_SHEETS_ENABLED=true
GOOGLE_SHEETS_SPREADSHEET_ID=your_spreadsheet_id
GOOGLE_SHEETS_SHEET_NAME=Leads
GOOGLE_SERVICE_ACCOUNT_EMAIL=service-account@project.iam.gserviceaccount.com
GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
GOOGLE_SERVICE_ACCOUNT_JSON_PATH=/absolute/path/to/service-account.json
```

Use either:

- `GOOGLE_SERVICE_ACCOUNT_JSON_PATH` (recommended)
- OR `GOOGLE_SERVICE_ACCOUNT_EMAIL` + `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`

Columns appended per lead:

- `createdAt`
- `userId`
- `name`
- `email`
- `phone`
- `company`
- `serviceNeed`
- `budget`
- `timeline`
- `intent`
- `nextBestAction`
- `summary`
- `conversationTranscript`

Chat logs are persisted to:

- `data/chat_logs.jsonl`

SQLite DB file:

- `data/app.db`

## Pilot Deployment Guide (Done-For-You Per Client)

1. Create one deployment per client (fastest safe path).
2. Set client-specific env values:
   - `CLIENT_ID`, `CLIENT_BRAND_NAME`, `CLIENT_BOT_NAME`, colors, icon.
3. Set `ADMIN_API_TOKEN` for protected admin/debug access.
4. Configure Google Sheets/CRM sync for that client.
5. Deploy and give client the embed snippet with their endpoint.
6. Use `/admin` to tune theme/persona/knowledge without code edits.
7. Monitor with:
   - `/health`
   - `/debug/integrations`
   - `/debug/leads`
   - `/debug/chatlogs`

### WhatsApp and Voice support

This repo includes adapter scaffolds:

- `src/platforms/whatsapp/adapter.ts`
- `src/platforms/voice/adapter.ts`

To make them production-ready, connect:

- WhatsApp transport provider (Twilio or Meta WhatsApp Cloud API)
- Speech-to-Text (for incoming voice)
- Text-to-Speech (for outgoing voice)

## Contributing

Contributions are welcome! Please open an issue or submit a pull request for any enhancements or bug fixes.

## License

This project is licensed under the MIT License. See the LICENSE file for details.
