import { FastifyInstance } from "fastify";

export async function profileRoutes(fastify: FastifyInstance) {
  const sb = () => fastify.supabase;

  fastify.addHook("onRequest", fastify.authenticate);

  // Get current user profile (upserts on first access)
  fastify.get("/profile", async (request, reply) => {
    const userId = request.user!.userId;

    const { data: existing } = await sb()
      .from("user_profiles")
      .select("*")
      .eq("user_id", userId)
      .single();

    if (existing) return reply.send(existing);

    const { data, error } = await sb()
      .from("user_profiles")
      .insert({ user_id: userId })
      .select()
      .single();

    if (error) throw error;
    return reply.send(data);
  });

  // Update profile
  fastify.patch<{
    Body: { display_name?: string; avatar_url?: string };
  }>("/profile", {
    schema: {
      body: {
        type: "object",
        properties: {
          display_name: { type: "string", maxLength: 100 },
          avatar_url: { type: "string", maxLength: 500 },
        },
      },
    },
    handler: async (request, reply) => {
      const userId = request.user!.userId;
      const { display_name, avatar_url } = request.body;

      const updates: Record<string, any> = {};
      if (display_name !== undefined) updates.display_name = display_name;
      if (avatar_url !== undefined) updates.avatar_url = avatar_url;

      if (Object.keys(updates).length === 0) {
        return reply.status(400).send({ error: "No fields to update" });
      }

      const { data, error } = await sb()
        .from("user_profiles")
        .update(updates)
        .eq("user_id", userId)
        .select()
        .single();

      if (error || !data) {
        // Profile doesn't exist yet — create it
        const { data: inserted, error: insertErr } = await sb()
          .from("user_profiles")
          .insert({ user_id: userId, ...updates })
          .select()
          .single();

        if (insertErr) throw insertErr;
        return reply.send(inserted);
      }

      return reply.send(data);
    },
  });
}
