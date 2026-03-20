import { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { checkProjectAccess } from "../utils/access.js";

const PINTEREST_API = "https://api.pinterest.com/v5";
const CACHE_TTL_MS = 5 * 60 * 1000;

const cache = new Map<string, { data: any; time: number }>();

function cacheGet(key: string) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.time > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function cacheSet(key: string, data: any) {
  cache.set(key, { data, time: Date.now() });
}

async function pinterestFetchAll(
  path: string,
  token: string,
  params: Record<string, string> = {}
) {
  const all: any[] = [];
  let bookmark: string | null = null;

  do {
    const qs = new URLSearchParams({ page_size: "25", ...params });
    if (bookmark) qs.set("bookmark", bookmark);

    const res = await fetch(`${PINTEREST_API}${path}?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      const text = await res.text();
      const err: any = new Error(text);
      err.statusCode = res.status;
      throw err;
    }

    const data = await res.json();
    all.push(...(data.items || []));
    bookmark = data.bookmark || null;
  } while (bookmark);

  return all;
}

export async function pinterestRoutes(fastify: FastifyInstance) {
  const sb = () => fastify.supabase;

  fastify.addHook("onRequest", fastify.authenticate);

  // Exchange OAuth code for access token, store in user_profiles
  fastify.post<{
    Body: { code: string; redirect_uri: string };
  }>("/pinterest/connect", {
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
      const { code, redirect_uri } = request.body;
      const appId = process.env.PINTEREST_APP_ID;
      const appSecret = process.env.PINTEREST_APP_SECRET;

      if (!appId || !appSecret) {
        return reply.status(500).send({ error: "Pinterest not configured" });
      }

      const credentials = Buffer.from(`${appId}:${appSecret}`).toString("base64");

      const pRes = await fetch(`${PINTEREST_API}/oauth/token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${credentials}`,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri,
        }),
      });

      if (!pRes.ok) {
        const text = await pRes.text();
        return reply.status(pRes.status).send({ error: text });
      }

      const data = await pRes.json();

      const expiresAt = data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;

      await sb()
        .from("user_profiles")
        .upsert({
          user_id: request.user!.userId,
          pinterest_access_token: data.access_token,
          pinterest_refresh_token: data.refresh_token || null,
          pinterest_token_expires_at: expiresAt,
        }, { onConflict: "user_id" });

      return reply.send({ connected: true });
    },
  });

  // Check Pinterest connection status
  fastify.get("/pinterest/status", async (request, reply) => {
    const { data: profile } = await sb()
      .from("user_profiles")
      .select("pinterest_access_token, pinterest_token_expires_at")
      .eq("user_id", request.user!.userId)
      .single();

    if (!profile || !profile.pinterest_access_token) {
      return reply.send({ connected: false });
    }

    const expired =
      profile.pinterest_token_expires_at &&
      new Date(profile.pinterest_token_expires_at) < new Date();

    return reply.send({ connected: !expired });
  });

  // Helper: get user's Pinterest token
  async function getPinterestToken(userId: string): Promise<string | null> {
    const { data: profile } = await sb()
      .from("user_profiles")
      .select("pinterest_access_token")
      .eq("user_id", userId)
      .single();

    return profile?.pinterest_access_token || null;
  }

  // List boards
  fastify.get("/pinterest/boards", async (request, reply) => {
    const token = await getPinterestToken(request.user!.userId);
    if (!token) {
      return reply.status(401).send({ error: "Pinterest not connected" });
    }

    const cacheKey = `boards:${request.user!.userId}`;
    const cached = cacheGet(cacheKey);
    if (cached) return reply.send(cached);

    try {
      const boards = await pinterestFetchAll("/boards", token, { privacy: "ALL" });
      cacheSet(cacheKey, boards);
      return reply.send(boards);
    } catch (err: any) {
      return reply.status(err.statusCode || 500).send({ error: err.message });
    }
  });

  // List pins on a board
  fastify.get<{
    Params: { boardId: string };
  }>("/pinterest/boards/:boardId/pins", async (request, reply) => {
    const token = await getPinterestToken(request.user!.userId);
    if (!token) {
      return reply.status(401).send({ error: "Pinterest not connected" });
    }

    const { boardId } = request.params;
    const cacheKey = `pins:${request.user!.userId}:${boardId}`;
    const cached = cacheGet(cacheKey);
    if (cached) return reply.send(cached);

    try {
      const pins = await pinterestFetchAll(`/boards/${boardId}/pins`, token);
      cacheSet(cacheKey, pins);
      return reply.send(pins);
    } catch (err: any) {
      return reply.status(err.statusCode || 500).send({ error: err.message });
    }
  });

  // Link a Pinterest board to a project
  fastify.post<{
    Params: { projectId: string };
    Body: { board_id: string; board_name?: string };
  }>("/projects/:projectId/pinterest/link", {
    schema: {
      body: {
        type: "object",
        required: ["board_id"],
        properties: {
          board_id: { type: "string" },
          board_name: { type: "string" },
        },
      },
    },
    handler: async (request, reply) => {
      const { projectId } = request.params;
      const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

      if (!access || access.role !== "owner") {
        return reply.status(404).send({ error: "Project not found" });
      }

      const { board_id, board_name } = request.body;

      const { data, error } = await sb()
        .from("pinterest_board_links")
        .upsert({
          project_id: projectId,
          user_id: request.user!.userId,
          board_id,
          board_name: board_name || null,
        }, { onConflict: "project_id,board_id" })
        .select()
        .single();

      if (error) throw error;
      return reply.status(201).send(data);
    },
  });

  // Unlink Pinterest board
  fastify.delete<{
    Params: { projectId: string };
  }>("/projects/:projectId/pinterest/link", async (request, reply) => {
    const { projectId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

    if (!access || access.role !== "owner") {
      return reply.status(404).send({ error: "Project not found" });
    }

    await sb()
      .from("pinterest_board_links")
      .delete()
      .eq("project_id", projectId)
      .eq("user_id", request.user!.userId);

    return reply.status(204).send();
  });

  // Sync pins from linked board → download images → upload to R2 → insert media rows
  fastify.post<{
    Params: { projectId: string };
  }>("/projects/:projectId/pinterest/sync", async (request, reply) => {
    const { projectId } = request.params;
    const access = await checkProjectAccess(sb(), projectId, request.user!.userId);

    if (!access || access.role !== "owner") {
      return reply.status(404).send({ error: "Project not found" });
    }

    const token = await getPinterestToken(request.user!.userId);
    if (!token) {
      return reply.status(401).send({ error: "Pinterest not connected" });
    }

    const { data: link } = await sb()
      .from("pinterest_board_links")
      .select("*")
      .eq("project_id", projectId)
      .single();

    if (!link) {
      return reply.status(400).send({ error: "No Pinterest board linked" });
    }

    const boardId = link.board_id;

    // Fetch pins
    const pins = await pinterestFetchAll(`/boards/${boardId}/pins`, token);

    // Get existing source_urls to avoid duplicates
    const { data: existingMedia } = await sb()
      .from("media")
      .select("source_url")
      .eq("entity_type", "project")
      .eq("entity_id", projectId)
      .eq("source", "pinterest");

    const existingUrls = new Set((existingMedia || []).map((r) => r.source_url));

    let imported = 0;

    for (const pin of pins) {
      const imageUrl =
        pin.media?.images?.["1200x"]?.url ||
        pin.media?.images?.["600x"]?.url ||
        pin.media?.images?.originals?.url;

      if (!imageUrl || existingUrls.has(imageUrl)) continue;

      try {
        const imgRes = await fetch(imageUrl);
        if (!imgRes.ok) continue;

        const buffer = Buffer.from(await imgRes.arrayBuffer());
        const contentType = imgRes.headers.get("content-type") || "image/jpeg";
        const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";

        const fileKey = `${request.user!.userId}/media/project/${projectId}/${randomUUID()}.${ext}`;
        await fastify.storage.upload(fileKey, buffer, contentType);

        const { count } = await sb()
          .from("media")
          .select("*", { count: "exact", head: true })
          .eq("entity_type", "project")
          .eq("entity_id", projectId);

        await sb()
          .from("media")
          .insert({
            entity_type: "project",
            entity_id: projectId,
            user_id: request.user!.userId,
            file_key: fileKey,
            file_type: "image",
            mime_type: contentType,
            file_size_bytes: buffer.length,
            display_order: count || 0,
            source: "pinterest",
            source_url: imageUrl,
          });

        imported++;
      } catch {
        // Skip individual pin failures
      }
    }

    // Update last_synced_at
    await sb()
      .from("pinterest_board_links")
      .update({ last_synced_at: new Date().toISOString() })
      .eq("project_id", projectId)
      .eq("board_id", boardId);

    return reply.send({ imported, total_pins: pins.length });
  });
}
