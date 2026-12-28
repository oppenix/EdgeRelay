import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { StandaloneRelayServer } from "../../packages/server/src/standalone.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const OUT_DIR = path.join(__dirname, ".tmp");
const ENTRY_FILE = path.join(OUT_DIR, "entry.ts");
const BUNDLE_FILE = path.join(OUT_DIR, "client-bundle.js");

function findBrowserExecutable() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function run() {
  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    console.error("E2E ERROR: No Chrome/Chromium/Edge executable found on this machine.");
    process.exit(1);
  }

  // 1. Bundle EdgeRelayClient for the browser
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(
    ENTRY_FILE,
    `export { EdgeRelayClient, IndexedDbStorageAdapter } from "../../../packages/client/src/index.ts";\n`,
    "utf8"
  );
  execSync(`npx esbuild "${ENTRY_FILE}" --bundle --outfile="${BUNDLE_FILE}" --format=esm`, {
    cwd: ROOT,
    stdio: "pipe",
  });

  // 2. Start live StandaloneRelayServer
  const relayPort = 19980;
  const relay = new StandaloneRelayServer(relayPort);
  await relay.start();

  // 3. Start tiny static HTTP server for the E2E harness page (same-origin for IndexedDB)
  const bundleCode = fs.readFileSync(BUNDLE_FILE, "utf8");
  const html = `<!doctype html><html><body><script type="module">
    import { EdgeRelayClient, IndexedDbStorageAdapter } from "/client-bundle.js";
    window.EdgeRelayClient = EdgeRelayClient;
    window.IndexedDbStorageAdapter = IndexedDbStorageAdapter;
    window.__ready = true;
  </script></body></html>`;

  const httpServer = http.createServer((req, res) => {
    if (req.url === "/client-bundle.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(bundleCode);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((r) => httpServer.listen(19981, "127.0.0.1", r));

  const browser = await chromium.launch({ executablePath, headless: true });

  try {
    const wsUrl = `ws://127.0.0.1:${relayPort}`;
    const pageUrl = "http://127.0.0.1:19981/";

    const aliceCtx = await browser.newContext();
    const bobCtx = await browser.newContext();
    const alicePage = await aliceCtx.newPage();
    const bobPage = await bobCtx.newPage();

    await Promise.all([alicePage.goto(pageUrl), bobPage.goto(pageUrl)]);
    await Promise.all([
      alicePage.waitForFunction(() => window.__ready === true),
      bobPage.waitForFunction(() => window.__ready === true),
    ]);

    // Initialize Alice & Bob clients backed by REAL browser IndexedDB
    const setupPeer = async (page, clientId) => {
      await page.evaluate(
        async ({ endpoint, id }) => {
          window.__received = [];
          window.__p2pData = [];
          const storage = new window.IndexedDbStorageAdapter();
          const client = new window.EdgeRelayClient({ endpoint, clientId: id, storage });
          client.onMessage((msg) => window.__received.push(msg));
          await client.connect();
          window.__client = client;
          window.__storage = storage;

          // Wait for WebSocket connected
          await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error("WS connect timeout")), 5000);
            client.onConnectionStateChange((s) => {
              if (s === "connected") {
                clearTimeout(t);
                resolve(true);
              }
            });
          });
        },
        { endpoint: wsUrl, id: clientId }
      );
    };

    await Promise.all([setupPeer(alicePage, "alice"), setupPeer(bobPage, "bob")]);

    // Flow 1: Matching safety fingerprints BEFORE first message
    const alicePub = await alicePage.evaluate(() => window.__client.getIdentityPublicKey());
    const bobPub = await bobPage.evaluate(() => window.__client.getIdentityPublicKey());
    await alicePage.evaluate((pk) => window.__client.setPeerIdentityKey("bob", pk), bobPub);
    await bobPage.evaluate((pk) => window.__client.setPeerIdentityKey("alice", pk), alicePub);

    const fpAliceBefore = await alicePage.evaluate(() => window.__client.getSafetyFingerprint("bob"));
    const fpBobBefore = await bobPage.evaluate(() => window.__client.getSafetyFingerprint("alice"));
    assert.equal(fpAliceBefore.numeric, fpBobBefore.numeric, "Fingerprints must match BEFORE first message");
    console.log("✔ E2E-1: Matching 60-digit safety fingerprints before first message");

    // Flow 2: Real two-peer E2EE message exchange through the relay
    await alicePage.evaluate(() => window.__client.sendMessage("bob", "hello from Chrome Alice 🌍"));
    await bobPage.waitForFunction(
      () => window.__received.some((m) => !m.isSelf && m.text === "hello from Chrome Alice 🌍"),
      { timeout: 5000 }
    );
    const fpAliceAfter = await alicePage.evaluate(() => window.__client.getSafetyFingerprint("bob"));
    assert.equal(fpAliceAfter.hex, fpAliceBefore.hex, "Fingerprint must not change after messaging");
    console.log("✔ E2E-2: Full two-peer E2EE message exchange through relay");

    // Flow 3: IndexedDB persistence across full page reload
    await alicePage.reload();
    await alicePage.waitForFunction(() => window.__ready === true);
    const persisted = await alicePage.evaluate(async () => {
      const storage = new window.IndexedDbStorageAdapter();
      const client = new window.EdgeRelayClient({
        endpoint: "ws://127.0.0.1:19980",
        clientId: "alice",
        storage,
      });
      await storage.init();
      const pub = await client.getIdentityPublicKey();
      const msgs = await storage.getMessages("bob");
      return { pub, msgCount: msgs.length, firstText: msgs[0]?.text };
    });
    assert.equal(persisted.pub, alicePub, "Identity key must persist in IndexedDB across reload");
    assert.ok(persisted.msgCount >= 1, "Messages must persist in IndexedDB across reload");
    assert.equal(persisted.firstText, "hello from Chrome Alice 🌍");
    console.log("✔ E2E-3: IndexedDB persistence (identity key + messages) across reload");

    // Flow 4: Reconnect after dropped connection
    await setupPeer(alicePage, "alice");
    await alicePage.evaluate(() => window.__client.disconnect());
    const stateAfterDrop = await alicePage.evaluate(() => window.__client.getConnectionState());
    assert.equal(stateAfterDrop, "disconnected");
    await alicePage.evaluate(async () => {
      await window.__client.connect();
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("Reconnect timeout")), 5000);
        window.__client.onConnectionStateChange((s) => {
          if (s === "connected") {
            clearTimeout(t);
            resolve(true);
          }
        });
      });
    });
    console.log("✔ E2E-4: Reconnect after dropped connection");

    // Flow 5: Real WebRTC DataChannel negotiation between two Chrome contexts
    await bobPage.evaluate(() => {
      const ch = window.__client.getOrCreateP2PChannel("alice");
      ch.onData((d) => window.__p2pData.push(d));
    });
    await alicePage.evaluate(async () => {
      const ch = window.__client.getOrCreateP2PChannel("bob");
      await ch.connect();
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("P2P DataChannel connect timeout")), 8000);
        ch.onStateChange((s) => {
          if (s === "connected") {
            clearTimeout(t);
            resolve(true);
          }
        });
      });
      ch.sendData("direct-p2p-from-chrome");
    });
    await bobPage.waitForFunction(
      () => window.__p2pData.includes("direct-p2p-from-chrome"),
      { timeout: 8000 }
    );
    console.log("✔ E2E-5: Real browser WebRTC DataChannel negotiation & direct transfer");

    await aliceCtx.close();
    await bobCtx.close();
    console.log("\nALL 5 REAL CHROME E2E FLOWS PASSED!");
  } finally {
    await browser.close();
    httpServer.close();
    await relay.stop();
    fs.rmSync(OUT_DIR, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
