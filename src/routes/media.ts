import { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { checkProjectAccess, checkFolderInProject, hasRole } from "../utils/access.js";

const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

const ALLOWED_VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};

const ALL_ALLOWED = { ...ALLOWED_IMAGE_TYPES, ...ALLOWED_VIDEO_TYPES };

export async function mediaRoutes(fastify: FastifyInstance) {
  const sb = () => fastify.supabase;

  fastify.addHook("onRequest", fastify.authenticate);

  async function resolveEntity(request: any, reply: any, requiredRole?: "owner" | "editor" | "viewer") {
    const { projectId, songId, folderId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

    if (!access) {
      reply.status(404).send({ error: "Project not found" });
      return null;
    }

    if (requiredRole && !hasRole(access.role, requiredRole)) {
      reply.status(403).send({ error: "Insufficient permissions" });
      return null;
    }

    if (songId) {
      const { data: song } = await sb()
        .from("songs")
        .select("id")
        .eq("id", songId)
        .eq("project_id", projectId)
        .single();

      if (!song) {
        reply.status(404).send({ error: "Song not found" });
        return null;
      }
      return { entityType: "song" as const, entityId: songId, access };
    }

    if (folderId) {
      if (!(await checkFolderInProject(sb(), folderId, projectId))) {
        reply.status(404).send({ error: "Folder not found" });
        return null;
      }
      return { entityType: "folder" as const, entityId: folderId, access };
    }

    return { entityType: "project" as const, entityId: projectId, access };
  }

  async function listMedia(request: any, reply: any) {
    const resolved = await resolveEntity(request, reply);
    if (!resolved) return;

    const { data: mediaItems } = await sb()
      .from("media")
      .select("*")
      .eq("entity_type", resolved.entityType)
      .eq("entity_id", resolved.entityId)
      .order("display_order")
      .order("created_at");

    const items = await Promise.all(
      (mediaItems || []).map(async (item) => ({
        ...item,
        url: await fastify.storage.getSignedUrl(item.file_key),
      }))
    );

    return reply.send(items);
  }

  async function uploadMedia(request: any, reply: any) {
    const resolved = await resolveEntity(request, reply, "editor");
    if (!resolved) return;

    const data = await request.file();
    if (!data) {
      return reply.status(400).send({ error: "No file uploaded" });
    }

    const ext = ALL_ALLOWED[data.mimetype];
    if (!ext) {
      return reply.status(400).send({ error: `Unsupported file type: ${data.mimetype}` });
    }

    const fileType = ALLOWED_IMAGE_TYPES[data.mimetype] ? "image" : "video";

    const chunks: Buffer[] = [];
    for await (const chunk of data.file) {
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);

    if (data.file.truncated) {
      return reply.status(413).send({
        error: `File too large. Max size: ${process.env.MAX_FILE_SIZE_MB || 100}MB`,
      });
    }

    const fileKey = `${request.user!.userId}/media/${resolved.entityType}/${resolved.entityId}/${randomUUID()}.${ext}`;
    await fastify.storage.upload(fileKey, buffer, data.mimetype);

    const { count } = await sb()
      .from("media")
      .select("*", { count: "exact", head: true })
      .eq("entity_type", resolved.entityType)
      .eq("entity_id", resolved.entityId);

    const { data: item, error } = await sb()
      .from("media")
      .insert({
        entity_type: resolved.entityType,
        entity_id: resolved.entityId,
        user_id: request.user!.userId,
        file_key: fileKey,
        file_type: fileType,
        mime_type: data.mimetype,
        file_size_bytes: buffer.length,
        display_order: count || 0,
      })
      .select()
      .single();

    if (error) throw error;

    const url = await fastify.storage.getSignedUrl(item.file_key);
    return reply.status(201).send({ ...item, url });
  }

  async function deleteMedia(request: any, reply: any) {
    const { projectId, mediaId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

    if (!access || !hasRole(access.role, "editor")) {
      return reply.status(403).send({ error: "Insufficient permissions" });
    }

    const { data: media } = await sb()
      .from("media")
      .select("file_key, user_id")
      .eq("id", mediaId)
      .single();

    if (!media) {
      return reply.status(404).send({ error: "Media not found" });
    }

    if (media.user_id !== request.user!.userId && access.role !== "owner") {
      return reply.status(403).send({ error: "Can only delete your own media" });
    }

    await fastify.storage.delete(media.file_key);
    await sb().from("media").delete().eq("id", mediaId);

    return reply.status(204).send();
  }

  // Project media
  fastify.get("/projects/:projectId/media", listMedia as any);
  fastify.post("/projects/:projectId/media", uploadMedia as any);
  fastify.delete("/projects/:projectId/media/:mediaId", deleteMedia as any);

  // Song media
  fastify.get("/projects/:projectId/songs/:songId/media", listMedia as any);
  fastify.post("/projects/:projectId/songs/:songId/media", uploadMedia as any);
  fastify.delete("/projects/:projectId/songs/:songId/media/:mediaId", deleteMedia as any);

  // Folder media
  fastify.get("/projects/:projectId/folders/:folderId/media", listMedia as any);
  fastify.post("/projects/:projectId/folders/:folderId/media", uploadMedia as any);
  fastify.delete("/projects/:projectId/folders/:folderId/media/:mediaId", deleteMedia as any);
}
