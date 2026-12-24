import assert from "node:assert/strict";
import test from "node:test";
import { NumberAmlLinkClient } from "../src/index.js";

test("link client posts the first fix immediately and stops the watcher", async () => {
  const posts: unknown[] = [];
  let cleared = false;
  const geolocation = {
    getCurrentPosition(success: PositionCallback) {
      success({
        coords: {
          latitude: 52.52,
          longitude: 13.405,
          accuracy: 10,
          altitude: 30,
          altitudeAccuracy: 5,
          heading: null,
          speed: null,
        },
        timestamp: Date.now(),
      } as GeolocationPosition);
    },
    watchPosition() {
      return 7;
    },
    clearWatch(id: number) {
      cleared = id === 7;
    },
  } as unknown as Geolocation;

  const client = new NumberAmlLinkClient({
    backendBaseUrl: "http://aml.test",
    token: "tok",
    geolocation,
    offsetsSeconds: [0],
    windowSeconds: 1,
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      posts.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch,
  });

  const statuses: string[] = [];
  client.start((message) => statuses.push(message));
  await new Promise((resolve) => setTimeout(resolve, 30));
  client.stop();
  assert.equal(posts.length, 1);
  assert.equal((posts[0] as { latitude: number }).latitude, 52.52);
  assert.equal(statuses.includes("Location sent to emergency services"), true);
  assert.equal(cleared, true);
});
