import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import "dotenv/config";

import { storagePlugin } from "./plugins/storage.js";
import { authPlugin } from "./plugins/auth.js";
import { supabasePlugin } from "./plugins/supabase.js";
import { authRoutes } from "./routes/auth.js";
import { projectRoutes } from "./routes/projects.js";
import { songRoutes } from "./routes/songs.js";
import { folderRoutes } from "./routes/folders.js";
import { profileRoutes } from "./routes/profile.js";
import { noteRoutes } from "./routes/notes.js";
import { mediaRoutes } from "./routes/media.js";
import { pinterestRoutes } from "./routes/pinterest.js";
import { importRoutes } from "./routes/imports.js";

const fastify = Fastify({
  logger: {
    level: process.env.NODE_ENV === "production" ? "info" : "debug",
  },
});

async function start() {
  // CORS
  await fastify.register(cors, {
    origin: process.env.CORS_ORIGIN || "http://localhost:3000",
    credentials: true,
  });

  // Rate limiting
  await fastify.register(rateLimit, {
    max: 100,
    timeWindow: "1 minute",
  });

  // Multipart file uploads
  const maxFileSize = parseInt(process.env.MAX_FILE_SIZE_MB || "100") * 1024 * 1024;
  await fastify.register(multipart, {
    limits: {
      fileSize: maxFileSize,
    },
  });

  // Plugins
  await fastify.register(storagePlugin);
  await fastify.register(supabasePlugin);
  await fastify.register(authPlugin);

  // Routes
  await fastify.register(authRoutes);
  await fastify.register(projectRoutes);
  await fastify.register(songRoutes);
  await fastify.register(folderRoutes);
  await fastify.register(profileRoutes);
  await fastify.register(noteRoutes);
  await fastify.register(mediaRoutes);
  await fastify.register(pinterestRoutes);
  await fastify.register(importRoutes);

  // Health check
  fastify.get("/health", async () => {
    return { status: "ok", timestamp: new Date().toISOString() };
  });

  // Start
  const port = parseInt(process.env.PORT || "4000");
  const host = process.env.HOST || "0.0.0.0";

  await fastify.listen({ port, host });
  fastify.log.info(`Server running on http://${host}:${port}`);
}

start().catch((err) => {
  fastify.log.error(err);
  process.exit(1);
});
