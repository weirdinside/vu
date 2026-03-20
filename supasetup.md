# Migrate to Supabase DB + Redesigned Schema

## Context
Moving all DB from local PostgreSQL to Supabase (keep R2 for file storage). Redesigning the data model to support hierarchical folders, share links with resettable hashes, song metadata (artists, bpm, artwork), and proper cascading deletes.

---

## Step 1: SQL to run in Supabase SQL Editor

```sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Updated_at trigger function
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Projects
CREATE TABLE projects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  share_hash TEXT UNIQUE,
  artwork_key TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_projects_user_id ON projects(user_id);
CREATE INDEX idx_projects_share_hash ON projects(share_hash) WHERE share_hash IS NOT NULL;

CREATE TRIGGER projects_updated_at
  BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- User Profiles
CREATE TABLE user_profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT,
  avatar_url TEXT,
  pinterest_access_token TEXT,
  pinterest_refresh_token TEXT,
  pinterest_token_expires_at TIMESTAMPTZ,
  dropbox_access_token TEXT,
  dropbox_refresh_token TEXT,
  dropbox_token_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TRIGGER user_profiles_updated_at
  BEFORE UPDATE ON user_profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Project Members
CREATE TABLE project_members (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'editor', 'viewer')),
  invited_by UUID,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, user_id)
);

CREATE INDEX idx_project_members_user_id ON project_members(user_id);
CREATE INDEX idx_project_members_project_id ON project_members(project_id);

-- Folders (hierarchical, self-referencing)
CREATE TABLE folders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_folder_id UUID REFERENCES folders(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_folders_project_id ON folders(project_id);
CREATE INDEX idx_folders_parent ON folders(parent_folder_id);

CREATE TRIGGER folders_updated_at
  BEFORE UPDATE ON folders FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Songs
CREATE TABLE songs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  folder_id UUID REFERENCES folders(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  artists TEXT[] DEFAULT '{}',
  bpm NUMERIC,
  artwork_key TEXT,
  file_key TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK (file_type IN ('mp3', 'wav', 'aiff', 'flac', 'ogg', 'aac')),
  file_size_bytes BIGINT,
  duration_seconds NUMERIC,
  position INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_songs_project_id ON songs(project_id);
CREATE INDEX idx_songs_folder_id ON songs(folder_id);

-- Notes (polymorphic: project, folder, song)
CREATE TABLE notes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'folder', 'song')),
  entity_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  content TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared', 'private')),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_notes_entity ON notes(entity_type, entity_id);

CREATE TRIGGER notes_updated_at
  BEFORE UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Media (polymorphic: project, folder, song)
CREATE TABLE media (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'folder', 'song')),
  entity_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  file_key TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK (file_type IN ('image', 'video')),
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT,
  display_order INTEGER DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'pinterest')),
  source_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_media_entity ON media(entity_type, entity_id);

-- Pinterest Board Links
CREATE TABLE pinterest_board_links (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  board_id TEXT NOT NULL,
  board_name TEXT,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, board_id)
);
```

### Key schema decisions
- **No `visibility` column** — projects are always private. Access is via membership or `share_hash`
- **`share_hash`** — 12-char URL-safe random string, nullable (no share link until owner generates one), unique index, regeneratable
- **`artwork_key`** on both `projects` and `songs` — R2 file key. Song artwork falls back to project artwork if null
- **`artists TEXT[]`** on songs — simple array, no join table
- **`folder_id` ON DELETE CASCADE** on songs — deleting a folder deletes all songs inside it
- **`parent_folder_id` ON DELETE CASCADE** on folders — deleting a folder cascades to sub-folders
- All user FKs reference `auth.users(id)` (Supabase managed)

---

## Step 2: Update .env

Replace local pg connection with Supabase pooler connection string:
```
DATABASE_URL=postgresql://postgres.[project-ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres
```

No code changes needed in `plugins/db.ts` — the pg pool just points to a different host.

---

## Step 3: Backend code changes

### Delete
- `backend_v2/src/utils/migrate.ts` — no longer needed (schema lives in Supabase)
- Remove `"migrate"` script from `package.json`

### Modify `backend_v2/src/utils/access.ts`
- Add `shareHash?: string` param to `checkProjectAccess()`
- If no user and no membership, check if `shareHash` matches `project.share_hash` → return viewer
- Remove `visibility` checks (no public/unlisted anymore)
- Add `checkFolderInProject(db, folderId, projectId)` helper

### Modify `backend_v2/src/routes/projects.ts`
- **Create**: generate `share_hash` via `crypto.randomBytes(9).toString('base64url')`, accept optional `artwork_key`
- **Get single project**: include folders tree + song counts
- **New route `POST /projects/:id/reset-share-link`**: owner-only, regenerates share_hash
- **New route `GET /projects/shared/:hash`**: no auth required (`optionalAuthenticate`), looks up project by share_hash, returns project as viewer
- **Delete**: use recursive CTE to find all R2 keys (songs, media on songs/folders/project) before deleting
- Remove `GET /projects/public` route (no public discovery)

### Modify `backend_v2/src/routes/songs.ts`
- Rename `track_order` → `position` in all queries
- Upload: accept optional `folder_id`, `artists` (JSON array from multipart field), `bpm`, artwork file
- Update: allow patching `folder_id`, `artists`, `bpm`, `artwork_key`, `position`
- List: add `?folder_id=<uuid>` query filter; `?folder_id=root` for root-level songs only
- Reorder: use `position` column

### New file `backend_v2/src/routes/folders.ts`
```
GET    /projects/:projectId/folders              — list (flat or ?parent_id= filter)
GET    /projects/:projectId/folders/:folderId    — single folder + children (sub-folders + songs)
POST   /projects/:projectId/folders              — create (title, parent_folder_id?)
PATCH  /projects/:projectId/folders/:folderId    — update (title, parent_folder_id, position)
DELETE /projects/:projectId/folders/:folderId    — delete (cascade: sub-folders, songs, clean R2)
PUT    /projects/:projectId/folders/reorder      — reorder within parent
```
All routes: owner-only for write, any member for read.

Recursive delete cleanup (run before DB delete to get R2 keys):
```sql
WITH RECURSIVE folder_tree AS (
  SELECT id FROM folders WHERE id = $1
  UNION ALL
  SELECT f.id FROM folders f JOIN folder_tree ft ON f.parent_folder_id = ft.id
)
SELECT file_key FROM songs WHERE folder_id IN (SELECT id FROM folder_tree)
UNION ALL
SELECT m.file_key FROM media m JOIN songs s ON m.entity_type = 'song' AND m.entity_id = s.id
  WHERE s.folder_id IN (SELECT id FROM folder_tree)
UNION ALL
SELECT file_key FROM media WHERE entity_type = 'folder'
  AND entity_id IN (SELECT id FROM folder_tree)
```

### Modify `backend_v2/src/routes/notes.ts`
- Expand `resolveEntity` to handle `folderId` param → `entityType: 'folder'`
- Add folder note routes: `GET/POST/PATCH/DELETE /projects/:projectId/folders/:folderId/notes[/:noteId]`

### Modify `backend_v2/src/routes/media.ts`
- Expand `resolveEntity` to handle `folderId` param → `entityType: 'folder'`
- Add folder media routes: `GET/POST/DELETE /projects/:projectId/folders/:folderId/media[/:mediaId]`

### Modify `backend_v2/src/routes/imports.ts`
- Accept optional `folder_id` in Dropbox and SoundCloud import request bodies
- Insert songs with `folder_id` when provided

### Modify `backend_v2/src/server.ts`
- Register `folderRoutes`

---

## Step 4: Verification
1. Paste SQL into Supabase SQL Editor → confirm all tables appear in Table Editor
2. Update `DATABASE_URL` in `.env` → run `npm run dev` → hit `GET /health`
3. Create a project → verify share_hash is generated
4. Create folders (nested) → create songs inside folders
5. Delete a folder → verify songs and sub-folders cascade-deleted, R2 files cleaned
6. Test `GET /projects/shared/:hash` unauthenticated → verify viewer access
7. Reset share link → verify old hash no longer works
8. Upload song with artists array and bpm → verify stored correctly
9. Import from SoundCloud into a folder → verify folder_id set
