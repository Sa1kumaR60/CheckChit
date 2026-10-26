const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const sharp = require("sharp");
const { processAvatar, MAX_BYTES } = require("../services/avatarImage");
const { createAvatarStorage, parseKey, getAvatarUrl } = require("../services/avatarStorage");
const { resolveLegacyKey } = require("../scripts/migrate_avatar_storage");
const { fixture } = require("./avatarFixture");
const sample = () => sharp({ create: { width: 800, height: 600, channels: 3, background: "#336699" } }).png().toBuffer();

test("normalizes real image bytes to 512 WebP and strips metadata", async () => {
  const original = await sharp(await sample()).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const metadata = await sharp(await processAvatar(original)).metadata();
  assert.equal(metadata.width, 512); assert.equal(metadata.height, 512); assert.equal(metadata.format, "webp");
  assert.equal(metadata.exif, undefined); assert.equal(metadata.icc, undefined); assert.equal(metadata.orientation, undefined);
});

test("applies EXIF orientation before the user crop", async () => {
  const red = Buffer.alloc(40 * 40 * 3); const blue = Buffer.alloc(40 * 40 * 3);
  for (let i = 0; i < red.length; i += 3) { red[i] = 255; blue[i + 2] = 255; }
  const original = await sharp({ create: { width: 80, height: 40, channels: 3, background: "black" } })
    .composite([{ input: red, raw: { width: 40, height: 40, channels: 3 }, left: 0, top: 0 },
      { input: blue, raw: { width: 40, height: 40, channels: 3 }, left: 40, top: 0 }])
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const stats = await sharp(await processAvatar(original, { x: 0, y: 0.5, size: 1 })).stats();
  assert(stats.channels[2].mean > 200, "lower half of rotated image should be blue");
  assert(stats.channels[0].mean < 30);
});

test("edge crops with fractional pixel sizes remain valid and match preview coordinates", async () => {
  const { calculateCrop } = await import("../../new_react/src/components/avatarCrop.js");
  const crop = calculateCrop(800, 600, 3.2, 100, 100);
  assert.equal(crop.pixels.top + crop.pixels.size, 600);
  assert.equal(crop.pixels.left + crop.pixels.size, 800);
  const result = await processAvatar(await sample(), crop.normalized);
  assert.equal((await sharp(result).metadata()).width, 512);
  await processAvatar(await sample(), { x: (800 - 187.5) / 800, y: (600 - 187.5) / 600, size: 187.5 / 600 });
});

test("rejects unsupported bytes, corruption, file/pixel limits and invalid crops", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>');
  await assert.rejects(processAvatar(svg), /JPEG, PNG, or WebP/);
  await assert.rejects(processAvatar(Buffer.from("not a photo")), /damaged/);
  await assert.rejects(processAvatar(Buffer.alloc(MAX_BYTES + 1)), /10 MB/);
  const huge = await sharp({ create: { width: 7000, height: 6000, channels: 3, background: "white" } }).png().toBuffer();
  await assert.rejects(processAvatar(huge), /40 megapixel/);
  await assert.rejects(processAvatar(await sample(), '{bad'), /Invalid photo crop/);
  await assert.rejects(processAvatar(await sample(), { x: .99, y: .99, size: 1 }), /Invalid photo crop/);
});

test("local storage reads/removes only canonical keys; deletion is idempotent", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "avatar-test-"));
  t.after(() => { assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); return fs.rm(root, { recursive: true, force: true }); });
  const storage = createAvatarStorage({ root, env: {} });
  const key = storage.createKey(1); const buffer = await processAvatar(await sample());
  await storage.put(key, buffer); assert.deepEqual(await storage.read(key), buffer);
  await assert.rejects(storage.put(key, buffer), /EEXIST/);
  for (const bad of ["../uploads-sibling/file.webp", "../file", "avatars/users/1/../file.webp", "https://example.com/a.webp", "avatars\\users\\1\\test.webp"]) {
    assert.throws(() => parseKey(bad)); await assert.rejects(storage.remove(bad));
  }
  assert.throws(() => storage.createKey("../2"));
  await storage.remove(key); await storage.remove(key);
  await assert.rejects(storage.read(key), { code: "ENOENT" });
});

test("animated WebP is rejected instead of silently selecting a frame", async () => {
  const raw = Buffer.alloc(4 * 8 * 3);
  for (let i = 0; i < raw.length; i += 3) raw[i < raw.length / 2 ? i : i + 2] = 255;
  const animated = await sharp(raw, { raw: { width: 4, height: 8, channels: 3, pageHeight: 4 } })
    .webp({ loop: 0, delay: [100, 100] }).toBuffer();
  assert.equal((await sharp(animated).metadata()).pages, 2);
  await assert.rejects(processAvatar(animated), /animated images/);
});

test("local symlink ancestors cannot redirect file or directory writes", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "avatar-link-test-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "avatar-outside-test-"));
  t.after(async () => {
    for (const target of [root, outside]) {
      assert(path.resolve(target).startsWith(path.resolve(os.tmpdir()) + path.sep));
      await fs.rm(target, { recursive: true, force: true });
    }
  });
  await fs.symlink(outside, path.join(root, "avatars"), process.platform === "win32" ? "junction" : "dir");
  const storage = createAvatarStorage({ root, env: {} });
  await assert.rejects(storage.put(storage.createKey(1), Buffer.from("image")), /escapes storage/);
  assert.deepEqual(await fs.readdir(outside), []);
});

test("cleanup of an expired staged write prevents it from becoming active", async () => {
  const f = fixture();
  const originalPut = f.storage.put;
  f.storage.put = async (key, buffer) => {
    await originalPut(key, buffer); f.jobs.get(key).due = 0; await f.service.cleanup();
  };
  await assert.rejects(f.service.replace(1, Buffer.from("image")), err => err.status === 409);
  assert.equal(f.users.get(1).avatar_key, null); assert.equal(f.objects.size, 0);
});

test("production requires persistent local storage or an object store", () => {
  assert.throws(() => createAvatarStorage({ env: { NODE_ENV: "production" } }), /persistent volume/);
  assert.equal(createAvatarStorage({ env: { NODE_ENV: "production", AVATAR_LOCAL_PERSISTENT: "true" } }).provider, "local");
});

test("private S3 adapter uses object keys without a public ACL", async () => {
  const calls = []; const content = Buffer.from("webp fixture");
  const client = { async send(command, options) {
    calls.push({ name: command.constructor.name, input: command.input, options });
    return { Body: { transformToByteArray: async () => content } };
  } };
  const storage = createAvatarStorage({ env: { AVATAR_STORAGE_PROVIDER: "s3", AVATAR_S3_BUCKET: "test-private-bucket" }, s3Client: client });
  const key = storage.createKey(1); assert(key.startsWith("s3/avatars/users/1/"));
  await storage.put(key, content); assert.deepEqual(await storage.read(key), content); await storage.remove(key);
  assert.deepEqual(calls.map(call => call.name), ["PutObjectCommand", "GetObjectCommand", "DeleteObjectCommand"]);
  assert(calls.every(call => call.input.Key === key.slice(3) && call.input.Bucket === "test-private-bucket" && call.input.ACL === undefined));
  assert.equal(calls[0].input.ContentType, "image/webp");
});

test("URLs are authenticated; legacy import accepts only approved local mappings", () => {
  const key = `avatars/users/1/${"a".repeat(32)}.webp`;
  assert.equal(getAvatarUrl(key), "/api/profile/avatar"); assert.equal(getAvatarUrl("https://example.com/avatar"), null);
  assert.equal(resolveLegacyKey(`https://old.example/uploads/${key}`, "https://old.example"), key);
  assert.throws(() => resolveLegacyKey(`https://evil.example/uploads/${key}`, "https://old.example"), /Unapproved/);
  assert.throws(() => resolveLegacyKey("https://old.example/uploads/../secret", "https://old.example"));
});

test("replace commits reference and audit then queues only the old image", async () => {
  const f = fixture(); const old = await f.service.replace(1, Buffer.from("first")); const next = await f.service.replace(1, Buffer.from("second"));
  assert.equal(f.users.get(1).avatar_key, next); assert.equal(f.logs.length, 2);
  assert(f.objects.has(old)); assert(f.jobs.has(old)); assert(!f.jobs.has(next));
  await f.service.cleanup(); assert(!f.objects.has(old)); assert(f.objects.has(next));
});

test("audit failure rolls back, keeps old photo and cleans unused new object", async () => {
  const f = fixture(); const old = await f.service.replace(1, Buffer.from("old")); f.faults.audit = true;
  await assert.rejects(f.service.replace(1, Buffer.from("new")), /Audit failed/);
  assert.equal(f.users.get(1).avatar_key, old); assert.equal(f.logs.length, 1);
  await f.service.cleanup(); assert.deepEqual([...f.objects.keys()], [old]);
});

test("uncertain object write is recoverable through its preregistered cleanup job", async () => {
  const f = fixture(); f.faults.put = true;
  await assert.rejects(f.service.replace(1, Buffer.from("new")), /Storage acknowledgement/);
  assert.equal(f.users.get(1).avatar_key, null); assert.equal(f.jobs.size, 1);
  assert([...f.jobs.values()][0].due > Date.now(), "uncertain writes retain a delayed reconciliation job");
  for (const job of f.jobs.values()) job.due = 0;
  await f.service.cleanup(); assert.equal(f.objects.size, 0);
});

for (const mode of ["before", "after"]) {
  test(`lost commit acknowledgement (${mode}) never eagerly deletes the active image`, async () => {
    const f = fixture(); const old = await f.service.replace(1, Buffer.from("old")); f.faults.commit = mode;
    await assert.rejects(f.service.replace(1, Buffer.from("new")), err => err.status === 503);
    assert.equal(f.objects.size, 2); f.faults.commit = null;
    for (const job of f.jobs.values()) job.due = 0;
    await f.service.cleanup(); assert.equal(f.objects.size, 1); assert(f.objects.has(f.users.get(1).avatar_key));
    assert.equal(f.users.get(1).avatar_key === old, mode === "before");
  });
}

test("concurrent replacements serialize and clean every superseded image", async () => {
  const f = fixture();
  await Promise.all(Array.from({ length: 5 }, (_, index) => f.service.replace(1, Buffer.from(String(index)))));
  assert.equal(f.logs.length, 5); await f.service.cleanup(); assert.deepEqual([...f.objects.keys()], [f.users.get(1).avatar_key]);
});

test("upload/remove race preserves whichever change commits last", async () => {
  const f = fixture(); await f.service.replace(1, Buffer.from("old"));
  await Promise.all([f.service.replace(1, Buffer.from("new")), f.service.remove(1)]);
  await f.service.cleanup(); const key = f.users.get(1).avatar_key;
  assert.deepEqual([...f.objects.keys()], key ? [key] : []);
});

test("deletion failures retry; active-reference jobs never delete current photo", async () => {
  const f = fixture(); const key = await f.service.replace(1, Buffer.from("image"));
  f.jobs.set(key, { avatar_key: key, due: 0, attempts: 0 }); await f.service.cleanup();
  assert(f.objects.has(key)); assert(!f.jobs.has(key));
  await f.service.remove(1); assert.equal(f.users.get(1).avatar_key, null);
  f.faults.remove = true; await f.service.cleanup(); assert.equal(f.jobs.get(key).attempts, 1); assert(f.objects.has(key));
  f.faults.remove = false; f.jobs.get(key).due = 0; await f.service.cleanup();
  assert.equal(f.objects.size, 0); assert.equal(f.jobs.size, 0);
});

test("rollback failure preserves staged recovery job and old reference", async () => {
  const f = fixture(); const old = await f.service.replace(1, Buffer.from("old"));
  f.faults.audit = true; f.faults.rollback = true; await assert.rejects(f.service.replace(1, Buffer.from("new")));
  assert.equal(f.users.get(1).avatar_key, old); assert.equal(f.jobs.size, 1); assert([...f.jobs.values()][0].due > Date.now());
});
