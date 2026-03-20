import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import fp from "fastify-plugin";
import jwt from "jsonwebtoken";

export interface SupabaseJwtPayload {
  sub: string;
  email?: string;
  role?: string;
  aud?: string;
}

declare module "fastify" {
  interface FastifyRequest {
    user: { userId: string; email: string } | null;
  }
  interface FastifyInstance {
    authenticate: (
      request: FastifyRequest,
      reply: FastifyReply
    ) => Promise<void>;
    optionalAuthenticate: (
      request: FastifyRequest,
      reply: FastifyReply
    ) => Promise<void>;
  }
}

async function authPluginFn(fastify: FastifyInstance) {
  const jwtSecret = process.env.SUPABASE_JWT_SECRET;
  if (!jwtSecret) {
    throw new Error("SUPABASE_JWT_SECRET is required");
  }

  fastify.decorateRequest("user", null);

  fastify.decorate(
    "authenticate",
    async (request: FastifyRequest, reply: FastifyReply) => {
      const authHeader = request.headers.authorization;

      if (!authHeader?.startsWith("Bearer ")) {
        return reply.status(401).send({ error: "Missing or invalid token" });
      }

      try {
        const token = authHeader.slice(7);
        const payload = jwt.verify(token, jwtSecret, {
          algorithms: ["HS256"],
        }) as SupabaseJwtPayload;

        request.user = {
          userId: payload.sub,
          email: payload.email || "",
        };
      } catch {
        return reply.status(401).send({ error: "Invalid or expired token" });
      }
    }
  );

  fastify.decorate(
    "optionalAuthenticate",
    async (request: FastifyRequest, _reply: FastifyReply) => {
      const authHeader = request.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) return;

      try {
        const token = authHeader.slice(7);
        const payload = jwt.verify(token, jwtSecret, {
          algorithms: ["HS256"],
        }) as SupabaseJwtPayload;

        request.user = {
          userId: payload.sub,
          email: payload.email || "",
        };
      } catch {
        // Invalid token on optional route — skip
      }
    }
  );
}

export const authPlugin = fp(authPluginFn);
