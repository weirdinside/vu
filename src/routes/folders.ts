import { FastifyInstance } from "fastify";
import { checkProjectAccess, checkFolderInProject } from "../utils/access.js";

// Walk folder tree in JS to find all descendant IDs
async function getDescendantFolderIds(
  supabase: any,
  projectId: string,
  rootFolderId: string
): Promise<string[]> {
  const { data: allFolders } = await supabase
    .from("folders")
    .select("id, parent_folder_id")
    .eq("project_id", projectId);

  const ids: string[] = [rootFolderId];
  const queue = [rootFolderId];

  while (queue.length > 0) {
    const parentId = queue.shift()!;
    for (const f of allFolders || []) {
      if (f.parent_folder_id === parentId && !ids.includes(f.id)) {
        ids.push(f.id);
        queue.push(f.id);
      }
    }
  }

  return ids;
}

export async function folderRoutes(fastify: FastifyInstance) {
  const sb = () => fastify.supabase;

  fastify.addHook("onRequest", fastify.authenticate);

  // List folders
  fastify.get<{
    Params: { projectId: string };
    Querystring: { parent_id?: string };
  }>("/projects/:projectId/folders", async (request, reply) => {
    const { projectId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
    if (!access) return reply.status(404).send({ error: "Project not found" });

    const { parent_id } = request.query;

    let query = sb()
      .from("folders")
      .select("*")
      .eq("project_id", projectId)
      .order("position")
      .order("created_at");

    if (parent_id === "root") {
      query = query.is("parent_folder_id", null);
    } else if (parent_id) {
      query = query.eq("parent_folder_id", parent_id);
    }

    const { data: folders } = await query;

    // Enrich with counts
    const enriched = await Promise.all(
      (folders || []).map(async (f) => {
        const { count: songCount } = await sb()
          .from("songs")
          .select("*", { count: "exact", head: true })
          .eq("folder_id", f.id);

        const { count: subfolderCount } = await sb()
          .from("folders")
          .select("*", { count: "exact", head: true })
          .eq("parent_folder_id", f.id);

        return { ...f, song_count: songCount || 0, subfolder_count: subfolderCount || 0 };
      })
    );

    return reply.send(enriched);
  });

  // Get single folder with children
  fastify.get<{
    Params: { projectId: string; folderId: string };
  }>("/projects/:projectId/folders/:folderId", async (request, reply) => {
    const { projectId, folderId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
    if (!access) return reply.status(404).send({ error: "Project not found" });

    const { data: folder } = await sb()
      .from("folders")
      .select("*")
      .eq("id", folderId)
      .eq("project_id", projectId)
      .single();

    if (!folder) return reply.status(404).send({ error: "Folder not found" });

    const { data: subFolders } = await sb()
      .from("folders")
      .select("*")
      .eq("parent_folder_id", folderId)
      .order("position")
      .order("created_at");

    // Enrich sub-folders with counts
    const enrichedFolders = await Promise.all(
      (subFolders || []).map(async (f) => {
        const { count: songCount } = await sb()
          .from("songs")
          .select("*", { count: "exact", head: true })
          .eq("folder_id", f.id);

        const { count: subfolderCount } = await sb()
          .from("folders")
          .select("*", { count: "exact", head: true })
          .eq("parent_folder_id", f.id);

        return { ...f, song_count: songCount || 0, subfolder_count: subfolderCount || 0 };
      })
    );

    const { data: songsData } = await sb()
      .from("songs")
      .select("*")
      .eq("folder_id", folderId)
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

    return reply.send({ ...folder, folders: enrichedFolders, songs });
  });

  // Create folder (owner only)
  fastify.post<{
    Params: { projectId: string };
    Body: { title: string; parent_folder_id?: string };
  }>("/projects/:projectId/folders", {
    schema: {
      body: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          parent_folder_id: { type: "string" },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { title, parent_folder_id } = request.body;

      if (parent_folder_id) {
        if (!(await checkFolderInProject(sb(), parent_folder_id, projectId))) {
          return reply.status(400).send({ error: "Parent folder not found in project" });
        }
      }

      const { count } = await sb()
        .from("folders")
        .select("*", { count: "exact", head: true })
        .eq("project_id", projectId)
        .is("parent_folder_id", parent_folder_id || null);

      const { data, error } = await sb()
        .from("folders")
        .insert({
          project_id: projectId,
          parent_folder_id: parent_folder_id || null,
          title,
          position: count || 0,
        })
        .select()
        .single();

      if (error) throw error;
      return reply.status(201).send(data);
    },
  });

  // Update folder (owner only)
  fastify.patch<{
    Params: { projectId: string; folderId: string };
    Body: { title?: string; parent_folder_id?: string | null; position?: number };
  }>("/projects/:projectId/folders/:folderId", {
    schema: {
      body: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          parent_folder_id: { type: ["string", "null"] },
          position: { type: "integer", minimum: 0 },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId, folderId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { title, parent_folder_id, position } = request.body;
      const updates: Record<string, any> = {};

      if (title !== undefined) updates.title = title;
      if (position !== undefined) updates.position = position;

      if (parent_folder_id !== undefined) {
        if (parent_folder_id === folderId) {
          return reply.status(400).send({ error: "Cannot move folder into itself" });
        }
        if (parent_folder_id !== null) {
          if (!(await checkFolderInProject(sb(), parent_folder_id, projectId))) {
            return reply.status(400).send({ error: "Parent folder not found in project" });
          }
          // Check for circular reference
          const descendants = await getDescendantFolderIds(sb(), projectId, folderId);
          if (descendants.includes(parent_folder_id)) {
            return reply.status(400).send({ error: "Cannot create circular folder structure" });
          }
        }
        updates.parent_folder_id = parent_folder_id;
      }

      if (Object.keys(updates).length === 0) {
        return reply.status(400).send({ error: "No fields to update" });
      }

      const { data, error } = await sb()
        .from("folders")
        .update(updates)
        .eq("id", folderId)
        .eq("project_id", projectId)
        .select()
        .single();

      if (error || !data) {
        return reply.status(404).send({ error: "Folder not found" });
      }

      return reply.send(data);
    },
  });

  // Delete folder (owner only, cascades)
  fastify.delete<{
    Params: { projectId: string; folderId: string };
  }>("/projects/:projectId/folders/:folderId", async (request, reply) => {
    const { projectId, folderId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
    if (!access || access.role !== "owner") {
      return reply.status(404).send({ error: "Project not found" });
    }

    if (!(await checkFolderInProject(sb(), folderId, projectId))) {
      return reply.status(404).send({ error: "Folder not found" });
    }

    // Get all descendant folder IDs
    const folderIds = await getDescendantFolderIds(sb(), projectId, folderId);

    // Get all songs in the folder tree
    const { data: songs } = await sb()
      .from("songs")
      .select("id, file_key, artwork_key")
      .in("folder_id", folderIds);

    const songIds = (songs || []).map((s) => s.id);

    // Collect R2 keys
    const allKeys: string[] = [];
    for (const s of songs || []) {
      allKeys.push(s.file_key);
      if (s.artwork_key) allKeys.push(s.artwork_key);
    }

    // Song media
    if (songIds.length > 0) {
      const { data: songMedia } = await sb()
        .from("media")
        .select("file_key")
        .eq("entity_type", "song")
        .in("entity_id", songIds);
      for (const m of songMedia || []) allKeys.push(m.file_key);
    }

    // Folder media
    const { data: folderMedia } = await sb()
      .from("media")
      .select("file_key")
      .eq("entity_type", "folder")
      .in("entity_id", folderIds);
    for (const m of folderMedia || []) allKeys.push(m.file_key);

    // Delete R2 files
    await Promise.all(allKeys.map((key) => fastify.storage.delete(key)));

    // Clean polymorphic data
    if (songIds.length > 0) {
      await sb().from("notes").delete().eq("entity_type", "song").in("entity_id", songIds);
      await sb().from("media").delete().eq("entity_type", "song").in("entity_id", songIds);
    }
    await sb().from("notes").delete().eq("entity_type", "folder").in("entity_id", folderIds);
    await sb().from("media").delete().eq("entity_type", "folder").in("entity_id", folderIds);

    // Delete folder (songs and sub-folders cascade via FK)
    await sb().from("folders").delete().eq("id", folderId);

    return reply.status(204).send();
  });

  // Reorder folders
  fastify.put<{
    Params: { projectId: string };
    Body: { folderIds: string[] };
  }>("/projects/:projectId/folders/reorder", {
    schema: {
      body: {
        type: "object",
        required: ["folderIds"],
        properties: {
          folderIds: { type: "array", items: { type: "string" } },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);
      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { folderIds } = request.body;
      for (let i = 0; i < folderIds.length; i++) {
        await sb()
          .from("folders")
          .update({ position: i })
          .eq("id", folderIds[i])
          .eq("project_id", projectId);
      }

      return reply.send({ success: true });
    },
  });
}
