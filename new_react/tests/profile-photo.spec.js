import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const photo = path.join(fixtures, "profile-photo.png");
const webp = fs.readFileSync(path.join(fixtures, "profile-photo.webp"));

async function setRange(locator, value) {
  await locator.evaluate((input, next) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, next);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, String(value));
}

async function setup(page, { saved = true, failUpload = 0, broken = false } = {}) {
  const state = { saved, profileReads: 0, uploads: 0, body: "", authenticatedReads: 0 };
  await page.addInitScript(() => {
    sessionStorage.setItem("token", "isolated-browser-test-token");
    sessionStorage.setItem("user", JSON.stringify({ user_id: 1, role: "MEMBER" }));
  });
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    const req = route.request();
    const pathname = new URL(req.url()).pathname;
    const json = body => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (pathname === '/api/connection') return json({ available: true, authenticated: true });
    if (pathname === "/api/profile") {
      state.profileReads++;
      return json({ user: { user_id: 1, name: "Photo Tester", phone: "0000000000", email: "photo@example.test", role: "MEMBER", avatarUrl: state.saved ? "/api/profile/avatar" : null, verification_status: "PENDING", merit_score: 100 }, wallet: { balance: 0 } });
    }
    if (pathname === "/api/profile/avatar") {
      if (req.method() === "GET") {
        if (req.headers().authorization === "Bearer isolated-browser-test-token") state.authenticatedReads++;
        if (broken) return route.fulfill({ status: 404, body: "Missing photo" });
        return route.fulfill({ status: 200, contentType: "image/webp", body: webp });
      }
      if (req.method() === "POST") {
        state.uploads++; state.body = req.postDataBuffer().toString("latin1");
        if (state.uploads <= failUpload) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Temporary photo storage error. Try again." }) });
        state.saved = true; return json({ avatarUrl: "/api/profile/avatar" });
      }
      state.saved = false; return json({ avatarUrl: null });
    }
    if (pathname.endsWith("/kyc")) return json({ kyc: null, history: [] });
    if (pathname.endsWith("/sessions")) return json([]);
    return json({});
  });
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "Photo Tester", exact: true })).toBeVisible();
  return state;
}

test("authenticated image, adjustable crop, immediate save and fresh-page persistence", async ({ page }) => {
  const state = await setup(page);
  const initialProfileReads = state.profileReads;
  await expect(page.locator(".profile-avatar img")).toBeVisible();
  expect(state.authenticatedReads).toBeGreaterThan(0);
  await page.locator('input[type="file"]').setInputFiles(photo);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const zoom = page.getByRole("slider", { name: "Photo zoom" });
  await setRange(zoom, 2);
  await setRange(page.getByRole("slider", { name: "Horizontal photo position" }), 100);
  await setRange(page.getByRole("slider", { name: "Vertical photo position" }), 100);
  const sample = await page.locator("canvas").evaluate(canvas => [...canvas.getContext("2d").getImageData(256, 256, 1, 1).data]);
  expect(sample[2]).toBeGreaterThan(sample[0]);
  await dialog.getByRole("button", { name: "Save Photo" }).click();
  await expect(dialog).not.toBeVisible(); await expect(page.getByText("Profile photo updated.", { exact: true })).toBeVisible();
  expect(state.uploads).toBe(1); expect(state.body).toContain('name="crop"');
  expect(state.body).toContain('"size":0.5'); expect(state.profileReads).toBe(initialProfileReads);
  await page.reload(); await expect(page.locator(".profile-avatar img")).toBeVisible();
});

test("cancel preserves the current image and same-file selection works again", async ({ page }) => {
  const state = await setup(page);
  await page.locator('input[type="file"]').setInputFiles(photo);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  expect(state.uploads).toBe(0); await expect(page.locator(".profile-avatar img")).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(photo);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape"); await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Change Photo" })).toBeFocused();
});

test("failed upload retains crop and allows a successful retry", async ({ page }) => {
  const state = await setup(page, { failUpload: 1 });
  await page.locator('input[type="file"]').setInputFiles(photo);
  await setRange(page.getByRole("slider", { name: "Photo zoom" }), 2);
  await page.getByRole("button", { name: "Save Photo" }).click();
  await expect(page.getByRole("alert")).toContainText("Temporary photo storage error");
  await expect(page.getByRole("slider", { name: "Photo zoom" })).toHaveValue("2");
  await page.getByRole("button", { name: "Save Photo" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible(); expect(state.uploads).toBe(2);
});

test("remove clears photo immediately and a missing object falls back to initials", async ({ page }) => {
  const state = await setup(page);
  page.on("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Remove Photo" }).click();
  await expect(page.locator(".profile-avatar")).toHaveText("PT"); expect(state.saved).toBe(false);
  await expect(page.getByRole("button", { name: "Upload Photo" })).toBeVisible();
});

test("broken saved image displays initials", async ({ page }) => {
  await setup(page, { broken: true });
  await expect(page.locator(".profile-avatar")).toHaveText("PT");
});

test("rejects unsupported or oversized selection with an actionable message", async ({ page }) => {
  await setup(page, { saved: false });
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "photo.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await expect(page.getByRole("alert")).toContainText("JPEG, PNG, or WebP");
  await input.setInputFiles({ name: "large.png", mimeType: "image/png", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(page.getByRole("alert")).toContainText("10 MB");
});

test("mobile dialog fits screen and traps keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page); await page.locator('input[type="file"]').setInputFiles(photo);
  const dialog = page.getByRole("dialog"); await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save Photo" })).toBeEnabled();
  const bounds = await dialog.boundingBox(); expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth); expect(overflowing).toBe(false);
  await dialog.getByRole("button", { name: "Save Photo" }).focus(); await page.keyboard.press("Tab");
  const inDialog = await dialog.evaluate(node => node.contains(document.activeElement)); expect(inDialog).toBe(true);
  await page.screenshot({ path: "../qa_tmp/profile-photo-mobile.png", fullPage: true });
});
