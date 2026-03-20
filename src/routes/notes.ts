import { FastifyInstance } from "fastify";
import { checkProjectAccess, checkFolderInProject, hasRole } from "../utils/access.js";

export async function noteRoutes(fastify: FastifyInstance) {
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

  const noteBodySchema = {
    type: "object" as const,
    required: ["content"],
    properties: {
      content: { type: "string", minLength: 1, maxLength: 10000 },
      visibility: { type: "string", enum: ["shared", "private"], default: "shared" },
    },
  };

  const noteUpdateSchema = {
    type: "object" as const,
    properties: {
      content: { type: "string", minLength: 1, maxLength: 10000 },
      visibility: { type: "string", enum: ["shared", "private"] },
    },
  };

  async function listNotes(request: any, reply: any) {
    const resolved = await resolveEntity(request, reply);
    if (!resolved) return;

    const { data: notes } = await sb()
      .from("notes")
      .select("*")
      .eq("entity_type", resolved.entityType)
      .eq("entity_id", resolved.entityId)
      .or(`visibility.eq.shared,user_id.eq.${request.user!.userId}`)
      .order("created_at");

    const enriched = await Promise.all(
      (notes || []).map(async (n) => {
        const { data: profile } = await sb()
          .from("user_profiles")
          .select("display_name")
          .eq("user_id", n.user_id)
          .single();

        return { ...n, author_display_name: profile?.display_name || null };
      })
    );

    return reply.send(enriched);
  }

  async function createNote(request: any, reply: any) {
    const resolved = await resolveEntity(request, reply, "editor");
    if (!resolved) return;

    const { content, visibility = "shared" } = request.body;

    const { data, error } = await sb()
      .from("notes")
      .insert({
        entity_type: resolved.entityType,
        entity_id: resolved.entityId,
        user_id: request.user!.userId,
        content,
        visibility,
      })
      .select()
      .single();

    if (error) throw error;
    return reply.status(201).send(data);
  }

  async function updateNote(request: any, reply: any) {
    const { projectId, noteId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

    if (!access || !hasRole(access.role, "editor")) {
      return reply.status(403).send({ error: "Insufficient permissions" });
    }

    const { data: note } = await sb()
      .from("notes")
      .select("*")
      .eq("id", noteId)
      .single();

    if (!note) {
      return reply.status(404).send({ error: "Note not found" });
    }

    if (note.user_id !== request.user!.userId && access.role !== "owner") {
      return reply.status(403).send({ error: "Can only edit your own notes" });
    }

    const { content, visibility } = request.body;
    const updates: Record<string, any> = {};

    if (content !== undefined) updates.content = content;
    if (visibility !== undefined) updates.visibility = visibility;

    if (Object.keys(updates).length === 0) {
      return reply.status(400).send({ error: "No fields to update" });
    }

    const { data, error } = await sb()
      .from("notes")
      .update(updates)
      .eq("id", noteId)
      .select()
      .single();

    if (error) throw error;
    return reply.send(data);
  }

  async function deleteNote(request: any, reply: any) {
    const { projectId, noteId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

    if (!access || !hasRole(access.role, "editor")) {
      return reply.status(403).send({ error: "Insufficient permissions" });
    }

    const { data: note } = await sb()
      .from("notes")
      .select("user_id")
      .eq("id", noteId)
      .single();

    if (!note) {
      return reply.status(404).send({ error: "Note not found" });
    }

    if (note.user_id !== request.user!.userId && access.role !== "owner") {
      return reply.status(403).send({ error: "Can only delete your own notes" });
    }

    await sb().from("notes").delete().eq("id", noteId);
    return reply.status(204).send();
  }

  // Project notes
  fastify.get("/projects/:projectId/notes", listNotes as any);
  fastify.post("/projects/:projectId/notes", { schema: { body: noteBodySchema }, handler: createNote });
  fastify.patch("/projects/:projectId/notes/:noteId", { schema: { body: noteUpdateSchema }, handler: updateNote });
  fastify.delete("/projects/:projectId/notes/:noteId", deleteNote as any);

  // Song notes
  fastify.get("/projects/:projectId/songs/:songId/notes", listNotes as any);
  fastify.post("/projects/:projectId/songs/:songId/notes", { schema: { body: noteBodySchema }, handler: createNote });
  fastify.patch("/projects/:projectId/songs/:songId/notes/:noteId", { schema: { body: noteUpdateSchema }, handler: updateNote });
  fastify.delete("/projects/:projectId/songs/:songId/notes/:noteId", deleteNote as any);

  // Folder notes
  fastify.get("/projects/:projectId/folders/:folderId/notes", listNotes as any);
  fastify.post("/projects/:projectId/folders/:folderId/notes", { schema: { body: noteBodySchema }, handler: createNote });
  fastify.patch("/projects/:projectId/folders/:folderId/notes/:noteId", { schema: { body: noteUpdateSchema }, handler: updateNote });
  fastify.delete("/projects/:projectId/folders/:folderId/notes/:noteId", deleteNote as any);
}
