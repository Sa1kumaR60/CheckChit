const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const KEY_PATTERN = /^(s3\/)?avatars\/users\/([1-9]\d*)\/[a-f0-9]{32}\.webp$(?![\s\S])/;
const DEFAULT_ROOT = path.resolve(__dirname, "../uploads");

function parseKey(key) {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) {
    throw new Error("Invalid avatar storage key");
  }
  return { provider: key.startsWith("s3/") ? "s3" : "local", objectKey: key.replace(/^s3\//, "") };
}

function createAvatarStorage({ env = process.env, s3Client, root = env.AVATAR_LOCAL_DIR || DEFAULT_ROOT } = {}) {
  const provider = env.AVATAR_STORAGE_PROVIDER || "local";
  if (!["local", "s3"].includes(provider)) throw new Error("Invalid AVATAR_STORAGE_PROVIDER");
  if (provider === "s3" && !env.AVATAR_S3_BUCKET) throw new Error("AVATAR_S3_BUCKET is required");
  if (env.NODE_ENV === "production" && provider === "local" && env.AVATAR_LOCAL_PERSISTENT !== "true") {
    throw new Error("Production local avatar storage requires AVATAR_LOCAL_PERSISTENT=true and a persistent volume");
  }
  const localRoot = path.resolve(root);
  let client = s3Client;
  function getClient() {
    if (!env.AVATAR_S3_BUCKET) throw new Error("AVATAR_S3_BUCKET is required");
    if (!client) {
      const { S3Client } = require("@aws-sdk/client-s3");
      client = new S3Client({
        region: env.AVATAR_S3_REGION || env.AWS_REGION || "us-east-1",
        endpoint: env.AVATAR_S3_ENDPOINT || undefined,
        forcePathStyle: env.AVATAR_S3_FORCE_PATH_STYLE === "true",
        // Use the standard AWS credential chain (including workload roles).
        maxAttempts: 3,
      });
    }
    return client;
  }
  async function command(name, input) {
    const sdk = require("@aws-sdk/client-s3");
    return getClient().send(new sdk[name]({ Bucket: env.AVATAR_S3_BUCKET, ...input }), {
      abortSignal: AbortSignal.timeout(30000),
    });
  }
  async function localPath(objectKey, createDirectory = false) {
    const file = path.resolve(localRoot, objectKey);
    const relative = path.relative(localRoot, file);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Invalid avatar path");
    if (createDirectory) await fs.mkdir(localRoot, { recursive: true, mode: 0o700 });
    const realRoot = await fs.realpath(localRoot);
    let parent = localRoot;
    // Check each ancestor BEFORE creating its children, so a junction/symlink
    // cannot redirect even directory creation outside the configured volume.
    for (const segment of path.dirname(objectKey).split("/")) {
      parent = path.join(parent, segment);
      if (createDirectory) {
        try { await fs.mkdir(parent, { mode: 0o700 }); }
        catch (err) { if (err.code !== "EEXIST") throw err; }
      }
      const realRelative = path.relative(realRoot, await fs.realpath(parent));
      if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) throw new Error("Avatar path escapes storage");
    }
    return file;
  }
  return {
    provider,
    createKey(userId) {
      if (!/^[1-9]\d*$/.test(String(userId))) throw new Error("Invalid avatar owner");
      return `${provider === "s3" ? "s3/" : ""}avatars/users/${userId}/${crypto.randomBytes(16).toString("hex")}.webp`;
    },
    async put(key, buffer) {
      const { provider: target, objectKey } = parseKey(key);
      if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Empty avatar image");
      if (target === "s3") {
        await command("PutObjectCommand", { Key: objectKey, Body: buffer, ContentType: "image/webp", CacheControl: "private, no-store" });
      } else {
        const file = await localPath(objectKey, true);
        await fs.writeFile(file, buffer, { flag: "wx", mode: 0o600 });
      }
    },
    async read(key) {
      const { provider: target, objectKey } = parseKey(key);
      if (target === "s3") {
        const response = await command("GetObjectCommand", { Key: objectKey });
        return Buffer.from(await response.Body.transformToByteArray());
      }
      const file = await localPath(objectKey);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Invalid avatar file");
      return fs.readFile(file);
    },
    async remove(key) {
      const { provider: target, objectKey } = parseKey(key);
      if (target === "s3") {
        await command("DeleteObjectCommand", { Key: objectKey });
      } else {
        try { await fs.unlink(await localPath(objectKey)); }
        catch (err) { if (err.code !== "ENOENT") throw err; }
      }
    },
  };
}

function getAvatarUrl(key) {
  // Never return a legacy remote URL or expose a raw storage path.
  return key && KEY_PATTERN.test(key) ? "/api/profile/avatar" : null;
}

let storage;
function getAvatarStorage() {
  if (!storage) storage = createAvatarStorage();
  return storage;
}

module.exports = { createAvatarStorage, getAvatarStorage, getAvatarUrl, parseKey, KEY_PATTERN };
