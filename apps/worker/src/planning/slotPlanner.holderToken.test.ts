import { beforeEach, describe, expect, it, vi } from "vitest";

// Fichier à part : l'espion sur `assignNames` toucherait tous les tests d'un fichier partagé.
vi.mock("./slotNames.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./slotNames.js")>();
  return { ...actual, assignNames: vi.fn(actual.assignNames) };
});

import { assignNames } from "./slotNames.js";
import { HOLDER_TOKEN_WARNING_MARK, planSlots, type SlotPlannerInput } from "./slotPlanner.js";

const TIMES: Array<[string, string]> = [
  ["18H45", "19H30"],
  ["19H30", "20H15"],
  ["20H15", "21H00"],
];

function courts(only?: string): SlotPlannerInput["availableSlots"] {
  return [4, 3].flatMap((court) =>
    TIMES.filter(([begin]) => only === undefined || begin === only).map(([beginTime, endTime]) => ({
      sessionId: `s-${court}-${beginTime}`,
      court,
      beginTime,
      endTime,
    })),
  );
}

function input(overrides: Partial<SlotPlannerInput> = {}): SlotPlannerInput {
  return {
    arrivals: [
      { playerId: "vinz", voteTime: "18H45" },
      { playerId: "mouss", voteTime: "18H45" },
    ],
    availableSlots: courts(),
    playerPlaySlots: new Map(),
    maxCourtsPerSlot: 2,
    maxPlayersPerCourt: 2,
    preferMinPlayersPerCourt: false,
    courtPriority: [4, 3, 2, 1],
    availabilityWindowHours: 3,
    maxDailyReservationsPerPlayer: 2,
    priorityBookers: [],
    lenderIds: [],
    jokerBookerId: null,
    nameBlockedIds: new Set(),
    excludedBookerIds: new Set(),
    bookableHolderIds: null,
    ...overrides,
  };
}

function journal() {
  return vi.mocked(assignNames).mock.calls.map(([lines, pool]) => ({
    slot: lines.at(-1)!.slotTime,
    enforce: pool.enforceHolderToken,
    joker: pool.jokerId,
  }));
}

const warningsWithMark = (warnings: readonly string[]) => warnings.filter((w) => w.startsWith(HOLDER_TOKEN_WARNING_MARK));

describe("planSlots — token du joueur principal (D2, D4)", () => {
  beforeEach(() => {
    vi.mocked(assignNames).mockClear();
  });

  it("ordre des modes : contrainte sans joker, contrainte avec joker, puis sans contrainte", () => {
    planSlots(input({ jokerBookerId: "joshua", bookableHolderIds: new Set(["api"]) }));

    expect(journal()).toEqual([
      { slot: "18H45", enforce: true, joker: null },
      { slot: "18H45", enforce: true, joker: "joshua" },
      { slot: "18H45", enforce: false, joker: null },
      // Repli collant : aucune recherche contrainte après un repli.
      { slot: "19H30", enforce: false, joker: null },
    ]);
  });

  it("contrainte avec joker préférée à sans contrainte", () => {
    const plan = planSlots(
      input({
        jokerBookerId: "joshua",
        bookableHolderIds: new Set(["vinz"]),
        nameBlockedIds: new Set(["mouss"]),
        availableSlots: courts("18H45").filter((s) => s.court === 4),
      }),
    );

    expect(journal().filter((c) => c.slot === "18H45")).toEqual([
      { slot: "18H45", enforce: true, joker: null },
      { slot: "18H45", enforce: true, joker: "joshua" },
    ]);
    expect(plan.slots[0]!.courts[0]).toMatchObject({ userId: "vinz", partnerId: "joshua" });
    expect(warningsWithMark(plan.warnings)).toEqual([]);
  });

  it("pas de repli quand tous les modes d'un nombre de courts échouent", () => {
    planSlots(
      input({
        arrivals: ["a", "b", "c", "d"].map((playerId) => ({ playerId, voteTime: "18H45" })),
        bookableHolderIds: new Set(["a"]),
        nameBlockedIds: new Set(["c", "d"]),
      }),
    );

    expect(journal().find((c) => c.slot === "19H30")!.enforce).toBe(true);
  });

  it("un seul avertissement par joueur, avec ses heures", () => {
    const plan = planSlots(input({ jokerBookerId: "joshua", bookableHolderIds: new Set(["api"]) }));

    expect(warningsWithMark(plan.warnings)).toEqual([
      "⚠️ Token TeamR : vinz n'a pas de token TeamR (lignes de 18H45, 19H30) : il doit se connecter une fois sur resa-squash avant la réservation.",
    ]);
  });

  it("liste null : aucun appel contraint, aucun avertissement", () => {
    const plan = planSlots(input({ jokerBookerId: "joshua", bookableHolderIds: null }));

    expect(journal().every((c) => !c.enforce)).toBe(true);
    expect(warningsWithMark(plan.warnings)).toEqual([]);
  });

  it("aucun court perdu à cause de la contrainte", () => {
    const linesOf = (list: ReadonlySet<string> | null) =>
      planSlots(input({ jokerBookerId: "joshua", bookableHolderIds: list })).slots.flatMap((s) => s.courts).length;

    expect(linesOf(new Set(["api"]))).toBe(linesOf(null));
    expect(linesOf(null)).toBe(2);
  });

  it("mode final exposé : holderTokenEnforced", () => {
    const fallback = planSlots(input({ jokerBookerId: "joshua", bookableHolderIds: new Set(["api"]) }));
    const constrained = planSlots(
      input({
        jokerBookerId: "joshua",
        bookableHolderIds: new Set(["vinz"]),
        nameBlockedIds: new Set(["mouss"]),
        availableSlots: courts("18H45").filter((s) => s.court === 4),
      }),
    );
    const unknown = planSlots(input({ jokerBookerId: "joshua", bookableHolderIds: null }));

    expect(fallback.holderTokenEnforced).toBe(false);
    expect(constrained.holderTokenEnforced).toBe(true);
    expect(unknown.holderTokenEnforced).toBe(false);
  });
});
