import { afterAll, describe, expect, test } from "bun:test";
import { fetchWithDeadline } from "../../src/sources/fetchWithDeadline";
import { familyHubHouseholdSource } from "../../src/sources/familyHubHouseholdSource";
import { huxley2DepartureSource } from "../../src/sources/huxley2DepartureSource";
import { metOfficeWeatherSource } from "../../src/sources/metOfficeWeatherSource";

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    if (new URL(request.url).pathname === "/headers") await Bun.sleep(200);
    if (new URL(request.url).pathname === "/body") {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
          setTimeout(() => {
            try { controller.close(); } catch { /* client already disconnected */ }
          }, 200);
        },
      }));
    }
    return Response.json({ ok: true });
  },
});
afterAll(() => server.stop(true));

describe("bounded source requests", () => {
  test("aborts a stalled response and its body", async () => {
    const url = (path: string) => new URL(path, server.url);
    await expect(fetchWithDeadline(fetch, url("/headers"), {}, 30)).rejects.toThrow();
    const response = await fetchWithDeadline(fetch, url("/body"), {}, 60);
    await expect(response.text()).rejects.toThrow();
  });

  test("preserves caller cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(fetchWithDeadline(fetch, server.url, { signal: controller.signal })).rejects.toThrow();
  });

  test("every upstream adapter supplies a deadline", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const unavailable = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      throw new Error("unavailable");
    }) as unknown as typeof fetch;
    const now = new Date("2027-01-05T07:00:00Z");
    const common = { baseUrl: "https://synthetic.invalid", accessToken: "fake", timeZone: "Europe/London", fetch: unavailable };
    const results = await Promise.all([
      familyHubHouseholdSource(common).household(now),
      metOfficeWeatherSource({ ...common, latitude: 51, longitude: 1 }).weather(now),
      huxley2DepartureSource({ ...common, originCrs: "KEL", destinationCrs: "LST", rows: 8 }).board(now),
    ]);
    expect(results.every((result) => !result.ok)).toBe(true);
    expect(signals).toHaveLength(7);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });
});
