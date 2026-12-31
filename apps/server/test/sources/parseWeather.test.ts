import { describe, expect, test } from "bun:test";

import { metOfficeWeatherSource, parseWeather } from "../../src/sources/metOfficeWeatherSource";

const geoJson = (timeSeries: readonly unknown[]) => ({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [0.5, 51.8] },
      properties: { location: { name: "Kelvedon" }, timeSeries },
    },
  ],
});

const hour = (
  time: string,
  screenTemperature: number,
  significantWeatherCode = 7,
  probOfPrecipitation = 0,
) => ({ time, screenTemperature, significantWeatherCode, probOfPrecipitation });

const Now = new Date("2026-08-10T12:30:00Z"); // 13:30 local, BST

const hourly = geoJson([
  hour("2026-08-10T11:00Z", 17.2, 7, 5),
  hour("2026-08-10T12:00Z", 18.4, 7, 10),
  hour("2026-08-10T13:00Z", 19.1, 12, 40),
  hour("2026-08-10T14:00Z", 19.8, 15, 70),
]);

const day = (
  time: string,
  dayMaxScreenTemperature: number,
  nightMinScreenTemperature: number,
  extra: Record<string, unknown> = {},
) => ({
  time,
  dayMaxScreenTemperature,
  nightMinScreenTemperature,
  ...extra,
});

const daily = geoJson([
  day("2026-08-10T00:00Z", 21.4, 12.6),
  day("2026-08-11T00:00Z", 23.2, 14.4, {
    daySignificantWeatherCode: 15,
    dayProbabilityOfPrecipitation: 70,
  }),
]);

const parseOrThrow = (
  overrides: Partial<Parameters<typeof parseWeather>[0]> = {},
) => {
  const result = parseWeather({
    hourly,
    daily,
    now: Now,
    timeZone: "Europe/London",
    ...overrides,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.failure));
  return result.value;
};

describe("parseWeather", () => {
  test("takes the temperature from the hour we are in, not the first hour available", () => {
    // 12:30 UTC sits in the 12:00 hour, not the 11:00 one the series starts at.
    expect(parseOrThrow().temperatureCelsius).toBe(18);
  });

  test("reads the condition from the significant weather code", () => {
    expect(parseOrThrow().label).toBe("Cloudy");
    expect(parseOrThrow().condition).toBe("cloudy");
  });

  test("reads the high and low from the daily product", () => {
    const weather = parseOrThrow();

    expect(weather.maximumCelsius).toBe(21);
    expect(weather.minimumCelsius).toBe(13);
  });

  describe("the rain outlook", () => {
    test("reports the next hour worth carrying a coat for", () => {
      expect(parseOrThrow().nextRain).toEqual({
        probabilityPercent: 40,
        at: new Date("2026-08-10T13:00Z"),
      });
    });

    test("ignores a low chance of rain, which is never absent from a forecast", () => {
      const quiet = geoJson([
        hour("2026-08-10T12:00Z", 18.4, 7, 10),
        hour("2026-08-10T13:00Z", 19.1, 7, 15),
      ]);

      expect(parseOrThrow({ hourly: quiet }).nextRain).toBeUndefined();
    });

    test("ignores rain that has already passed", () => {
      const passed = geoJson([
        hour("2026-08-10T11:00Z", 17.2, 15, 90),
        hour("2026-08-10T12:00Z", 18.4, 7, 5),
      ]);

      expect(parseOrThrow({ hourly: passed }).nextRain).toBeUndefined();
    });

    test("ignores rain that falls tomorrow", () => {
      const tomorrow = geoJson([
        hour("2026-08-10T12:00Z", 18.4, 7, 5),
        hour("2026-08-11T09:00Z", 16.0, 15, 95),
      ]);

      expect(parseOrThrow({ hourly: tomorrow }).nextRain).toBeUndefined();
    });
  });

  describe("tomorrow", () => {
    test("summarises the next day from the daily product", () => {
      expect(parseOrThrow().tomorrow).toEqual({
        condition: "rain",
        label: "Heavy rain",
        maximumCelsius: 23,
        minimumCelsius: 14,
        rainProbabilityPercent: 70,
      });
    });

    test("leaves out a chance of rain too low to be worth saying", () => {
      const settled = geoJson([
        day("2026-08-10T00:00Z", 21.4, 12.6),
        day("2026-08-11T00:00Z", 23.2, 14.4, {
          daySignificantWeatherCode: 1,
          dayProbabilityOfPrecipitation: 10,
        }),
      ]);

      expect(parseOrThrow({ daily: settled }).tomorrow).toEqual({
        condition: "clear",
        label: "Sunny",
        maximumCelsius: 23,
        minimumCelsius: 14,
      });
    });

    test("is absent when the forecast does not reach that far", () => {
      const todayOnly = geoJson([day("2026-08-10T00:00Z", 21.4, 12.6)]);

      expect(parseOrThrow({ daily: todayOnly }).tomorrow).toBeUndefined();
    });

    test("is absent rather than half a summary when the temperatures are missing", () => {
      const partial = geoJson([
        day("2026-08-10T00:00Z", 21.4, 12.6),
        { time: "2026-08-11T00:00Z", daySignificantWeatherCode: 1 },
      ]);

      expect(parseOrThrow({ daily: partial }).tomorrow).toBeUndefined();
    });

    test("does not mistake the day after tomorrow for tomorrow", () => {
      const gap = geoJson([
        day("2026-08-10T00:00Z", 21.4, 12.6),
        day("2026-08-12T00:00Z", 25.0, 15.0),
      ]);

      expect(parseOrThrow({ daily: gap }).tomorrow).toBeUndefined();
    });
  });

  describe("degraded payloads", () => {
    test("falls back to hourly temperatures when the daily product is missing", () => {
      // Losing the high and low should not cost the whole weather zone.
      const weather = parseOrThrow({ daily: {} });

      expect(weather.temperatureCelsius).toBe(18);
      expect(weather.maximumCelsius).toBe(20);
      expect(weather.minimumCelsius).toBe(17);
    });

    test("an unknown weather code degrades to a dash, not a crash", () => {
      const odd = geoJson([hour("2026-08-10T12:00Z", 18.4, 99, 0)]);

      expect(parseOrThrow({ hourly: odd }).label).toBe("—");
    });

    test("a payload with no timeSeries is a malformed failure", () => {
      const result = parseWeather({
        hourly: { features: [] },
        daily,
        now: Now,
        timeZone: "Europe/London",
      });

      expect(result.ok).toBe(false);
    });

    test("an empty timeSeries is a malformed failure", () => {
      const result = parseWeather({
        hourly: geoJson([]),
        daily,
        now: Now,
        timeZone: "Europe/London",
      });

      expect(result.ok).toBe(false);
    });
  });
});

describe("rain coverage and partial products", () => {
  test("a complete quiet outlook after current heavy rain is not a claim about today", () => {
    const points = [hour("2026-08-10T20:00Z", 18, 15, 90), hour("2026-08-10T21:00Z", 17, 7, 10), hour("2026-08-10T22:00Z", 16, 7, 10)];
    const weather = parseOrThrow({ hourly: geoJson(points), now: new Date("2026-08-10T20:30Z") });
    expect(weather.label).toBe("Heavy rain");
    expect(weather.rainOutlook).toBe("clear");
  });

  test("missing probabilities and missing hours are unknown, not zero", () => {
    const points = [{time: "2026-08-10T21:00Z", screenTemperature: 18, significantWeatherCode: 7},
      {time: "2026-08-10T22:00Z", screenTemperature: 18, significantWeatherCode: 7}];
    expect(parseOrThrow({ hourly: geoJson(points), now: new Date("2026-08-10T21:30Z") }).rainOutlook).toBe("unknown");
    expect(parseOrThrow({ hourly: geoJson([hour("2026-08-10T21:00Z", 18)]), now: new Date("2026-08-10T21:30Z") }).rainOutlook).toBe("unknown");
  });

  test("daily HTTP failure preserves hourly data and reports fallback", async () => {
    const source = metOfficeWeatherSource({
      baseUrl: "https://synthetic.invalid", accessToken: "fake", latitude: 51.8, longitude: 0.5, timeZone: "Europe/London",
      fetch: (async (input: URL) => input.pathname.endsWith("/hourly") ? Response.json(hourly) : new Response(null, {status: 503})) as typeof fetch,
    });
    const result = await source.weather(Now);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.temperatureCelsius).toBe(18);
    expect(result.value.hourlyRange).toBe(true);
    expect(result.value.dailyUnavailable).toBe(true);
    expect(result.value.nextRain?.probabilityPercent).toBe(40);
  });

  test("hourly HTTP failure still reports weather unavailable", async () => {
    const source = metOfficeWeatherSource({
      baseUrl: "https://synthetic.invalid", accessToken: "fake", latitude: 51.8, longitude: 0.5, timeZone: "Europe/London",
      fetch: (async (input: URL) => input.pathname.endsWith("/daily") ? Response.json(daily) : new Response(null, {status: 503})) as typeof fetch,
    });
    expect((await source.weather(Now)).ok).toBe(false);
  });
});


describe("forecast time coverage", () => {
  test("does not present an expired hour as current conditions", () => {
    const result = parseWeather({
      hourly: geoJson([hour("2026-08-10T11:00Z", 12)]),
      daily, now: Now, timeZone: "Europe/London",
    });
    expect(result).toEqual({ ok: false, failure: {
      kind: "malformed", detail: "no hourly forecast for the current hour",
    } });
  });

  test("does not substitute the next hour when current conditions are missing", () => {
    const result = parseWeather({
      hourly: geoJson([hour("2026-08-10T13:00Z", 25)]),
      daily, now: Now, timeZone: "Europe/London",
    });
    expect(result.ok).toBe(false);
  });

  test("accepts the current hour up to its end and ignores invalid daily timestamps", () => {
    const weather = parseOrThrow({
      hourly: geoJson([hour("2026-08-10T12:00Z", 18)]),
      daily: geoJson([day("not-a-date", 99, 99), day("2026-08-10T00:00Z", 22, 13)]),
      now: new Date("2026-08-10T12:59:59Z"),
    });
    expect(weather.temperatureCelsius).toBe(18);
    expect(weather.maximumCelsius).toBe(22);
  });
});
