import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { previewServer } from "../src/render-preview.js";

test("Render only exposes preview, uses visitor IP and creates independent records", async () => {
  const ids = new Set<string>();
  const ips: string[] = [];
  const server = previewServer(async (id, location, mode, source) => {
    assert.match(id, /^preview_/);
    assert.equal(mode, "automatic");
    assert.equal(source, "ipwho.is");
    ids.add(id);
  }, async (_, ip) => {
    ips.push(String(ip));
    return { city: "Test", region: null, country: null };
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = "http://127.0.0.1:" + address.port;
    assert.equal((await fetch(base + "/health")).status, 200);
    assert.equal((await fetch(base + "/v1/aml/links", { method: "POST" })).status, 404);
    assert.equal((await fetch(base + "/v1/aml/location", { method: "POST" })).status, 404);
    assert.match(await (await fetch(base + "/preview")).text(), /not available/);
    const headers = { "x-forwarded-for": "192.0.2.1, 10.0.0.1" };
    await fetch(base + "/preview", { headers: { ...headers, purpose: "prefetch" } });
    assert.equal(ids.size, 0);
    await fetch(base + "/preview", { headers });
    await fetch(base + "/preview", { headers: { ...headers, "cf-connecting-ip": "2001:db8::1" } });
    assert.deepEqual(ips, ["192.0.2.1", "2001:db8::1"]);
    assert.equal(ids.size, 2);
  } finally {
    server.close();
  }
});
