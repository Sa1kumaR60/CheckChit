const fs = require("fs");
const path = require("path");
const assert = require("node:assert/strict");

module.exports = async ({ base, admin, member, api }) => {
  const puppeteer = require("puppeteer-core");
  const executablePath = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(file => fs.existsSync(file));
  if (!executablePath) throw new Error("A local Chrome or Edge installation is required for browser tests");
  const browser = await puppeteer.launch({ executablePath, headless: true, pipe: true, timeout: 30000 });
  const screenshots = path.join(__dirname, "../../qa_tmp");
  const errors = [];
  async function pageFor(user) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 1000 });
    await page.evaluateOnNewDocument(user => {
      localStorage.setItem("token", user.token); localStorage.setItem("role", user.role);
      localStorage.setItem("user", JSON.stringify({ id: user.id, name: "Browser test account", role: user.role }));
    }, user);
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => dialog.accept());
    return page;
  }
  async function clickText(page, text) {
    const clicked = await page.evaluate(text => {
      const button = [...document.querySelectorAll("button")].find(button => button.textContent.trim() === text && !button.disabled);
      if (button) button.click(); return Boolean(button);
    }, text);
    assert.equal(clicked, true, `Button not available: ${text}`);
  }
  async function start(page) {
    await page.goto(`${base}/profile?tab=kyc`);
    try { await page.waitForFunction(() => document.body.textContent.includes("Local simulator — fictional identities only.")); }
    catch (error) { throw new Error(`Profile did not show simulator: ${await page.evaluate(() => document.body.innerText)}; ${errors.join("; ")}`, { cause: error }); }
    assert.equal(await page.evaluate(() => document.body.textContent.includes("KYC Review Queue")), false);
    await clickText(page, "Start local KYC simulation");
    await page.waitForSelector("#test-outcome");
  }
  async function share(page, outcome) {
    await page.select("#test-outcome", outcome);
    await page.click('input[type="checkbox"]');
    await clickText(page, "Share fictional evidence");
    await page.waitForFunction(() => location.pathname === "/kyc/callback" && (document.body.textContent.includes("Simulation passed") || document.body.textContent.includes("Verification incomplete")));
  }
  try {
    const adminPage = await pageFor(admin);
    await start(adminPage);
    await adminPage.screenshot({ path: path.join(screenshots, "kyc-simulator.png"), fullPage: true });
    await share(adminPage, "SUCCESS");
    await clickText(adminPage, "Go to my KYC page");
    await adminPage.waitForFunction(() => location.pathname === "/profile" && document.body.textContent.includes("Verified legal name"));
    await adminPage.screenshot({ path: path.join(screenshots, "kyc-admin-result.png"), fullPage: true });
    const memberPage = await pageFor(member);
    await start(memberPage); await share(memberPage, "MISSING_PAN");
    assert.equal(await memberPage.evaluate(() => document.body.textContent.includes("An issued PAN document is required")), true);
    await start(memberPage); await share(memberPage, "SUCCESS");
    await clickText(memberPage, "Go to my KYC page");
    await memberPage.waitForFunction(() => location.pathname === "/profile" && document.body.textContent.includes("Verified legal name"));
    await memberPage.screenshot({ path: path.join(screenshots, "kyc-member-result.png"), fullPage: true });

    const group = await api(admin, "/api/chits/wizard/create", { group_name: "Browser invitation test", type: "AUCTION", chit_value: 10000,
      start_date: "2030-01-01", duration_months: 2, total_members: 2 });
    assert.equal(group.status, 201, JSON.stringify(group.body));
    await adminPage.goto(`${base}/chits/${group.body.chit_id}`);
    await adminPage.waitForSelector('input[placeholder="Enter member phone number to invite"]');
    await adminPage.type('input[placeholder="Enter member phone number to invite"]', member.phone);
    assert.equal(await adminPage.evaluate(() => [...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Send Invite").disabled), true);
    await clickText(adminPage, "Check verification");
    await adminPage.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent.trim() === "Send Invite" && !button.disabled));
    await clickText(adminPage, "Send Invite");
    await adminPage.waitForFunction(() => document.querySelector('input[placeholder="Enter member phone number to invite"]')?.value === "");
    const invitations = await api(member, "/api/chits/invitations/me");
    assert.equal(invitations.body.length, 1);
    assert.equal(errors.length, 0, errors.join("\n"));
  } catch (error) {
    const pages = (await Promise.all(browser.browserContexts().map(context => context.pages()))).flat();
    const page = pages[pages.length - 1];
    await page.screenshot({ path: path.join(screenshots, "kyc-browser-failure.png"), fullPage: true });
    throw new Error(`${error.message}; browser pages: ${JSON.stringify(await Promise.all(pages.map(page => page.evaluate(() => document.body.innerText))))}`, { cause: error });
  } finally { await browser.close(); }
};
