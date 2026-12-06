import {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import {
  mkdir,
  writeFile,
  readFile,
  readdir,
  lstat,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { dataRoot } from "./db.js";
const bucket = process.env.S3_BUCKET || "atoms";
const s3 = process.env.S3_ENDPOINT
  ? new S3Client({
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION || "us-east-1",
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY!,
        secretAccessKey: process.env.S3_SECRET_KEY!,
      },
    })
  : null;
function safe(key: string) {
  if (
    !/^[a-zA-Z0-9_./-]+$/.test(key) ||
    key.includes("..") ||
    key.startsWith("/")
  )
    throw Error("非法对象路径");
  return path.join(dataRoot, "objects", key);
}
export async function initStore() {
  if (s3) {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      if (process.env.S3_CREATE_BUCKET === "true")
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
      else throw Error("对象存储桶不可用");
    }
  }
}
export async function put(
  key: string,
  body: Buffer | string,
  mime = "application/octet-stream",
) {
  safe(key);
  if (s3)
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: mime,
      }),
    );
  else {
    const p = safe(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, body);
  }
}
export async function get(key: string): Promise<Buffer> {
  safe(key);
  if (!s3) return readFile(safe(key));
  const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return Buffer.from(await r.Body!.transformToByteArray());
}

export interface StoredObject {
  key: string;
  modifiedAt: Date;
}
/** Bounded pages; local enumeration never follows symbolic links. */
export async function* listObjects(): AsyncGenerator<StoredObject> {
  if (s3) {
    let token: string | undefined;
    do {
      const page = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          ContinuationToken: token,
          MaxKeys: 500,
        }),
      );
      for (const object of page.Contents || [])
        if (object.Key && object.LastModified)
          yield { key: object.Key, modifiedAt: object.LastModified };
      if (page.IsTruncated && !page.NextContinuationToken)
        throw Error("对象分页缺少游标");
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  } else {
    const base = path.join(dataRoot, "objects");
    async function* walk(dir: string): AsyncGenerator<StoredObject> {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(file);
        else if (entry.isFile()) {
          const stat = await lstat(file);
          if (!stat.isSymbolicLink())
            yield {
              key: path.relative(base, file).split(path.sep).join("/"),
              modifiedAt: stat.mtime,
            };
        }
      }
    }
    yield* walk(base);
  }
}
/** Maintenance only; callers must hold reference locks and apply the orphan policy. */
export async function deleteObject(key: string) {
  const file = safe(key);
  if (s3) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  else {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink())
        throw Error("拒绝删除非普通对象");
      await unlink(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
}
