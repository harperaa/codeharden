import { describe, expect, it } from "vitest";
import { messageTime } from "@/components/harden/message-time/format";

/**
 * The timestamps on a conversation's messages and turns: the time in the viewer's zone and
 * locale, the date only on another day, the year only in another year, and how long ago. Every
 * case names its locale and zone and passes the clock, so none depends on the machine.
 */

const US = { locale: "en-US", timeZone: "America/New_York" };
// Tuesday 1 December 2026, 6:52 PM in New York.
const NOW = Date.parse("2026-12-01T23:52:00Z");
// ICU puts a narrow no-break space before AM/PM; compare with plain spaces.
const plain = (s: string | undefined) => s?.replace(/\s/g, " ");
const at = (iso: string, now = NOW, zone = US) => {
  const t = messageTime(iso, now, zone);
  return { time: plain(t?.time), relative: t?.relative, full: plain(t?.full) };
};

describe("messageTime", () => {
  it("shows the time only on the same day, with minutes ago", () => {
    expect(at("2026-12-01T23:49:00Z")).toMatchObject({ time: "6:49 PM", relative: "3 min ago" });
  });

  it("says just now under a minute", () => {
    expect(at("2026-12-01T23:51:30Z").relative).toBe("just now");
  });

  it("counts hours", () => {
    expect(at("2026-12-01T21:50:00Z")).toMatchObject({ time: "4:50 PM", relative: "2 h ago" });
  });

  it("adds the weekday and date for yesterday", () => {
    expect(at("2026-11-30T23:49:00Z")).toMatchObject({
      time: "Mon, Nov 30, 6:49 PM",
      relative: "yesterday",
    });
  });

  it("counts days earlier this year", () => {
    expect(at("2026-11-26T23:49:00Z")).toMatchObject({
      time: "Thu, Nov 26, 6:49 PM",
      relative: "5 days ago",
    });
  });

  it("adds the year for another year", () => {
    expect(at("2025-11-30T23:49:00Z").time).toBe("Nov 30, 2025, 6:49 PM");
  });

  it("goes by the calendar day in the viewer's zone, not by 24 hours", () => {
    // 11:55 PM Monday, seen at 12:05 AM Tuesday.
    expect(at("2026-12-01T04:55:00Z", Date.parse("2026-12-01T05:05:00Z"))).toMatchObject({
      time: "Mon, Nov 30, 11:55 PM",
      relative: "10 min ago",
    });
  });

  it("shows a time ahead of the clock as just now, never as in the future", () => {
    expect(at("2026-12-01T23:54:00Z")).toMatchObject({ time: "6:54 PM", relative: "just now" });
  });

  it("stays right across a daylight-saving change", () => {
    // 1:30 AM EDT on 1 November 2026, seen at 2:30 AM EST: the clocks went back in between.
    const now = Date.parse("2026-11-01T07:30:00Z");
    expect(at("2026-11-01T05:30:00Z", now)).toMatchObject({ time: "1:30 AM", relative: "2 h ago" });
    expect(at("2026-11-01T05:30:00Z", now).full).toContain("EDT");
    // The evening before the change is still "yesterday" by the calendar.
    expect(at("2026-10-31T22:00:00Z", now).time).toBe("Sat, Oct 31, 6:00 PM");
  });

  it("uses the locale's clock and the zone it is given", () => {
    expect(
      at("2026-12-01T23:49:00Z", NOW, { locale: "en-GB", timeZone: "Europe/London" }).time,
    ).toBe("23:49");
    // Already Wednesday morning in Tokyo, where the viewer's clock says the same.
    expect(at("2026-12-01T23:49:00Z", NOW, { locale: "en-US", timeZone: "Asia/Tokyo" }).time).toBe(
      "8:49 AM",
    );
  });

  it("knows today in a locale with other digits and another calendar", () => {
    for (const locale of ["ar-EG-u-nu-arab", "th-TH-u-ca-buddhist"]) {
      const t = messageTime("2026-12-01T23:49:00Z", NOW, { locale, timeZone: "America/New_York" });
      // Time only: the same day, so no date and no year.
      expect(t?.time).toBe(
        new Intl.DateTimeFormat(locale, {
          hour: "numeric",
          minute: "2-digit",
          timeZone: "America/New_York",
        }).format(Date.parse("2026-12-01T23:49:00Z")),
      );
    }
  });

  it("gives the full date and zone for the tooltip, and the ISO instant", () => {
    const t = messageTime("2026-12-01T23:49:00Z", NOW, US);
    expect(plain(t?.full)).toBe("Tuesday, December 1, 2026 at 6:49:00 PM EST");
    expect(t?.dateTime).toBe("2026-12-01T23:49:00.000Z");
  });

  it("shows nothing without a readable time", () => {
    expect(messageTime(undefined, NOW, US)).toBeNull();
    expect(messageTime(null, NOW, US)).toBeNull();
    expect(messageTime("", NOW, US)).toBeNull();
    expect(messageTime("not a time", NOW, US)).toBeNull();
  });
});
