# VU Public Backend

Fastify + TypeScript backend with PostgreSQL and Cloudflare R2 storage.

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env` with your values:

- **DATABASE_URL** — your Postgres connection string
- **JWT_SECRET** — generate with `openssl rand -base64 64`
- **R2 credentials** — from your Cloudflare dashboard (see below)

### 3. Set up Cloudflare R2

1. Go to [Cloudflare Dashboard](https://dash.cloudflare.com) → R2 Object Storage
2. Create a bucket called `vu-public`
3. Go to R2 → Overview → Manage R2 API Tokens
4. Create a token with **Object Read & Write** permissions for your bucket
5. Copy the **Account ID**, **Access Key ID**, and **Secret Access Key** into `.env`
6. (Optional) Connect a custom domain under the bucket settings for public file URLs

### 4. Run database migrations

```bash
npm run migrate
```

### 5. Start the server

```bash
# Development (hot reload)
npm run dev

# Production
npm run build
npm start
```

## API Endpoints

### Auth

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/auth/signup` | Create account |
| POST | `/auth/login` | Log in |
| GET | `/auth/me` | Get current user |

### Projects

All require `Authorization: Bearer <token>` header.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/projects` | List your projects |
| GET | `/projects/:id` | Get project with songs |
| POST | `/projects` | Create project |
| PATCH | `/projects/:id` | Update project |
| DELETE | `/projects/:id` | Delete project and all songs |

### Songs

All require `Authorization: Bearer <token>` header.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/projects/:projectId/songs` | List songs |
| POST | `/projects/:projectId/songs` | Upload song (multipart) |
| PATCH | `/projects/:projectId/songs/:songId` | Update song metadata |
| DELETE | `/projects/:projectId/songs/:songId` | Delete song |
| PUT | `/projects/:projectId/songs/reorder` | Reorder songs |

### Health

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Health check |

## Usage Examples

### Sign up

```bash
curl -X POST http://localhost:4000/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"email": "user@example.com", "password": "mypassword123", "displayName": "Denis"}'
```

### Create project

```bash
curl -X POST http://localhost:4000/projects \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title": "My Album", "description": "First project"}'
```

### Upload song

```bash
curl -X POST http://localhost:4000/projects/PROJECT_ID/songs \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -F "file=@/path/to/song.mp3" \
  -F "title=My Song"
```

## Project Structure

```
src/
├── server.ts           # Entry point
├── plugins/
│   ├── auth.ts         # JWT authentication
│   ├── db.ts           # PostgreSQL connection pool
│   └── storage.ts      # Cloudflare R2 client
├── routes/
│   ├── auth.ts         # Signup, login, me
│   ├── projects.ts     # CRUD for projects
│   └── songs.ts        # Upload, list, delete songs
└── utils/
    └── migrate.ts      # Database migrations
```
