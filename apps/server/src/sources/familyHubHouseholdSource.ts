import { fetchWithDeadline } from "./fetchWithDeadline";
import type { HouseholdSource, SourceFailure } from "../application/frameSources";
import {
  inCalendarOrder,
  inDayOrder,
  UpcomingDays,
  type CalendarEntry,
  type Chore,
  type Household,
  type HouseholdSection,
} from "../domain/household";
import { dateDaysAfter, localDateIn } from "../domain/localTime";
import { fail, succeed, type Result } from "../domain/result";

// Family Hub's models carry no json tags, so Go marshals them with the Go field
// names — PascalCase. Only the dashboard's own wrapper keys are snake_case.
// Verified by marshalling the real structs, not assumed.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

const readArray = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

const readChore = (
  candidate: unknown,
  nameOfUser: (id: string) => string | undefined,
): Chore | undefined => {
  if (!isRecord(candidate)) return undefined;

  const name = readString(candidate["Name"]);
  if (name === undefined) return undefined;

  const assignedToId = readString(candidate["AssignedToUserID"]);
  const assignedTo =
    assignedToId === undefined ? undefined : nameOfUser(assignedToId);

  return assignedTo === undefined ? { name } : { name, assignedTo };
};

type CalendarInterval = CalendarEntry & {
  readonly id?: string;
  readonly endsAt?: Date;
  readonly endDate?: string;
};

const readEvent = (candidate: unknown): CalendarInterval | undefined => {
  if (!isRecord(candidate)) return undefined;

  const title = readString(candidate["Title"]);
  const startsAtText = readString(candidate["StartTime"]);
  if (title === undefined || startsAtText === undefined) return undefined;

  const startsAt = new Date(startsAtText);
  if (Number.isNaN(startsAt.getTime())) return undefined;

  const allDay = candidate["AllDay"] === true;
  const endText = readString(candidate["EndTime"]);
  const end = endText === undefined ? undefined : new Date(endText);
  const endsAt = end !== undefined && Number.isFinite(end.getTime()) && end > startsAt ? end : undefined;
  const id = readString(candidate["ID"]);
  return {
    title, startsAt, allDay,
    ...(id === undefined ? {} : { id }),
    ...(allDay ? { displayDate: startsAtText.slice(0, 10) } : {}),
    ...(endsAt === undefined || endText === undefined ? {} : { endsAt, ...(allDay ? { endDate: endText.slice(0, 10) } : {}) }),
  };
};

const dinnerFrom = (meals: readonly unknown[]): string | undefined => {
  const dinner = meals.find(
    (meal) => isRecord(meal) && meal["MealType"] === "dinner",
  );
  return isRecord(dinner) ? readString(dinner["Name"]) : undefined;
};

const namesById = (users: unknown): ReadonlyMap<string, string> =>
  new Map(
    readArray(users).flatMap((user) => {
      if (!isRecord(user)) return [];
      const id = readString(user["ID"]);
      const name = readString(user["Name"]);
      return id === undefined || name === undefined ? [] : [[id, name]];
    }),
  );

const calendarAvailable = (calendar: unknown): boolean =>
  isRecord(calendar) &&
  (!isRecord(calendar["availability"]) || calendar["availability"]["events"] !== "unavailable") &&
  (Array.isArray(calendar["events"]) || calendar["events"] === null);

const eventsIn = (calendars: readonly unknown[]): readonly CalendarInterval[] => {
  const byIdentity = new Map<string, CalendarInterval>();
  for (const calendar of calendars) {
    if (!calendarAvailable(calendar) || !isRecord(calendar)) continue;
    for (const candidate of readArray(calendar["events"])) {
      const event = readEvent(candidate);
      if (event === undefined) continue;
      const identity = event.id === undefined
        ? JSON.stringify([event.title, event.startsAt.getTime(), event.endsAt?.getTime(), event.allDay])
        : JSON.stringify([event.id, event.startsAt.getTime()]);
      byIdentity.set(identity, event);
    }
  }
  return [...byIdentity.values()];
};

const eventsOn = (events: readonly CalendarInterval[], day: string, timeZone: string): readonly CalendarEntry[] =>
  inDayOrder(events.flatMap((event) => {
    const start = event.displayDate ?? localDateIn(event.startsAt, timeZone);
    const last = event.allDay
      ? event.endDate === undefined ? start : dateDaysAfter(event.endDate, -1)
      : event.endsAt === undefined ? start : localDateIn(new Date(event.endsAt.getTime() - 1), timeZone);
    if (day < start || day > last) return [];
    return [{
      title: event.title,
      startsAt: event.startsAt,
      allDay: event.allDay,
      ...(event.allDay || day !== start ? { displayDate: day } : {}),
      ...(!event.allDay && day !== start ? { continuing: true } : {}),
    }];
  }));

export type ParseHouseholdRequest = {
  readonly dashboard: unknown;
  /** One payload per calendar range fetched. Between them they must cover
   * today and the next `UpcomingDays`; anything further out is ignored. */
  readonly calendars: readonly unknown[];
  readonly users: unknown;
  readonly now: Date;
  readonly timeZone: string;
};

export const parseHousehold = ({
  dashboard,
  calendars,
  users,
  now,
  timeZone,
}: ParseHouseholdRequest): Result<Household, SourceFailure> => {
  const dashboardAvailable = isRecord(dashboard);
  const dashboardData = dashboardAvailable ? dashboard : {};
  const unavailableDashboard = readArray(dashboardData["unavailable"]);
  const choresAvailable = dashboardAvailable && !unavailableDashboard.includes("chores");
  const mealsAvailable = dashboardAvailable && !unavailableDashboard.includes("meals");

  const names = namesById(users);
  const nameOfUser = (id: string) => names.get(id);
  const choresDueToday = choresAvailable
    ? readArray(dashboardData["chores_due_today_list"]).flatMap((candidate) => {
        const chore = readChore(candidate, nameOfUser);
        return chore === undefined ? [] : [chore];
      })
    : [];
  const dinner = mealsAvailable ? dinnerFrom(readArray(dashboardData["today_meals"])) : undefined;

  const todayDate = localDateIn(now, timeZone);
  const dayOfWeek = new Date(todayDate + "T00:00:00Z").getUTCDay();
  // Family Hub week ranges run Monday through Sunday.
  const daysLeftThisWeek = (7 - dayOfWeek) % 7;
  const events = eventsIn(calendars);
  const available = (offset: number) =>
    calendarAvailable(calendars.length === 1 || offset <= daysLeftThisWeek ? calendars[0] : calendars[1]);
  const todayAvailable = available(0);
  const upcomingDates = Array.from({ length: UpcomingDays }, (_, index) => index + 1);
  const coveredDates = upcomingDates.filter(available);
  const unavailable: HouseholdSection[] = [];
  if (!todayAvailable) unavailable.push("today");
  if (coveredDates.length === 0) unavailable.push("upcoming");
  if (!choresAvailable) unavailable.push("chores");
  if (!mealsAvailable) unavailable.push("meals");
  if (unavailable.length === 4) {
    return fail({ kind: "malformed", detail: "no household sections available" });
  }

  return succeed({
    choresDueToday,
    overdueChoreCount: choresAvailable ? readArray(dashboardData["chores_overdue_list"]).length : 0,
    today: todayAvailable ? eventsOn(events, todayDate, timeZone) : [],
    upcoming: inCalendarOrder(coveredDates.flatMap((offset) =>
      eventsOn(events, dateDaysAfter(todayDate, offset), timeZone)), timeZone),
    ...(unavailable.length === 0 ? {} : { unavailable }),
    ...(coveredDates.length > 0 && coveredDates.length < UpcomingDays ? { upcomingPartial: true } : {}),
    ...(dinner === undefined ? {} : { dinner }),
  });
};

export type FamilyHubConfig = {
  readonly baseUrl: string;
  readonly accessToken: string;
  readonly timeZone: string;
  readonly fetch?: typeof globalThis.fetch;
};

export const familyHubHouseholdSource = ({
  baseUrl,
  accessToken,
  timeZone,
  fetch = globalThis.fetch,
}: FamilyHubConfig): HouseholdSource => {
  const get = async (path: string): Promise<unknown> => {
    const response = await fetchWithDeadline(fetch, new URL(path, baseUrl), {
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`family hub answered ${response.status} for ${path}`);
    }
    return response.json();
  };

  return {
    household: async (now) => {
      const today = localDateIn(now, timeZone);

      try {
        // No single endpoint covers this: the dashboard has chores and meals
        // but no events, the calendar has events but no overdue chores, and
        // chores name their assignee only by id.
        //
        // Two calendar calls, because the week view is anchored to the Monday
        // of whichever week the date falls in. This week alone runs out on a
        // Monday — it would reach only six days ahead — so the smallest range
        // that always covers today plus seven days is this week and the next.
        const results = await Promise.allSettled([
          get("/api/dashboard"),
          get(`/api/calendar?view=week&date=${today}`),
          get(`/api/calendar?view=week&date=${dateDaysAfter(today, UpcomingDays)}`),
          get("/api/users"),
        ]);
        if (results.slice(0, 3).every((result) => result.status === "rejected")) {
          return fail({ kind: "unreachable", detail: "all household feeds failed" });
        }
        const [dashboard, thisWeek, nextWeek, users] = results.map((result) =>
          result.status === "fulfilled" ? result.value : undefined);
        return parseHousehold({
          dashboard,
          calendars: [thisWeek, nextWeek],
          users,
          now,
          timeZone,
        });
      } catch (cause) {
        return fail({
          kind: "unreachable",
          detail: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
  };
};
