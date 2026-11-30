# Asana Analytics Dashboard

A React/TypeScript dashboard for visualizing Asana project data — task completion times, project durations, section progressions, and workflow metrics.

<img width="1920" height="3677" alt="dashboard screenshot" src="https://github.com/user-attachments/assets/dbf56cc4-5d6b-4e3c-9c81-e1b6c13cb0be" />

## Architecture

The browser never talks to Asana directly and never holds an API token.

- **Server (`app.js` → `server/`)** owns the Asana Personal Access Token. On a schedule (and on demand) it fetches projects, tasks (including each task's **section**) and task stories from Asana, derives `first_activity_at` / `assigned_at` per task, pre-computes the per-project duration analysis, and writes everything to `analyzer/server/cache/`.
- **Sign-in is enforced by the server.** The browser gets a Google ID token, the server verifies it and checks the email against `ALLOWED_EMAIL_DOMAINS` / `ALLOWED_EMAILS`, then issues an httpOnly session cookie. `/api/cache/*` requires that session.
- **Frontend (`analyzer/src`)** reads exclusively from `/api/cache/*`. The bundle shipped to browsers contains no Asana secrets.

| Module | Responsibility |
|--------|----------------|
| `server/config.js` | Environment → config object |
| `server/asana.js` | Asana client: pagination, retries on 429 (honours `Retry-After`) and 5xx |
| `server/heuristics.js` | Activity / launch detection, custom fields, duration analysis (pure functions) |
| `server/cache-store.js` | Atomic JSON writes, cross-process refresh lock, project-id validation |
| `server/refresh.js` | Refresh orchestration (incremental) and scheduler |
| `server/auth.js` | Google ID-token verification, session cookie |
| `server/index.js` | Express app and routes |

Refreshes are **incremental**: activity dates are "first occurrence" timestamps, so once a task has them (or is completed) its stories aren't re-read. A typical refresh therefore makes a handful of requests per project instead of one per task. `POST /api/cache/refresh?full=1` re-reads everything.

The cache directory (`analyzer/server/cache/`) is gitignored — it is server runtime state, not version-controlled data. If a refresh fails, the previous data keeps being served and the error is shown in the dashboard and in `/api/health`.

## Quick start

### Prerequisites
- Node.js 18+
- An Asana Personal Access Token (server-side, from your [Asana Developer Console](https://app.asana.com/0/developer-console))
- A Google OAuth client ID (Web application) for sign-in

### Install
```bash
npm run install:all
```

### Configure
Create `.env` at the project root (NOT `analyzer/.env`):
```env
ASANA_TOKEN=your_asana_personal_access_token
PORT=8080

# Sign-in (recommended)
GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
ALLOWED_EMAIL_DOMAINS=yourcompany.com
SESSION_SECRET=some_long_random_string

# Optional:
# REFRESH_INTERVAL_HOURS=48
# REFRESH_SECRET=some_long_random_string   # for scripted refreshes
# ENRICH_CONCURRENCY=5
```

`analyzer/.env` with `VITE_GOOGLE_CLIENT_ID` is optional — the frontend asks the server for the client ID if it isn't baked in at build time. (If you already have it there, the server reads it too.)

See `.env.example` and `analyzer/.env.example` for the full list.

> **If `GOOGLE_CLIENT_ID` isn't set anywhere, the data API is open to anyone who can reach the server** and a warning is logged on startup. If it's set but `ALLOWED_EMAIL_DOMAINS` / `ALLOWED_EMAILS` aren't, any Google account can sign in — set an allowlist.

### Run

**Development (server + Vite dev server with HMR):**
```bash
npm run dev
```
Runs `app.js` on port 8080 and Vite on port 3000 with `/api` proxied to the server. Set `AUTH_DISABLED=true` in `.env` to skip sign-in locally.

**Production build:**
```bash
npm run build   # type-checks (tsc -b) then builds analyzer/dist
npm start
```
The server serves the built frontend from `analyzer/dist/` on `PORT` (default 8080).

**Tests and checks:**
```bash
npm test          # server unit + integration tests (against an Asana mock) and frontend unit tests
npm run lint      # ESLint, zero warnings allowed
```

**Force a server-side refresh:**
- Click the **Refresh from Asana** button in the dashboard (any signed-in user).
- Or: `REFRESH_SECRET=... npm run refresh` (calls `POST /api/cache/refresh` on `localhost:8080`, override with `URL=`).
- Or: `curl -X POST -H "x-refresh-secret: $REFRESH_SECRET" https://your-host/api/cache/refresh`

## Deployment (Plesk/Passenger)

The repo is set up for Plesk Node.js hosting:
- `app.js` is the application entry point (`package.json` `"main"`).
- After new code is pulled, run `npm run deploy` (Plesk → Node.js → **Run script** → `deploy`), then **Restart App**. It installs both packages — including the frontend's build tools, which a plain `npm install` skips when the app is in Production mode — and builds `analyzer/dist`.
- Plesk's Node app panel sets `PORT` automatically; `app.js` honors it.
- Set `ASANA_TOKEN`, `GOOGLE_CLIENT_ID`, `ALLOWED_EMAIL_DOMAINS` and `SESSION_SECRET` in **Plesk → Node.js → Custom Environment Variables**, then restart the app.
- In the Google Cloud console, add your dashboard's URL to the OAuth client's **Authorized JavaScript origins**.
- On startup the server refreshes the cache if it's missing or older than the refresh interval, then checks every few minutes. Passenger may stop idle app processes; the next request starts one and the startup check catches up. A lock file in the cache directory keeps multiple Passenger processes from refreshing at the same time.

## API endpoints

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| GET | `/api/health` | public | Server status, cache freshness, config flags (no secrets), last refresh result/error |
| GET | `/api/auth/session` | public | `{ authRequired, authenticated, user, googleClientId }` |
| POST | `/api/auth/google` | public | Body `{ credential }` (Google ID token) → sets session cookie |
| POST | `/api/auth/logout` | public | Clears the session cookie |
| GET | `/api/cache/status` | session | Cache age, staleness, next refresh, refresh state/error |
| GET | `/api/cache/projects` | session | Cached project list (404 if the cache is empty) |
| GET | `/api/cache/analyzed` | session | Pre-computed per-project durations used by the dashboard |
| GET | `/api/cache/project/:gid/tasks` | session | Cached tasks for a project with `section`, `first_activity_at`, `assigned_at` |
| POST | `/api/cache/refresh` | session or `x-refresh-secret` | Starts a refresh, returns 202 (409 if one is running). `?full=1` re-reads all stories. |
| DELETE | `/api/cache/clear` | session or `x-refresh-secret` | Wipes cache files |

"session" means: required when sign-in is enabled (see Configure).

## Project structure

```
7MM/
├── app.js                       # Entry point: config, scheduler, listen
├── server/                      # Express app, Asana client, refresh, auth (see table above)
├── test/                        # Server tests (node:test) + Asana mock
├── package.json                 # Server deps and scripts
├── .env.example                 # Server-side env vars
└── analyzer/
    ├── src/                     # React TypeScript frontend
    │   ├── components/
    │   ├── hooks/
    │   ├── utils/               # API client, date/phase/statistics helpers (+ *.test.ts)
    │   ├── config/              # projectSkipList.json (shared with the server), phase colors
    │   └── types/
    ├── scripts/run-tests.mjs    # Runs frontend tests with node:test
    ├── server/cache/            # GITIGNORED — server-managed runtime cache
    ├── public/
    ├── dist/                    # Built frontend (gitignored, generated by `npm run build`)
    ├── package.json             # Frontend deps and scripts
    └── .env.example             # Client-side env vars (Google OAuth client ID, optional)
```

## Tech stack
- **Server**: Node 18+, Express, axios, google-auth-library, compression, dotenv
- **Frontend**: React 18, TypeScript, Vite, TailwindCSS, Recharts, GSAP

## Troubleshooting

**Cache is stale / nothing is updating**
- Check `/api/health`: `config.hasAsanaToken` must be `true` (in Plesk, restart the Node app after editing env vars), and `refresh.lastError` shows the most recent failure.
- After a failed refresh the scheduler waits 30 minutes before retrying; the dashboard keeps showing the previous data.

**"Not allowed to access this dashboard" after signing in**
- The account's email domain isn't in `ALLOWED_EMAIL_DOMAINS` (or the address isn't in `ALLOWED_EMAILS`).

**Google button doesn't appear / "origin not allowed"**
- Add the site's origin (e.g. `https://dashboard.example.com`, and `http://localhost:3000` for dev) to the OAuth client's Authorized JavaScript origins.

**Port already in use**
- The server exits with a message instead of silently moving to another port (the Vite proxy and any reverse proxy expect the configured one). Stop the other process or set `PORT`.

**Clean install fails**
- Make sure you ran `npm run install:all` (installs both root and `analyzer` deps).

## License
MIT
