import { describe, expect, it, vi } from "vitest";

const callToolMock = vi.fn();
vi.mock("./client.js", () => ({
  callTool: (...args: unknown[]) => callToolMock(...args),
}));

const { listAvailability, listBookableHolders, listMyReservationsOnDate } = await import("./resaSquash.js");

describe("listAvailability", () => {
  it("transmet dateFrom/dateTo/courts et renvoie le payload tel quel", async () => {
    const payload = {
      dateFrom: "2026-08-04",
      dateTo: "2026-08-04",
      availability: [
        {
          date: "2026-08-04",
          slots: [
            {
              id: "sess-1",
              court: 4,
              time: "18H45",
              endTime: "19H30",
              date: "2026-08-04",
              participants: 0,
              available: true,
              users: [],
            },
          ],
        },
      ],
    };
    callToolMock.mockResolvedValueOnce(payload);

    const result = await listAvailability({} as never, "2026-08-04", "2026-08-04", [4]);

    expect(callToolMock).toHaveBeenCalledWith({}, "list_availability", {
      dateFrom: "2026-08-04",
      dateTo: "2026-08-04",
      courts: [4],
    });
    expect(result).toEqual(payload);
  });
});

describe("listMyReservationsOnDate", () => {
  it("transmet onDate/timeZone et renvoie userId + reservations", async () => {
    const payload = { userId: "api-user-1", onDate: "2026-08-04", timeZone: "Europe/Paris", reservations: [] };
    callToolMock.mockResolvedValueOnce(payload);

    const result = await listMyReservationsOnDate({} as never, "2026-08-04", "Europe/Paris");

    expect(callToolMock).toHaveBeenCalledWith({}, "list_my_reservations_on_date", {
      onDate: "2026-08-04",
      timeZone: "Europe/Paris",
    });
    expect(result.userId).toBe("api-user-1");
  });
});

describe("reserveSlot", () => {
  it("force toujours la réservation directe (force: true) — squash-assistant décide seul du « quand » (ADR-031)", async () => {
    callToolMock.mockResolvedValueOnce({});
    const { reserveSlot } = await import("./resaSquash.js");
    await reserveSlot({} as never, {
      sessionId: "sess-1",
      userId: "u1",
      partnerId: "u2",
      startDate: "2026-09-22T18:45:00.000Z",
      groupId: "g1",
    });
    expect(callToolMock).toHaveBeenLastCalledWith({}, "reserve_slot", {
      sessionId: "sess-1",
      userId: "u1",
      partnerId: "u2",
      startDate: "2026-09-22T18:45:00.000Z",
      groupId: "g1",
      force: true,
    });
  });
});

describe("listBookableHolders", () => {
  it("appelle list_bookable_holders sans argument et renvoie les ids", async () => {
    callToolMock.mockResolvedValueOnce({ userIds: ["a"] });

    const result = await listBookableHolders({} as never);

    expect(callToolMock).toHaveBeenLastCalledWith({}, "list_bookable_holders");
    expect(result).toEqual({ userIds: ["a"] });
  });
});
