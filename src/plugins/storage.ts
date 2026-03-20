import { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface StorageClient {
  upload(key: string, body: Buffer, contentType: string): Promise<void>;
  getSignedUrl(key: string, expiresIn?: number): Promise<string>;
  delete(key: string): Promise<void>;
}

declare module "fastify" {
  interface FastifyInstance {
    storage: StorageClient;
  }
}

async function storagePluginFn(fastify: FastifyInstance) {
  const s3 = new S3Client({
    region: process.env.B2_REGION || "us-west-004",
    endpoint: `https://s3.${process.env.B2_REGION || "us-west-004"}.backblazeb2.com`,
    credentials: {
      accessKeyId: process.env.B2_APPLICATION_KEY_ID!,
      secretAccessKey: process.env.B2_APPLICATION_KEY!,
    },
  });

  const bucket = process.env.B2_BUCKET_NAME!;

  const storage: StorageClient = {
    async upload(key: string, body: Buffer, contentType: string) {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        })
      );
    },

    async getSignedUrl(key: string, expiresIn = 3600) {
      if (process.env.CDN_URL) {
        return `${process.env.CDN_URL}/${key}`;
      }

      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      });
      return getSignedUrl(s3, command, { expiresIn });
    },

    async delete(key: string) {
      await s3.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        })
      );
    },
  };

  fastify.decorate("storage", storage);
  fastify.log.info("B2 storage connected");
}

export const storagePlugin = fp(storagePluginFn);
