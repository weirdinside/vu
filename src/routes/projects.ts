import { FastifyInstance } from "fastify";
import { randomBytes } from "crypto";
import { checkProjectAccess, checkProjectAccessByHash } from "../utils/access.js";

function generateShareHash(): string {
  return randomBytes(9).toString("base64url");
}

export async function projectRoutes(fastify: FastifyInstance) {
  const sb = () => fastify.supabase;

  // List current user's projects
  fastify.get("/projects", {
    onRequest: fastify.authenticate,
    handler: async (request, reply) => {
      const { data: projects, error } = await sb()
        .from("projects")
        .select("*")
        .eq("user_id", request.user!.userId)
        .order("updated_at", { ascending: false });

      if (error) throw error;

      // Get counts for each project
      const enriched = await Promise.all(
        (projects || []).map(async (p) => {
          const { count: songCount } = await sb()
            .from("songs")
            .select("*", { count: "exact", head: true })
            .eq("project_id", p.id);

          const { count: folderCount } = await sb()
            .from("folders")
            .select("*", { count: "exact", head: true })
            .eq("project_id", p.id);

          return {
            ...p,
            song_count: songCount || 0,
            folder_count: folderCount || 0,
            artwork_url: p.artwork_key
              ? await fastify.storage.getSignedUrl(p.artwork_key)
              : null,
          };
        })
      );

      return reply.send(enriched);
    },
  });

  // Get single project (access-controlled)
  fastify.get<{ Params: { id: string } }>("/projects/:id", {
    onRequest: fastify.authenticate,
    handler: async (request, reply) => {
      const { id } = request.params;
      const access = await checkProjectAccess(sb(), id, request.user!.userId);

      if (!access) {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { data: folders } = await sb()
        .from("folders")
        .select("*")
        .eq("project_id", id)
        .order("position")
        .order("created_at");

      const { data: songsData } = await sb()
        .from("songs")
        .select("*")
        .eq("project_id", id)
        .is("folder_id", null)
        .order("position")
        .order("created_at");

      const songs = await Promise.all(
        (songsData || []).map(async (song) => ({
          ...song,
          url: await fastify.storage.getSignedUrl(song.file_key),
          artwork_url: song.artwork_key
            ? await fastify.storage.getSignedUrl(song.artwork_key)
            : null,
        }))
      );

      const artworkUrl = access.project.artwork_key
        ? await fastify.storage.getSignedUrl(access.project.artwork_key)
        : null;

      return reply.send({
        ...access.project,
        artwork_url: artworkUrl,
        role: access.role,
        folders: folders || [],
        songs,
      });
    },
  });

  // View project via share link (no auth required)
  fastify.get<{ Params: { hash: string } }>("/projects/shared/:hash", {
    onRequest: fastify.optionalAuthenticate,
    handler: async (request, reply) => {
      const access = await checkProjectAccessByHash(sb(), request.params.hash);

      if (!access) {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { data: folders } = await sb()
        .from("folders")
        .select("*")
        .eq("project_id", access.project.id)
        .order("position")
        .order("created_at");

      const { data: songsData } = await sb()
        .from("songs")
        .select("*")
        .eq("project_id", access.project.id)
        .is("folder_id", null)
        .order("position")
        .order("created_at");

      const songs = await Promise.all(
        (songsData || []).map(async (song) => ({
          ...song,
          url: await fastify.storage.getSignedUrl(song.file_key),
          artwork_url: song.artwork_key
            ? await fastify.storage.getSignedUrl(song.artwork_key)
            : null,
        }))
      );

      const artworkUrl = access.project.artwork_key
        ? await fastify.storage.getSignedUrl(access.project.artwork_key)
        : null;

      return reply.send({
        ...access.project,
        share_hash: undefined,
        artwork_url: artworkUrl,
        role: "viewer",
        folders: folders || [],
        songs,
      });
    },
  });

  // Create project
  fastify.post<{
    Body: { title: string; description?: string };
  }>("/projects", {
    onRequest: fastify.authenticate,
    schema: {
      body: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
        },
      },
    },
    handler: async (request, reply) => {
      const { title, description } = request.body;
      const userId = request.user!.userId;
      const shareHash = generateShareHash();

      const { data: project, error } = await sb()
        .from("projects")
        .insert({
          user_id: userId,
          title,
          description: description || null,
          share_hash: shareHash,
        })
        .select()
        .single();

      if (error) throw error;

      await sb().from("project_members").insert({
        project_id: project.id,
        user_id: userId,
        role: "owner",
      });

      return reply.status(201).send(project);
    },
  });

  // Update project (owner only)
  fastify.patch<{
    Params: { id: string };
    Body: { title?: string; description?: string };
  }>("/projects/:id", {
    onRequest: fastify.authenticate,
    schema: {
      body: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
        },
      },
    },
    handler: async (request, reply) => {
      const { id } = request.params;
      const access = await checkProjectAccess(sb(), id, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const updates: Record<string, any> = {};
      if (request.body.title !== undefined) updates.title = request.body.title;
      if (request.body.description !== undefined) updates.description = request.body.description;

      if (Object.keys(updates).length === 0) {
        return reply.status(400).send({ error: "No fields to update" });
      }

      const { data, error } = await sb()
        .from("projects")
        .update(updates)
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return reply.send(data);
    },
  });

  // Regenerate share hash (owner only)
  fastify.post<{ Params: { id: string } }>("/projects/:id/reset-share-link", {
    onRequest: fastify.authenticate,
    handler: async (request, reply) => {
      const { id } = request.params;
      const access = await checkProjectAccess(sb(), id, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const newHash = generateShareHash();
      const { data, error } = await sb()
        .from("projects")
        .update({ share_hash: newHash })
        .eq("id", id)
        .select("share_hash")
        .single();

      if (error) throw error;
      return reply.send({ share_hash: data.share_hash });
    },
  });

  // Upload/update project artwork (owner only)
  fastify.post<{ Params: { id: string } }>("/projects/:id/artwork", {
    onRequest: fastify.authenticate,
    handler: async (request, reply) => {
      const { id } = request.params;
      const access = await checkProjectAccess(sb(), id, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const data = await request.file();
      if (!data) {
        return reply.status(400).send({ error: "No file uploaded" });
      }

      const allowedTypes: Record<string, string> = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
      };

      const ext = allowedTypes[data.mimetype];
      if (!ext) {
        return reply.status(400).send({ error: "Unsupported image type" });
      }

      const chunks: Buffer[] = [];
      for await (const chunk of data.file) {
        chunks.push(chunk);
      }
      const buffer = Buffer.concat(chunks);

      if (access.project.artwork_key) {
        await fastify.storage.delete(access.project.artwork_key);
      }

      const fileKey = `${request.user!.userId}/artwork/project/${id}.${ext}`;
      await fastify.storage.upload(fileKey, buffer, data.mimetype);

      const { data: updated, error } = await sb()
        .from("projects")
        .update({ artwork_key: fileKey })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;

      const artworkUrl = await fastify.storage.getSignedUrl(fileKey);
      return reply.send({ ...updated, artwork_url: artworkUrl });
    },
  });

  // Delete project (owner only)
  fastify.delete<{ Params: { id: string } }>("/projects/:id", {
    onRequest: fastify.authenticate,
    handler: async (request, reply) => {
      const { id } = request.params;
      const access = await checkProjectAccess(sb(), id, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      // Collect all R2 keys to delete
      const allKeys: string[] = [];

      if (access.project.artwork_key) allKeys.push(access.project.artwork_key);

      const { data: songs } = await sb()
        .from("songs")
        .select("file_key, artwork_key")
        .eq("project_id", id);

      for (const s of songs || []) {
        allKeys.push(s.file_key);
        if (s.artwork_key) allKeys.push(s.artwork_key);
      }

      const { data: mediaItems } = await sb()
        .from("media")
        .select("file_key, entity_type, entity_id")
        .or(`and(entity_type.eq.project,entity_id.eq.${id}),and(entity_type.eq.folder,entity_id.in.(${
          (await sb().from("folders").select("id").eq("project_id", id)).data?.map((f) => f.id).join(",") || ""
        })),and(entity_type.eq.song,entity_id.in.(${
          songs?.map((s) => s.file_key).length ? (await sb().from("songs").select("id").eq("project_id", id)).data?.map((s) => s.id).join(",") || "" : ""
        }))`);

      for (const m of mediaItems || []) {
        allKeys.push(m.file_key);
      }

      await Promise.all(allKeys.map((key) => fastify.storage.delete(key)));

      // Clean polymorphic data
      const { data: folderIds } = await sb().from("folders").select("id").eq("project_id", id);
      const { data: songIds } = await sb().from("songs").select("id").eq("project_id", id);

      const fIds = folderIds?.map((f) => f.id) || [];
      const sIds = songIds?.map((s) => s.id) || [];

      if (sIds.length > 0) {
        await sb().from("notes").delete().eq("entity_type", "song").in("entity_id", sIds);
        await sb().from("media").delete().eq("entity_type", "song").in("entity_id", sIds);
      }
      if (fIds.length > 0) {
        await sb().from("notes").delete().eq("entity_type", "folder").in("entity_id", fIds);
        await sb().from("media").delete().eq("entity_type", "folder").in("entity_id", fIds);
      }
      await sb().from("notes").delete().eq("entity_type", "project").eq("entity_id", id);
      await sb().from("media").delete().eq("entity_type", "project").eq("entity_id", id);

      // Delete project (songs, folders, members cascade via FK)
      await sb().from("projects").delete().eq("id", id);

      return reply.status(204).send();
    },
  });

  // ── Member management ──

  fastify.get<{ Params: { id: string } }>("/projects/:id/members", {
    onRequest: fastify.authenticate,
    handler: async (request, reply) => {
      const access = await checkProjectAccess(sb(), request.params.id, request.user!.userId);
      if (!access) {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { data: members } = await sb()
        .from("project_members")
        .select("user_id, role, created_at")
        .eq("project_id", request.params.id)
        .order("created_at");

      // Enrich with profile data
      const enriched = await Promise.all(
        (members || []).map(async (m) => {
          const { data: profile } = await sb()
            .from("user_profiles")
            .select("display_name, avatar_url")
            .eq("user_id", m.user_id)
            .single();

          return { ...m, ...profile };
        })
      );

      return reply.send(enriched);
    },
  });

  fastify.post<{
    Params: { id: string };
    Body: { user_id: string; role?: string };
  }>("/projects/:id/members", {
    onRequest: fastify.authenticate,
    schema: {
      body: {
        type: "object",
        required: ["user_id"],
        properties: {
          user_id: { type: "string", format: "uuid" },
          role: { type: "string", enum: ["editor", "viewer"], default: "viewer" },
        },
      },
    },
    handler: async (request, reply) => {
      const access = await checkProjectAccess(sb(), request.params.id, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(403).send({ error: "Only the project owner can invite members" });
      }

      const { user_id: inviteeId, role = "viewer" } = request.body;

      const { data, error } = await sb()
        .from("project_members")
        .insert({
          project_id: request.params.id,
          user_id: inviteeId,
          role,
          invited_by: request.user!.userId,
        })
        .select()
        .single();

      if (error) {
        if (error.code === "23505") {
          return reply.status(409).send({ error: "User is already a member" });
        }
        throw error;
      }

      return reply.status(201).send(data);
    },
  });

  fastify.patch<{
    Params: { id: string; userId: string };
    Body: { role: string };
  }>("/projects/:id/members/:userId", {
    onRequest: fastify.authenticate,
    schema: {
      body: {
        type: "object",
        required: ["role"],
        properties: {
          role: { type: "string", enum: ["editor", "viewer"] },
        },
      },
    },
    handler: async (request, reply) => {
      const { id, userId: targetUserId } = request.params;
      const access = await checkProjectAccess(sb(), id, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(403).send({ error: "Only the project owner can change roles" });
      }

      if (targetUserId === request.user!.userId) {
        return reply.status(400).send({ error: "Cannot change your own role" });
      }

      const { data, error } = await sb()
        .from("project_members")
        .update({ role: request.body.role })
        .eq("project_id", id)
        .eq("user_id", targetUserId)
        .neq("role", "owner")
        .select()
        .single();

      if (error || !data) {
        return reply.status(404).send({ error: "Member not found" });
      }

      return reply.send(data);
    },
  });

  fastify.delete<{
    Params: { id: string; userId: string };
  }>("/projects/:id/members/:userId", {
    onRequest: fastify.authenticate,
    handler: async (request, reply) => {
      const { id, userId: targetUserId } = request.params;
      const access = await checkProjectAccess(sb(), id, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(403).send({ error: "Only the project owner can remove members" });
      }

      if (targetUserId === request.user!.userId) {
        return reply.status(400).send({ error: "Cannot remove yourself" });
      }

      const { data } = await sb()
        .from("project_members")
        .delete()
        .eq("project_id", id)
        .eq("user_id", targetUserId)
        .neq("role", "owner")
        .select("id")
        .single();

      if (!data) {
        return reply.status(404).send({ error: "Member not found" });
      }

      return reply.status(204).send();
    },
  });
}
