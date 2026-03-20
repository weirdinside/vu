import { FastifyInstance } from "fastify";

export async function authRoutes(fastify: FastifyInstance) {
  fastify.post<{
    Body: { email: string; password: string; inviteCode: string; displayName?: string };
  }>("/auth/signup", {
    schema: {
      body: {
        type: "object",
        required: ["email", "password", "inviteCode"],
        properties: {
          email: { type: "string", format: "email" },
          password: { type: "string", minLength: 8 },
          inviteCode: { type: "string" },
          displayName: { type: "string" },
        },
      },
    },
    handler: async (request, reply) => {
      const { email, password, inviteCode, displayName } = request.body;

      const validCode = process.env.INVITE_CODE;
      if (!validCode || inviteCode !== validCode) {
        return reply.status(403).send({ error: "Invalid invite code" });
      }

      const { data, error } = await fastify.supabase.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: displayName },
        },
      });

      if (error) {
        return reply.status(error.status || 400).send({ error: error.message });
      }

      return reply.status(201).send({
        user: {
          id: data.user!.id,
          email: data.user!.email,
          displayName: data.user!.user_metadata?.display_name,
        },
        token: data.session?.access_token,
        refreshToken: data.session?.refresh_token,
      });
    },
  });

  fastify.post<{
    Body: { email: string; password: string };
  }>("/auth/login", {
    schema: {
      body: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: { type: "string", format: "email" },
          password: { type: "string" },
        },
      },
    },
    handler: async (request, reply) => {
      const { email, password } = request.body;

      const { data, error } = await fastify.supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        return reply.status(401).send({ error: "Invalid email or password" });
      }

      return reply.send({
        user: {
          id: data.user.id,
          email: data.user.email,
          displayName: data.user.user_metadata?.display_name,
        },
        token: data.session.access_token,
        refreshToken: data.session.refresh_token,
      });
    },
  });

  fastify.post<{
    Body: { email: string };
  }>("/auth/reset-password", {
    schema: {
      body: {
        type: "object",
        required: ["email"],
        properties: {
          email: { type: "string", format: "email" },
        },
      },
    },
    handler: async (request, reply) => {
      const { email } = request.body;

      const { error } = await fastify.supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${process.env.CORS_ORIGIN}/reset-password`,
      });

      if (error) {
        return reply.status(400).send({ error: error.message });
      }

      return reply.send({ ok: true });
    },
  });

  fastify.get("/auth/me", {
    onRequest: [fastify.authenticate],
    handler: async (request, reply) => {
      const { data, error } = await fastify.supabase.auth.admin.getUserById(
        request.user!.userId
      );

      if (error || !data.user) {
        return reply.status(404).send({ error: "User not found" });
      }

      return reply.send({
        id: data.user.id,
        email: data.user.email,
        displayName: data.user.user_metadata?.display_name,
        createdAt: data.user.created_at,
      });
    },
  });
}
