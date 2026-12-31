import { fetchWithDeadline } from "./fetchWithDeadline";
import type { SourceFailure, WeatherSource } from "../application/frameSources";
import { dateDaysAfter, localDateIn } from "../domain/localTime";
import { fail, succeed, type Result } from "../domain/result";
import {
  meaningOfWeatherCode,
  RainWorthMentioningPercent,
  type DayOutlook,
  type RainOutlook,
  type Weather,
} from "../domain/weather";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * Met Office DataHub returns GeoJSON: one Feature whose properties carry a
 * timeSeries. Only the first Feature is ever populated for a point request.
 */
const timeSeriesOf = (payload: unknown): readonly unknown[] | undefined => {
  if (!isRecord(payload)) return undefined;

  const features = payload["features"];
  if (!Array.isArray(features)) return undefined;

  const first = features[0];
  if (!isRecord(first)) return undefined;

  const properties = first["properties"];
  if (!isRecord(properties)) return undefined;

  const series = properties["timeSeries"];
  return Array.isArray(series) ? series : undefined;
};

type HourlyPoint = {
  readonly at: Date;
  readonly temperatureCelsius: number;
  readonly weatherCode: number;
  readonly rainProbabilityPercent?: number;
};

const readHourlyPoint = (entry: unknown): HourlyPoint | undefined => {
  if (!isRecord(entry)) return undefined;

  const time = typeof entry["time"] === "string" ? new Date(entry["time"]) : undefined;
  if (time === undefined || Number.isNaN(time.getTime())) return undefined;

  const temperature = readNumber(entry["screenTemperature"]);
  if (temperature === undefined) return undefined;

  const rain = readNumber(entry["probOfPrecipitation"]);
  return {
    at: time,
    temperatureCelsius: temperature,
    weatherCode: readNumber(entry["significantWeatherCode"]) ?? -1,
    ...(rain !== undefined && rain >= 0 && rain <= 100 ? { rainProbabilityPercent: rain } : {}),
  };
};

/**
 * The daily product's entry for one calendar date, if it carries one. Its
 * `time` is midnight UTC, which is the same local date everywhere the Render
 * Service is ever going to run.
 */
const dailyRecordFor = (
  daily: unknown,
  isoDate: string,
  timeZone: string,
): Record<string, unknown> | undefined => {
  const found = timeSeriesOf(daily)?.find(
    (entry) =>
      isRecord(entry) &&
      typeof entry["time"] === "string" &&
      Number.isFinite(new Date(entry["time"]).getTime()) &&
      localDateIn(new Date(entry["time"]), timeZone) === isoDate,
  );

  return isRecord(found) ? found : undefined;
};

/**
 * A day's summary from the daily product. The high and low are what make the
 * summary worth printing, so a record missing either is no summary at all —
 * better an absent zone than "— H NaN".
 */
const readDayOutlook = (
  record: Record<string, unknown> | undefined,
): DayOutlook | undefined => {
  if (record === undefined) return undefined;

  const maximum = readNumber(record["dayMaxScreenTemperature"]);
  const minimum = readNumber(record["nightMinScreenTemperature"]);
  if (maximum === undefined || minimum === undefined) return undefined;

  const meaning = meaningOfWeatherCode(
    readNumber(record["daySignificantWeatherCode"]) ?? -1,
  );
  const rain = readNumber(record["dayProbabilityOfPrecipitation"]) ?? 0;

  return {
    condition: meaning.condition,
    label: meaning.label,
    maximumCelsius: Math.round(maximum),
    minimumCelsius: Math.round(minimum),
    ...(rain < RainWorthMentioningPercent
      ? {}
      : { rainProbabilityPercent: Math.round(rain) }),
  };
};

export type ParseWeatherRequest = {
  readonly hourly: unknown;
  readonly daily: unknown;
  readonly now: Date;
  readonly timeZone: string;
};

export const parseWeather = ({
  hourly,
  daily,
  now,
  timeZone,
}: ParseWeatherRequest): Result<Weather, SourceFailure> => {
  const hourlySeries = timeSeriesOf(hourly);
  if (hourlySeries === undefined) {
    return fail({ kind: "malformed", detail: "no hourly timeSeries" });
  }

  const points = hourlySeries.flatMap((entry) => {
    const point = readHourlyPoint(entry);
    return point === undefined ? [] : [point];
  }).sort((left, right) => left.at.getTime() - right.at.getTime());

  // The hour we are in, not the first hour the forecast happens to start at.
  const currentIndex = points.findLastIndex((point) => point.at <= now);
  if (points.length === 0) {
    return fail({ kind: "malformed", detail: "hourly forecast was empty" });
  }
  const current = points[currentIndex];
  // Each hourly forecast covers its own hour. Never present a future or
  // expired forecast as the current conditions if the feed has a gap.
  if (current === undefined || now.getTime() - current.at.getTime() >= 3_600_000) {
    return fail({ kind: "malformed", detail: "no hourly forecast for the current hour" });
  }

  const todayDate = localDateIn(now, timeZone);
  const isToday = (moment: Date) => localDateIn(moment, timeZone) === todayDate;

  const futureToday = points.filter((point) => point.at > now && isToday(point.at));
  const nextRain = futureToday.find((point) =>
    point.rainProbabilityPercent !== undefined &&
    point.rainProbabilityPercent >= RainWorthMentioningPercent);
  const coverage = new Map(futureToday.map((point) => [point.at.getTime(), point.rainProbabilityPercent]));
  let completeRainCoverage = true;
  for (let hour = Math.floor(now.getTime() / 3_600_000) * 3_600_000 + 3_600_000;
       isToday(new Date(hour)); hour += 3_600_000) {
    if (coverage.get(hour) === undefined) completeRainCoverage = false;
  }

  const dailyRecord = dailyRecordFor(daily, todayDate, timeZone) ?? {};
  const dailyMax = readNumber(dailyRecord["dayMaxScreenTemperature"]);
  const dailyMin = readNumber(dailyRecord["nightMinScreenTemperature"]);
  const hourlyRange = dailyMax === undefined || dailyMin === undefined;
  const dailyUnavailable = timeSeriesOf(daily) === undefined;
  const tomorrow = readDayOutlook(
    dailyRecordFor(daily, dateDaysAfter(todayDate, 1), timeZone),
  );

  const restOfToday = points.filter((point) => isToday(point.at));
  const temperatures = restOfToday.map((point) => point.temperatureCelsius);

  const meaning = meaningOfWeatherCode(current.weatherCode);

  return succeed({
    temperatureCelsius: Math.round(current.temperatureCelsius),
    condition: meaning.condition,
    label: meaning.label,
    // Fall back to the hourly figures when the daily product is unavailable,
    // rather than losing the whole zone over a missing high and low.
    maximumCelsius: Math.round(
      hourlyRange ? Math.max(...temperatures, current.temperatureCelsius) : dailyMax,
    ),
    minimumCelsius: Math.round(
      hourlyRange ? Math.min(...temperatures, current.temperatureCelsius) : dailyMin,
    ),
    ...(hourlyRange ? { hourlyRange: true } : {}),
    ...(dailyUnavailable ? { dailyUnavailable: true } : {}),
    ...(nextRain === undefined || nextRain.rainProbabilityPercent === undefined
      ? { rainOutlook: completeRainCoverage ? "clear" as const : "unknown" as const }
      : {
          nextRain: {
            probabilityPercent: Math.round(nextRain.rainProbabilityPercent),
            at: nextRain.at,
          } satisfies RainOutlook,
        }),
    ...(tomorrow === undefined ? {} : { tomorrow }),
  });
};

export type MetOfficeConfig = {
  readonly baseUrl: string;
  readonly accessToken: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly timeZone: string;
  readonly fetch?: typeof globalThis.fetch;
};

export const metOfficeWeatherSource = ({
  baseUrl,
  accessToken,
  latitude,
  longitude,
  timeZone,
  fetch = globalThis.fetch,
}: MetOfficeConfig): WeatherSource => {
  const get = async (period: "hourly" | "daily"): Promise<unknown> => {
    const url = new URL(`/sitespecific/v0/point/${period}`, baseUrl);
    url.searchParams.set("latitude", String(latitude));
    url.searchParams.set("longitude", String(longitude));
    url.searchParams.set("excludeParameterMetadata", "true");

    const response = await fetchWithDeadline(fetch, url, {
      headers: { apikey: accessToken, accept: "application/json" },
    });

    if (!response.ok) {
      throw new Error(`met office answered ${response.status} for ${period}`);
    }
    return response.json();
  };

  return {
    weather: async (now) => {
      try {
        // Two products: hourly carries the current conditions and the rain
        // outlook, daily carries the high and low.
        const [hourly, daily] = await Promise.all([get("hourly"), get("daily").catch(() => undefined)]);
        return parseWeather({ hourly, daily, now, timeZone });
      } catch (cause) {
        return fail({
          kind: "unreachable",
          detail: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
  };
};
