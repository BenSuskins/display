import { daypartAt, type Daypart, type DaypartSchedule } from "../domain/daypart";
import { selectCatchableDepartures, type Departure } from "../domain/departure";
import type { Household } from "../domain/household";
import { succeed, type Result } from "../domain/result";
import type { Weather } from "../domain/weather";
import type {
  DepartureSource,
  HouseholdSource,
  SourceFailure,
  WeatherSource,
} from "./frameSources";

export type FrameView = {
  readonly renderedAt: Date;
  readonly timeZone: string;
  /** Which zone holds the left column, and nothing else. The shape of the page
   * is the same in both — see the plan: fixed zones, varying content. */
  readonly daypart: Daypart;
  readonly destination: string;
  /** Absent outside the commute: no train board is fetched then. */
  readonly departures?: Result<readonly Departure[], SourceFailure>;
  readonly weather: Result<Weather, SourceFailure>;
  readonly household: Result<Household, SourceFailure>;
};

type FrameViewParts = {
  readonly departureSource: DepartureSource;
  readonly weatherSource: WeatherSource;
  readonly householdSource: HouseholdSource;
  readonly departures: {
    readonly destinationCrs: string;
    readonly minimumLeadMinutes: number;
    readonly shown: number;
  };
  readonly daypart: DaypartSchedule;
};

export type LoadFrameView = (now: Date) => Promise<FrameView>;

export const frameViewLoader = ({
  departureSource,
  weatherSource,
  householdSource,
  departures,
  daypart: daypartSchedule,
}: FrameViewParts): LoadFrameView => {
  return async (now) => {
    const daypart = daypartAt(now, daypartSchedule);

    const [board, weather, household] = await Promise.all([
      daypart === "commute" ? departureSource.board(now) : undefined,
      weatherSource.weather(now),
      householdSource.household(now),
    ]);

    return {
      renderedAt: now,
      timeZone: daypartSchedule.timeZone,
      daypart,
      destination: departures.destinationCrs,
      weather,
      household,
      ...(board === undefined
        ? {}
        : {
            departures: board.ok
              ? succeed(
                  selectCatchableDepartures({
                    departures: board.value.departures,
                    now,
                    minimumLeadMinutes: departures.minimumLeadMinutes,
                    limit: departures.shown,
                  }),
                )
              : board,
          }),
    };
  };
};
