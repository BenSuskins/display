import { afterAll, describe, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";
import { renderFrameHtml } from "../../src/render/layout";
import { succeed } from "../../src/domain/result";
import { QuietHousehold, SettledWeather } from "../../src/sources/fakeSources";
import type { FrameView } from "../../src/application/frameView";

const base: FrameView = {
  renderedAt: new Date("2027-01-05T14:30:00Z"), timeZone: "Europe/London",
  daypart: "day", destination: "LST", weather: succeed(SettledWeather),
  household: succeed(QuietHousehold),
};
let browser: Promise<Browser> | undefined;
afterAll(async () => { if (browser !== undefined) await (await browser).close(); });
const open = async (view: FrameView) => {
  browser ??= chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await (await browser).newPage({ viewport: { width: 800, height: 480 } });
  await page.setContent(renderFrameHtml(view));
  return page;
};

describe("fridge household layout", () => {
  for (const count of [0, 1, 3, 5]) {
    test(`${count} chores fit with truthful counts and no offline marker overlap`, async () => {
      const page = await open({ ...base, household: succeed({
        ...QuietHousehold, overdueChoreCount: 2,
        choresDueToday: Array.from({ length: count }, (_, i) => ({
          name: "Very long chore name ".repeat(5) + i,
          ...(i % 2 === 0 ? { assignedTo: "ExtremelyLongAssigneeName Smith" } : {}),
        })),
      }) });
      try {
        expect(await page.locator(".bands section").last().locator("h2").innerText()).toContain(`${count} due`.toUpperCase());
        expect(await page.locator(".overdue").innerText()).toBe("2 OVERDUE");
        expect(await page.locator(".chore").count()).toBe(Math.min(count, 2));
        if (count > 2) expect(await page.locator(".chore-more").innerText()).toBe(`+${count - 2} more due today`);
        else expect(await page.locator(".chore-more").count()).toBe(0);
        for (const item of await page.locator(".chore, .chore-more, .overdue").all()) {
          const box = await item.boundingBox();
          expect(box).not.toBeNull();
          if (box) {
            expect(box.y + box.height).toBeLessThanOrEqual(480);
            expect(box.x + box.width).toBeLessThanOrEqual(776);
          }
        }
      } finally { await page.close(); }
    });
  }

  test("partial and unavailable data are labelled separately from empty sections", async () => {
    const page = await open({ ...base, household: succeed({
      ...QuietHousehold, unavailable: ["today", "meals"], upcomingPartial: true,
    }) });
    try {
      const body = await page.locator("body").innerText();
      expect(body).toContain("Calendar unavailable");
      expect(body).toContain("Meals unavailable");
      expect(body).toContain("NEXT 7 DAYS · PARTIAL");
      expect(body).toContain("Nothing on available days");
      expect(body).toContain("None due today");
    } finally { await page.close(); }
  });

  test("ongoing day is grouped by displayed date, and rain outlook is honest", async () => {
    const page = await open({ ...base, weather: succeed({
      ...SettledWeather, condition: "rain", label: "Heavy rain", rainOutlook: "clear",
    }), household: succeed({
      ...QuietHousehold, today: [{ title: "Away", startsAt: new Date("2027-01-03T00:00:00Z"), allDay: true, displayDate: "2027-01-05" }],
      upcoming: [{ title: "Away", startsAt: new Date("2027-01-03T00:00:00Z"), allDay: true, displayDate: "2027-01-06" }],
    }) });
    try {
      expect(await page.locator(".week .on").innerText()).toBe("WED");
      expect(await page.locator(".rain").innerText()).toBe("No further rain forecast");
      expect(await page.locator(".condition").innerText()).toBe("Heavy rain");
    } finally { await page.close(); }
  });
});
