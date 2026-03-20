import { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { checkProjectAccess } from "../utils/access.js";

// ── SoundCloud resolver (ported from frontend_native) ────────────────────────

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

interface Transcoding {
  url: string;
  format: { protocol: string; mime_type: string };
}

interface TrackData {
  title?: string;
  user?: { username?: string };
  media?: { transcodings?: Transcoding[] };
  artwork_url?: string | null;
}

interface HydrationEntry {
  hydratable: string;
  data: unknown;
}

interface SCHydratedTrack {
  id: number;
  title?: string;
  user?: { username?: string };
  permalink_url?: string;
  artwork_url?: string | null;
  media?: { transcodings?: Transcoding[] };
}

function upscaleArtwork(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.replace("-large.", "-t500x500.");
}

async function extractClientId(html: string): Promise<string> {
  const scriptUrls = [
    ...html.matchAll(
      /<script crossorigin src="https:\/\/a-v2\.sndcdn\.com\/assets\/([^"]+)"/g
    ),
  ].map((m) => m[1]);

  for (const path of scriptUrls) {
    try {
      const res = await fetch(`https://a-v2.sndcdn.com/assets/${path}`, {
        headers: BROWSER_HEADERS,
      });
      const js = await res.text();
      const match = js.match(/client_id:"([a-zA-Z0-9]+)"/);
      if (match) return match[1];
    } catch {
      // try next
    }
  }

  throw new Error("Could not extract client_id from SoundCloud scripts");
}

async function resolveTrackStream(
  soundcloudUrl: string
): Promise<{
  streamUrl: string;
  title: string;
  artist: string;
  artworkUrl: string | null;
}> {
  const parsed = new URL(soundcloudUrl);
  const pageRes = await fetch(
    `https://soundcloud.com${parsed.pathname}${parsed.search}`,
    { headers: BROWSER_HEADERS }
  );
  if (!pageRes.ok) throw new Error(`Failed to fetch page: ${pageRes.status}`);
  const html = await pageRes.text();

  const hydrateMatch = html.match(
    />window\.__sc_hydration\s*=\s*(\[.+?]);<\/script>/s
  );
  if (!hydrateMatch) throw new Error("Could not find hydration data");

  const hydration: HydrationEntry[] = JSON.parse(hydrateMatch[1]);
  const soundEntry = hydration.find((e) => e.hydratable === "sound");
  if (!soundEntry) throw new Error("No sound data found");

  const trackData = soundEntry.data as TrackData;
  const clientId = await extractClientId(html);

  const transcodings = trackData.media?.transcodings ?? [];
  const progressive = transcodings.find(
    (t) => t.format.protocol === "progressive"
  );
  const transcoding = progressive ?? transcodings[0];
  if (!transcoding) throw new Error("No transcodings available");

  const transcodingPath = new URL(transcoding.url).pathname;
  const streamInfoRes = await fetch(
    `https://api-v2.soundcloud.com${transcodingPath}?client_id=${clientId}`,
    { headers: BROWSER_HEADERS }
  );
  if (!streamInfoRes.ok) throw new Error("Failed to get stream info");
  const streamInfo: { url: string } = await streamInfoRes.json();

  return {
    streamUrl: streamInfo.url,
    title: trackData.title ?? "Unknown Title",
    artist: trackData.user?.username ?? "Unknown Artist",
    artworkUrl: upscaleArtwork(trackData.artwork_url),
  };
}

async function resolvePlaylistTracks(
  playlistUrl: string
): Promise<
  {
    title: string;
    artist: string;
    permalinkUrl: string | null;
    artworkUrl: string | null;
  }[]
> {
  const parsed = new URL(playlistUrl);
  const pageRes = await fetch(
    `https://soundcloud.com${parsed.pathname}${parsed.search}`,
    { headers: BROWSER_HEADERS }
  );
  if (!pageRes.ok) throw new Error(`Failed to fetch: ${pageRes.status}`);
  const html = await pageRes.text();

  const hydrateMatch = html.match(
    />window\.__sc_hydration\s*=\s*(\[.+?]);<\/script>/s
  );
  if (!hydrateMatch) throw new Error("Could not find hydration data");

  const hydration: HydrationEntry[] = JSON.parse(hydrateMatch[1]);
  const playlistEntry = hydration.find((e) => e.hydratable === "playlist");
  if (!playlistEntry) throw new Error("No playlist data found");

  const playlist = playlistEntry.data as {
    tracks?: SCHydratedTrack[];
  };

  const rawTracks = playlist.tracks ?? [];
  if (rawTracks.length === 0) throw new Error("No tracks found in playlist");

  const incomplete = rawTracks.filter((t) => !t.title);
  const fetchedMap = new Map<number, SCHydratedTrack>();

  if (incomplete.length > 0) {
    const clientId = await extractClientId(html);
    const ids = incomplete.map((t) => t.id).join(",");
    const apiRes = await fetch(
      `https://api-v2.soundcloud.com/tracks?ids=${ids}&client_id=${clientId}`,
      { headers: BROWSER_HEADERS }
    );
    if (apiRes.ok) {
      const fetched: SCHydratedTrack[] = await apiRes.json();
      for (const t of fetched) fetchedMap.set(t.id, t);
    }
  }

  return rawTracks.map((raw) => {
    const t = raw.title ? raw : fetchedMap.get(raw.id) ?? raw;
    return {
      title: t.title || "Untitled",
      artist: t.user?.username || "",
      permalinkUrl: t.permalink_url || null,
      artworkUrl: upscaleArtwork(t.artwork_url),
    };
  });
}

// ── Dropbox helpers ──────────────────────────────────────────────────────────

const DROPBOX_API = "https://api.dropboxapi.com/2";
const DROPBOX_CONTENT = "https://content.dropboxapi.com/2";

const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".wav",
  ".aiff",
  ".flac",
  ".ogg",
  ".aac",
]);

function extToFileType(ext: string): string | null {
  const map: Record<string, string> = {
    ".mp3": "mp3",
    ".wav": "wav",
    ".aiff": "aiff",
    ".flac": "flac",
    ".ogg": "ogg",
    ".aac": "aac",
  };
  return map[ext.toLowerCase()] || null;
}

// ── Routes ───────────────────────────────────────────────────────────────────

export async function importRoutes(fastify: FastifyInstance) {
  const sb = () => fastify.supabase;

  fastify.addHook("onRequest", fastify.authenticate);

  // ── Dropbox OAuth connect ──

  fastify.post<{
    Body: { code: string; redirect_uri: string };
  }>("/imports/dropbox/connect", {
    schema: {
      body: {
        type: "object",
        required: ["code", "redirect_uri"],
        properties: {
          code: { type: "string" },
          redirect_uri: { type: "string" },
        },
      },
    },
    handler: async (request, reply) => {
      const appKey = process.env.DROPBOX_APP_KEY;
      const appSecret = process.env.DROPBOX_APP_SECRET;

      if (!appKey || !appSecret) {
        return reply.status(500).send({ error: "Dropbox not configured" });
      }

      const { code, redirect_uri } = request.body;

      const res = await fetch("https://api.dropboxapi.com/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          grant_type: "authorization_code",
          client_id: appKey,
          client_secret: appSecret,
          redirect_uri,
        }),
      });

      if (!res.ok) {
        const text = await res.text();
        return reply.status(res.status).send({ error: text });
      }

      const data = await res.json();

      const expiresAt = data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;

      await sb()
        .from("user_profiles")
        .upsert({
          user_id: request.user!.userId,
          dropbox_access_token: data.access_token,
          dropbox_refresh_token: data.refresh_token || null,
          dropbox_token_expires_at: expiresAt,
        }, { onConflict: "user_id" });

      return reply.send({ connected: true });
    },
  });

  // ── Dropbox: list audio files ──

  fastify.get<{
    Querystring: { path?: string };
  }>("/imports/dropbox/files", async (request, reply) => {
    const { data: profile } = await sb()
      .from("user_profiles")
      .select("dropbox_access_token")
      .eq("user_id", request.user!.userId)
      .single();

    const token = profile?.dropbox_access_token;
    if (!token) {
      return reply.status(401).send({ error: "Dropbox not connected" });
    }

    const folderPath = request.query.path || "";

    const res = await fetch(`${DROPBOX_API}/files/list_folder`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        path: folderPath,
        recursive: false,
        include_media_info: false,
        limit: 200,
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      return reply.status(res.status).send({ error: text });
    }

    const data = await res.json();

    const entries = data.entries
      .filter((e: any) => {
        if (e[".tag"] === "folder") return true;
        const ext = e.name.match(/\.[^.]+$/)?.[0]?.toLowerCase();
        return ext && AUDIO_EXTENSIONS.has(ext);
      })
      .map((e: any) => ({
        name: e.name,
        path: e.path_lower || e.path_display,
        type: e[".tag"],
        size: e.size,
      }));

    return reply.send(entries);
  });

  // ── Dropbox: import files into project ──

  fastify.post<{
    Params: { projectId: string };
    Body: { paths: string[]; folder_id?: string };
  }>("/projects/:projectId/imports/dropbox", {
    schema: {
      body: {
        type: "object",
        required: ["paths"],
        properties: {
          paths: { type: "array", items: { type: "string" }, maxItems: 20 },
          folder_id: { type: "string" },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { data: profile } = await sb()
        .from("user_profiles")
        .select("dropbox_access_token")
        .eq("user_id", request.user!.userId)
        .single();

      const token = profile?.dropbox_access_token;
      if (!token) {
        return reply.status(401).send({ error: "Dropbox not connected" });
      }

      const { paths, folder_id = null } = request.body;
      const results: { path: string; success: boolean; error?: string }[] = [];

      for (const filePath of paths) {
        try {
          const ext = filePath.match(/\.[^.]+$/)?.[0]?.toLowerCase();
          const fileType = ext ? extToFileType(ext) : null;
          if (!fileType) {
            results.push({ path: filePath, success: false, error: "Unsupported file type" });
            continue;
          }

          const dlRes = await fetch(`${DROPBOX_CONTENT}/files/download`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Dropbox-API-Arg": JSON.stringify({ path: filePath }),
            },
          });

          if (!dlRes.ok) {
            results.push({ path: filePath, success: false, error: `Download failed: ${dlRes.status}` });
            continue;
          }

          const buffer = Buffer.from(await dlRes.arrayBuffer());
          const fileName = filePath.split("/").pop() || "Untitled";
          const title = fileName.replace(/\.[^.]+$/, "");

          const fileKey = `${request.user!.userId}/${projectId}/${randomUUID()}.${fileType}`;
          const mimeType = `audio/${fileType === "mp3" ? "mpeg" : fileType}`;
          await fastify.storage.upload(fileKey, buffer, mimeType);

          const { count } = await sb()
            .from("songs")
            .select("*", { count: "exact", head: true })
            .eq("project_id", projectId)
            .is("folder_id", folder_id);

          await sb()
            .from("songs")
            .insert({
              project_id: projectId,
              folder_id,
              title,
              file_key: fileKey,
              file_type: fileType,
              file_size_bytes: buffer.length,
              position: count || 0,
            });

          results.push({ path: filePath, success: true });
        } catch (err: any) {
          results.push({ path: filePath, success: false, error: err.message });
        }
      }

      return reply.send({ results });
    },
  });

  // ── SoundCloud: import track or playlist ──

  fastify.post<{
    Params: { projectId: string };
    Body: { url: string; folder_id?: string };
  }>("/projects/:projectId/imports/soundcloud", {
    schema: {
      body: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string" },
          folder_id: { type: "string" },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { url, folder_id = null } = request.body;

      // Try single track first
      try {
        const track = await resolveTrackStream(url);
        const imported = await importSoundCloudTrack(
          fastify,
          request.user!.userId,
          projectId,
          track,
          folder_id
        );
        return reply.send({ imported: [imported] });
      } catch {
        // May be a playlist
      }

      // Try as playlist
      try {
        const tracks = await resolvePlaylistTracks(url);
        const imported: any[] = [];

        for (const trackInfo of tracks) {
          if (!trackInfo.permalinkUrl) continue;
          try {
            const stream = await resolveTrackStream(trackInfo.permalinkUrl);
            const result = await importSoundCloudTrack(
              fastify,
              request.user!.userId,
              projectId,
              stream,
              folder_id
            );
            imported.push(result);
          } catch {
            imported.push({
              title: trackInfo.title,
              success: false,
              error: "Failed to resolve stream",
            });
          }
        }

        return reply.send({ imported });
      } catch (err: any) {
        return reply
          .status(400)
          .send({ error: `Could not resolve URL: ${err.message}` });
      }
    },
  });
}

async function importSoundCloudTrack(
  fastify: FastifyInstance,
  userId: string,
  projectId: string,
  track: {
    streamUrl: string;
    title: string;
    artist: string;
    artworkUrl: string | null;
  },
  folderId: string | null = null
) {
  const sb = () => fastify.supabase;

  const audioRes = await fetch(track.streamUrl);
  if (!audioRes.ok) throw new Error("Failed to download stream");

  const buffer = Buffer.from(await audioRes.arrayBuffer());
  const fileKey = `${userId}/${projectId}/${randomUUID()}.mp3`;

  await fastify.storage.upload(fileKey, buffer, "audio/mpeg");

  const { count } = await sb()
    .from("songs")
    .select("*", { count: "exact", head: true })
    .eq("project_id", projectId)
    .is("folder_id", folderId);

  const songTitle = track.artist
    ? `${track.artist} - ${track.title}`
    : track.title;

  const artists = track.artist ? [track.artist] : [];

  const { data: song, error } = await sb()
    .from("songs")
    .insert({
      project_id: projectId,
      folder_id: folderId,
      title: songTitle,
      artists,
      file_key: fileKey,
      file_type: "mp3",
      file_size_bytes: buffer.length,
      position: count || 0,
    })
    .select()
    .single();

  if (error) throw error;

  // If there's artwork, save it as media on the song
  if (track.artworkUrl) {
    try {
      const artRes = await fetch(track.artworkUrl);
      if (artRes.ok) {
        const artBuffer = Buffer.from(await artRes.arrayBuffer());
        const artKey = `${userId}/media/song/${song.id}/${randomUUID()}.jpg`;
        await fastify.storage.upload(artKey, artBuffer, "image/jpeg");

        await sb()
          .from("media")
          .insert({
            entity_type: "song",
            entity_id: song.id,
            user_id: userId,
            file_key: artKey,
            file_type: "image",
            mime_type: "image/jpeg",
            file_size_bytes: artBuffer.length,
            source: "upload",
            source_url: track.artworkUrl,
          });
      }
    } catch {
      // Artwork download failed — not critical
    }
  }

  return { title: songTitle, success: true, song_id: song.id };
}
