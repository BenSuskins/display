import { describe, expect, mock, test } from "bun:test";

import { frameViewLoader } from "../../src/application/frameView";
import { fail, succeed } from "../../src/domain/result";
import {
  departureAt,
  fakeDepartureSource,
} from "../../src/sources/fakeDepartureSource";
import {
  fakeHouseholdSource,
  fakeWeatherSource,
  QuietHousehold,
  SettledWeather,
} from "../../src/sources/fakeSources";

const at = (time: string): Date => new Date(`2026-08-10T${time}:00Z`);
const commute = at("05:40");
const close = at("08:00");

const createLoader = (
  sources: Partial<Parameters<typeof frameViewLoader>[0]> = {},
) =>
  frameViewLoader({
    departureSource: fakeDepartureSource(),
    weatherSource: fakeWeatherSource(),
    householdSource: fakeHouseholdSource(),
    departures: {
      destinationCrs: "LST",
      minimumLeadMinutes: 5,
      shown: 2,
    },
    daypart: {
      timeZone: "Europe/London",
      commuteStartsAtMinute: 360,
      commuteEndsAtMinute: 540,
    },
    ...sources,
  });

describe("frame view loader", () => {
  test("forwards the same instant to all sources, and skips trains at the commute cutoff", async () => {
    const board = mock(fakeDepartureSource().board);
    const weather = mock(fakeWeatherSource().weather);
    const household = mock(fakeHouseholdSource().household);
    const load = createLoader({
      departureSource: { board },
      weatherSource: { weather },
      householdSource: { household },
    });

    const morning = await load(commute);
    const day = await load(close);

    expect(morning.daypart).toBe("commute");
    expect(morning.departures).toEqual(succeed([]));
    expect(day.daypart).toBe("day");
    expect(day).not.toHaveProperty("departures");
    expect(board.mock.calls).toEqual([[commute]]);
    expect(weather.mock.calls).toEqual([[commute], [close]]);
    expect(household.mock.calls).toEqual([[commute], [close]]);
  });

  test("applies the configured lead time and count to the displayed departures", async () => {
    const tooSoon = departureAt(at("05:44"));
    const justCatchable = departureAt(at("05:45"));
    const next = departureAt(at("05:48"));
    const surplus = departureAt(at("05:49"));
    const load = createLoader({
      departureSource: fakeDepartureSource({
        board: { departures: [surplus, next, tooSoon, justCatchable] },
      }),
    });

    expect((await load(commute)).departures).toEqual(
      succeed([justCatchable, next]),
    );
  });

  test("keeps a failed departures result without dropping weather or household", async () => {
    const failure = { kind: "unreachable", detail: "test outage" } as const;
    const load = createLoader({
      departureSource: fakeDepartureSource({ failure }),
    });

    const view = await load(commute);

    expect(view.departures).toEqual(fail(failure));
    expect(view.weather).toEqual(succeed(SettledWeather));
    expect(view.household).toEqual(succeed(QuietHousehold));
  });
});
