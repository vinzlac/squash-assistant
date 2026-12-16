import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingRule } from "@squash-assistant/db/schema";
import type { GraphDependencies } from "./dependencies.js";
import { McpToolError } from "../mcp/client.js";

const listBookableHoldersMock = vi.fn<(...args: unknown[]) => Promise<{ userIds: string[] }>>();

vi.mock("../mcp/resaSquash.js", () => ({
  listAvailability: vi.fn(async () => ({ availability: [] })),
  listMyReservationsOnDate: vi.fn(async () => ({ userId: "api-user", reservations: [] })),
  listBookableHolders: (...args: unknown[]) => listBookableHoldersMock(...args),
}));

vi.mock("../planning/loadPlayerPlaySlots.js", () => ({
  loadPlaySlotsConfig: vi.fn(async () => ({
    defaults: { defaultMinPlaySlots: 2, defaultMaxPlaySlots: 2 },
    overrides: new Map(),
  })),
}));

vi.mock("./nodes/announce.js", () => ({
  resolveLiveJokerBookerId: vi.fn(async () => null),
}));

vi.mock("../mcp/accountMembers.js", () => ({
  fetchUnregisteredPlayerIds: vi.fn(async () => new Set<string>()),
}));

vi.mock("../planning/planJob.js", () => ({
  planJobBookings: vi.fn<(...args: unknown[]) => unknown[]>(() => []),
}));

const { computeJobPlan } = await import("./computeJobPlan.js");
const { planJobBookings } = await import("../planning/planJob.js");

const deps = { resaSquash: { client: {} }, db: {} } as unknown as GraphDependencies;
const bookingRule = { id: "r", resaSquashGroupId: "group-1", jokerBookerId: null } as unknown as BookingRule;

async function planOptions() {
  await computeJobPlan(deps, bookingRule, "2026-12-22", {}, []);
  return vi.mocked(planJobBookings).mock.calls[0]![6];
}

describe("computeJobPlan : liste des joueurs avec token", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(planJobBookings).mockClear();
    listBookableHoldersMock.mockReset();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("liste valide contenant le titulaire de la clé : passée au plan", async () => {
    listBookableHoldersMock.mockResolvedValueOnce({ userIds: ["api-user", "stefy"] });

    const options = await planOptions();

    expect(options?.bookableHolderIds).toEqual(new Set(["api-user", "stefy"]));
    expect(options?.excludedBookerIds).toEqual(new Set());
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("outil absent (exception JSON-RPC) : liste inconnue", async () => {
    listBookableHoldersMock.mockRejectedValueOnce(new Error("MCP error -32602: Tool list_bookable_holders not found"));

    const options = await planOptions();

    expect(options?.bookableHolderIds).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("résultat isError : liste inconnue", async () => {
    listBookableHoldersMock.mockRejectedValueOnce(
      new McpToolError("list_bookable_holders", "PLAYERS_NOT_ALLOWED", {}, "refus"),
    );

    const options = await planOptions();

    expect(options?.bookableHolderIds).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["userIds chaîne", { userIds: "api-user" }],
    ["userIds mixte", { userIds: ["api-user", 42] }],
    ["résultat absent", undefined],
  ])("forme invalide (%s) : liste inconnue", async (_label, payload) => {
    listBookableHoldersMock.mockResolvedValueOnce(payload as never);

    const options = await planOptions();

    expect(options?.bookableHolderIds).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("liste sans le titulaire de la clé : invraisemblable, liste inconnue", async () => {
    listBookableHoldersMock.mockResolvedValueOnce({ userIds: ["stefy"] });

    const options = await planOptions();

    expect(options?.bookableHolderIds).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("aucun log ne contient la liste", async () => {
    listBookableHoldersMock.mockResolvedValueOnce({ userIds: ["stefy"] });
    await planOptions();
    vi.mocked(planJobBookings).mockClear();
    listBookableHoldersMock.mockRejectedValueOnce(new Error("indisponible"));
    await planOptions();

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("stefy");
  });
});
