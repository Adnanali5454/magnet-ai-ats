import { useEffect, useMemo, useState } from "react";
import {
  createViewDay,
  createViewList,
  createViewMonthGrid,
  createViewWeek,
} from "@schedule-x/calendar";
import { createEventsServicePlugin } from "@schedule-x/events-service";
import { ScheduleXCalendar, useCalendarApp } from "@schedule-x/react";
// Schedule-X 4 reads the global Temporal object; the polyfill installs it (browser only, this file loads after mount)
import "temporal-polyfill/global";
import "@schedule-x/theme-default/dist/index.css";
import type { InterviewRow } from "@/lib/interviews-types";

const IST = "Asia/Kolkata";
const zdt = (iso: string) => Temporal.Instant.from(iso).toZonedDateTimeISO(IST);

/** Interviews on a Schedule-X calendar (week, day, month, list). Times are shown in IST; click an interview to open it. */
export function InterviewCalendar(props: { rows: InterviewRow[]; onOpen: (id: string) => void }) {
  // the calendar is browser only (it measures the page), so it mounts after the first paint
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? (
    <Inner {...props} />
  ) : (
    <div className="h-[70vh] min-h-[28rem] w-full animate-pulse rounded-2xl bg-muted" />
  );
}

function Inner({ rows, onOpen }: { rows: InterviewRow[]; onOpen: (id: string) => void }) {
  const dark = document.documentElement.classList.contains("dark");
  const events = useMemo(
    () =>
      rows
        .filter((r) => r.starts_at && r.ends_at && r.status !== "cancelled")
        .map((r) => ({
          id: r.id,
          title: `${r.candidate.name} · ${r.job.title}`,
          start: zdt(r.starts_at!),
          end: zdt(r.ends_at!),
          calendarId:
            r.status === "no_show" ? "noshow" : r.status === "completed" ? "done" : "live",
          people: r.participants.map((p) => p.name),
          location: r.location ?? undefined,
        })),
    [rows],
  );
  const eventsService = useMemo(() => createEventsServicePlugin(), []);
  const app = useCalendarApp(
    {
      views: [createViewWeek(), createViewDay(), createViewMonthGrid(), createViewList()],
      defaultView: "week",
      timezone: IST,
      isDark: dark,
      firstDayOfWeek: 1,
      dayBoundaries: { start: "08:00", end: "21:00" },
      calendars: {
        live: {
          colorName: "live",
          lightColors: { main: "#0b3550", container: "#fff1b8", onContainer: "#001f31" },
          darkColors: { main: "#fdd842", container: "#0b3550", onContainer: "#fff1b8" },
        },
        done: {
          colorName: "done",
          lightColors: { main: "#2f7d4f", container: "#dcf2e4", onContainer: "#14361f" },
          darkColors: { main: "#7ad39b", container: "#1c4a2e", onContainer: "#dcf2e4" },
        },
        noshow: {
          colorName: "noshow",
          lightColors: { main: "#b3261e", container: "#fadbd8", onContainer: "#410e0b" },
          darkColors: { main: "#f2877f", container: "#5a1c18", onContainer: "#fadbd8" },
        },
      },
      events: [],
      callbacks: { onEventClick: (e) => onOpen(String(e.id)) },
    },
    [eventsService],
  );
  useEffect(() => {
    if (app) eventsService.set(events);
  }, [app, events, eventsService]);
  return (
    <div className="sx-react-calendar-wrapper h-[70vh] min-h-[28rem] w-full" data-testid="calendar">
      <ScheduleXCalendar calendarApp={app} />
    </div>
  );
}
