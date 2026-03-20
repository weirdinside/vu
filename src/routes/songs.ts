import { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { checkProjectAccess, checkFolderInProject } from "../utils/access.js";

const ALLOWED_AUDIO_TYPES: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/aiff": "aiff",
  "audio/x-aiff": "aiff",
  "audio/flac": "flac",
  "audio/ogg": "ogg",
  "audio/aac": "aac",
};

const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function songRoutes(fastify: FastifyInstance) {
  const sb = () => fastify.supabase;

  fastify.addHook("onRequest", fastify.authenticate);

  // Upload song
  fastify.post<{
    Params: { projectId: string };
  }>("/projects/:projectId/songs", async (request, reply) => {
    const { projectId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

    if (!access || access.role !== "owner") {
      return reply.status(404).send({ error: "Project not found" });
    }

    const parts = request.parts();
    let audioBuffer: Buffer | null = null;
    let audioMimetype = "";
    let audioFilename = "";
    let artworkBuffer: Buffer | null = null;
    let artworkMimetype = "";
    const fields: Record<string, string> = {};

    for await (const part of parts) {
      if (part.type === "file") {
        if (part.fieldname === "audio") {
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) chunks.push(chunk);
          audioBuffer = Buffer.concat(chunks);
          audioMimetype = part.mimetype;
          audioFilename = part.filename;
          if (part.file.truncated) {
            return reply.status(413).send({ error: `File too large` });
          }
        } else if (part.fieldname === "artwork") {
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) chunks.push(chunk);
          artworkBuffer = Buffer.concat(chunks);
          artworkMimetype = part.mimetype;
        }
      } else {
        fields[part.fieldname] = part.value as string;
      }
    }

    if (!audioBuffer) {
      return reply.status(400).send({ error: "No audio file uploaded" });
    }

    const fileType = ALLOWED_AUDIO_TYPES[audioMimetype];
    if (!fileType) {
      return reply.status(400).send({ error: `Unsupported audio type: ${audioMimetype}` });
    }

    const folderId = fields.folder_id || null;
    if (folderId) {
      if (!(await checkFolderInProject(sb(), folderId, projectId))) {
        return reply.status(400).send({ error: "Folder not found in project" });
      }
    }

    let artists: string[] = [];
    if (fields.artists) {
      try { artists = JSON.parse(fields.artists); } catch { artists = [fields.artists]; }
    }

    const bpm = fields.bpm ? parseFloat(fields.bpm) : null;
    const title = fields.title || audioFilename.replace(/\.[^.]+$/, "") || "Untitled";

    const fileKey = `${request.user!.userId}/${projectId}/${randomUUID()}.${fileType}`;
    await fastify.storage.upload(fileKey, audioBuffer, audioMimetype);

    let artworkKey: string | null = null;
    if (artworkBuffer) {
      const artExt = ALLOWED_IMAGE_TYPES[artworkMimetype];
      if (artExt) {
        artworkKey = `${request.user!.userId}/artwork/song/${randomUUID()}.${artExt}`;
        await fastify.storage.upload(artworkKey, artworkBuffer, artworkMimetype);
      }
    }

    // Get next position
    const { count } = await sb()
      .from("songs")
      .select("*", { count: "exact", head: true })
      .eq("project_id", projectId)
      .is("folder_id", folderId);

    const { data: song, error } = await sb()
      .from("songs")
      .insert({
        project_id: projectId,
        folder_id: folderId,
        title,
        artists,
        bpm,
        artwork_key: artworkKey,
        file_key: fileKey,
        file_type: fileType,
        file_size_bytes: audioBuffer.length,
        position: count || 0,
      })
      .select()
      .single();

    if (error) throw error;

    const url = await fastify.storage.getSignedUrl(song.file_key);
    const artworkUrl = song.artwork_key
      ? await fastify.storage.getSignedUrl(song.artwork_key)
      : null;

    return reply.status(201).send({ ...song, url, artwork_url: artworkUrl });
  });

  // List songs
  fastify.get<{
    Params: { projectId: string };
    Querystring: { folder_id?: string };
  }>("/projects/:projectId/songs", async (request, reply) => {
    const { projectId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
    if (!access) return reply.status(404).send({ error: "Project not found" });

    const { folder_id } = request.query;
    let query = sb()
      .from("songs")
      .select("*")
      .eq("project_id", projectId)
      .order("position")
      .order("created_at");

    if (folder_id === "root") {
      query = query.is("folder_id", null);
    } else if (folder_id) {
      query = query.eq("folder_id", folder_id);
    }

    const { data: songsData } = await query;

    const songs = await Promise.all(
      (songsData || []).map(async (song) => ({
        ...song,
        url: await fastify.storage.getSignedUrl(song.file_key),
        artwork_url: song.artwork_key
          ? await fastify.storage.getSignedUrl(song.artwork_key)
          : null,
      }))
    );

    return reply.send(songs);
  });

  // Update song metadata (owner only)
  fastify.patch<{
    Params: { projectId: string; songId: string };
    Body: {
      title?: string;
      artists?: string[];
      bpm?: number | null;
      folder_id?: string | null;
      position?: number;
    };
  }>("/projects/:projectId/songs/:songId", {
    schema: {
      body: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          artists: { type: "array", items: { type: "string" } },
          bpm: { type: ["number", "null"] },
          folder_id: { type: ["string", "null"] },
          position: { type: "integer", minimum: 0 },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId, songId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const updates: Record<string, any> = {};
      const { title, artists, bpm, folder_id, position } = request.body;

      if (title !== undefined) updates.title = title;
      if (artists !== undefined) updates.artists = artists;
      if (bpm !== undefined) updates.bpm = bpm;
      if (position !== undefined) updates.position = position;
      if (folder_id !== undefined) {
        if (folder_id !== null) {
          if (!(await checkFolderInProject(sb(), folder_id, projectId))) {
            return reply.status(400).send({ error: "Folder not found in project" });
          }
        }
        updates.folder_id = folder_id;
      }

      if (Object.keys(updates).length === 0) {
        return reply.status(400).send({ error: "No fields to update" });
      }

      const { data, error } = await sb()
        .from("songs")
        .update(updates)
        .eq("id", songId)
        .eq("project_id", projectId)
        .select()
        .single();

      if (error || !data) {
        return reply.status(404).send({ error: "Song not found" });
      }

      return reply.send(data);
    },
  });

  // Upload/replace song artwork
  fastify.post<{
    Params: { projectId: string; songId: string };
  }>("/projects/:projectId/songs/:songId/artwork", async (request, reply) => {
    const { projectId, songId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
    if (!access || access.role !== "owner") {
      return reply.status(404).send({ error: "Project not found" });
    }

    const { data: song } = await sb()
      .from("songs")
      .select("artwork_key")
      .eq("id", songId)
      .eq("project_id", projectId)
      .single();

    if (!song) return reply.status(404).send({ error: "Song not found" });

    const data = await request.file();
    if (!data) return reply.status(400).send({ error: "No file uploaded" });

    const ext = ALLOWED_IMAGE_TYPES[data.mimetype];
    if (!ext) return reply.status(400).send({ error: "Unsupported image type" });

    const chunks: Buffer[] = [];
    for await (const chunk of data.file) chunks.push(chunk);
    const buffer = Buffer.concat(chunks);

    if (song.artwork_key) await fastify.storage.delete(song.artwork_key);

    const artworkKey = `${request.user!.userId}/artwork/song/${songId}.${ext}`;
    await fastify.storage.upload(artworkKey, buffer, data.mimetype);

    const { data: updated } = await sb()
      .from("songs")
      .update({ artwork_key: artworkKey })
      .eq("id", songId)
      .select()
      .single();

    const artworkUrl = await fastify.storage.getSignedUrl(artworkKey);
    return reply.send({ ...updated, artwork_url: artworkUrl });
  });

  // Delete song (owner only)
  fastify.delete<{
    Params: { projectId: string; songId: string };
  }>("/projects/:projectId/songs/:songId", async (request, reply) => {
    const { projectId, songId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
    if (!access || access.role !== "owner") {
      return reply.status(404).send({ error: "Project not found" });
    }

    const { data: song } = await sb()
      .from("songs")
      .select("file_key, artwork_key")
      .eq("id", songId)
      .eq("project_id", projectId)
      .single();

    if (!song) return reply.status(404).send({ error: "Song not found" });

    // Collect R2 keys
    const { data: songMedia } = await sb()
      .from("media")
      .select("file_key")
      .eq("entity_type", "song")
      .eq("entity_id", songId);

    const allKeys = [song.file_key, ...(songMedia || []).map((m) => m.file_key)];
    if (song.artwork_key) allKeys.push(song.artwork_key);

    await Promise.all(allKeys.map((key) => fastify.storage.delete(key)));

    await sb().from("notes").delete().eq("entity_type", "song").eq("entity_id", songId);
    await sb().from("media").delete().eq("entity_type", "song").eq("entity_id", songId);
    await sb().from("songs").delete().eq("id", songId);

    return reply.status(204).send();
  });

  // Reorder songs
  fastify.put<{
    Params: { projectId: string };
    Body: { songIds: string[] };
  }>("/projects/:projectId/songs/reorder", {
    schema: {
      body: {
        type: "object",
        required: ["songIds"],
        properties: {
          songIds: { type: "array", items: { type: "string" } },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { songIds } = request.body;
      for (let i = 0; i < songIds.length; i++) {
        await sb()
          .from("songs")
          .update({ position: i })
          .eq("id", songIds[i])
          .eq("project_id", projectId);
      }

      return reply.send({ success: true });
    },
  });
}
