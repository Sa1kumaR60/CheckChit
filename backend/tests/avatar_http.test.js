const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const sharp = require("sharp");
const { fixture } = require("./avatarFixture");

test("authenticated photo HTTP lifecycle, validation, isolation and rate limit", async t => {
  const f = fixture();
  const dbPath = require.resolve("../db");
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { promise: () => f.db } };
  const storagePath = require.resolve("../services/avatarStorage");
  const actualStorage = require(storagePath);
  require.cache[storagePath].exports = { ...actualStorage, getAvatarStorage: () => f.storage };
  process.env.JWT_SECRET = "isolated-avatar-http-test-key";
  const routes = require("../routes/profileRoutes");
  const app = express();
  app.use("/api/profile", routes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = id => jwt.sign({ id, token_version: 0 }, process.env.JWT_SECRET, { expiresIn: "5m" });
  const request = (method, body, id = 1, endpoint = "/api/profile/avatar") => fetch(base + endpoint, {
    method, body, headers: id ? { Authorization: `Bearer ${token(id)}` } : {},
  });
  const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#ff8800" } }).png().toBuffer();
  const form = (bytes = png, type = "image/png", crop) => {
    const data = new FormData(); data.append("avatar", new Blob([bytes], { type }), "photo.png");
    if (crop !== undefined) data.append("crop", JSON.stringify(crop)); return data;
  };

  await t.test("rejects requests without authentication before parsing", async () => {
    for (const method of ["GET", "POST", "DELETE"]) assert.equal((await request(method, undefined, null)).status, 401);
    assert.equal(f.objects.size, 0);
  });
  await t.test("saves a photo, retrieves privately and survives a fresh authenticated request", async () => {
    const response = await request("POST", form()); assert.equal(response.status, 200);
    assert.equal((await response.json()).avatarUrl, "/api/profile/avatar");
    const read = await request("GET"); assert.equal(read.status, 200);
    assert.equal(read.headers.get("cache-control"), "private, no-store");
    assert.equal(read.headers.get("x-content-type-options"), "nosniff");
    assert.match(read.headers.get("content-type"), /image\/webp/);
    assert.equal((await sharp(Buffer.from(await read.arrayBuffer())).metadata()).width, 512);
    const overview = await request("GET", undefined, 1, "/api/profile");
    const profile = await overview.json(); assert.equal(profile.user.avatar_key, undefined);
    assert.equal(profile.user.avatarUrl, "/api/profile/avatar");
  });
  await t.test("another user cannot retrieve the owner's image through a query parameter", async () => {
    assert.equal((await request("GET", undefined, 2, "/api/profile/avatar?userId=1")).status, 404);
  });
  await t.test("ignores claimed MIME and rejects actual unsupported content", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>');
    const response = await request("POST", form(svg, "image/png"));
    assert.equal(response.status, 400); assert.match((await response.json()).message, /JPEG, PNG, or WebP/);
    const image = await request("POST", form(png, "application/octet-stream")); assert.equal(image.status, 200);
  });
  await t.test("returns readable multipart-size and crop errors", async () => {
    const tooLarge = await request("POST", form(Buffer.alloc(10 * 1024 * 1024 + 1)));
    assert.equal(tooLarge.status, 413); assert.match((await tooLarge.json()).message, /10 MB/);
    const invalid = await request("POST", form(png, "image/png", { x: .99, y: .99, size: 1 }));
    assert.equal(invalid.status, 400);
    const extra = form(); extra.append("extra", "invalid"); extra.append("other", "invalid");
    assert.equal((await request("POST", extra)).status, 400);
  });
  await t.test("audit failure returns a generic error and preserves the saved photo", async () => {
    const old = f.users.get(1).avatar_key; f.faults.audit = true;
    const response = await request("POST", form()); assert.equal(response.status, 500);
    assert(!JSON.stringify(await response.json()).includes("Audit failed"));
    assert.equal(f.users.get(1).avatar_key, old); f.faults.audit = false;
  });
  await t.test("removal is idempotent and immediately prevents retrieval", async () => {
    assert.equal((await request("DELETE")).status, 200);
    assert.equal((await request("GET")).status, 404);
    assert.equal((await request("DELETE")).status, 200);
  });
  await t.test("limits authenticated changes across requests", async () => {
    f.rates.set(1, 10);
    const response = await request("DELETE"); assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "600");
  });
});
