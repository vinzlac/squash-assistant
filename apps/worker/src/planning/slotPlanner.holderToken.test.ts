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
    enforce: pool.maxUncoveredLines === 0,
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

describe("planSlots — repli qui économise les porteurs de token (D9)", () => {
  beforeEach(() => {
    vi.mocked(assignNames).mockClear();
  });

  const allCourts = (count: number): SlotPlannerInput["availableSlots"] =>
    [4, 3, 2, 1].slice(0, count).flatMap((court) =>
      TIMES.map(([beginTime, endTime]) => ({ sessionId: `s-${court}-${beginTime}`, court, beginTime, endTime })),
    );
  const players = (ids: readonly string[]) => ids.map((playerId) => ({ playerId, voteTime: "18H45" }));
  const budgets = () =>
    vi.mocked(assignNames).mock.calls.map(([lines, pool], i) => ({
      slot: lines.at(-1)!.slotTime,
      budget: pool.maxUncoveredLines,
      found: vi.mocked(assignNames).mock.results[i]!.value !== null,
    }));
  const holderLines = (plan: ReturnType<typeof planSlots>, holders: ReadonlySet<string>) =>
    plan.slots.flatMap((s) => s.courts).filter((c) => holders.has(c.userId)).length;

  // 3 courts, deux porteurs (a, b) assis ensemble par la répartition : D2 impossible (3 lignes par créneau).
  const threeCourts = (bookableHolderIds: ReadonlySet<string> | null) =>
    input({
      arrivals: players(["a", "b", "c", "d", "e", "f"]),
      availableSlots: allCourts(3),
      maxCourtsPerSlot: 3,
      bookableHolderIds,
    });

  it("repli : le plan couvre le plus de courts possible", () => {
    const holders = new Set(["a", "b"]);
    const plan = planSlots(threeCourts(holders));
    const unknown = planSlots(threeCourts(null));

    const lines = plan.slots.flatMap((s) => s.courts);
    expect(lines).toHaveLength(unknown.slots.flatMap((s) => s.courts).length);
    expect(lines).toHaveLength(6);
    // Un porteur par créneau et par ligne au plus : 2 lignes couvertes par créneau, le maximum.
    expect(holderLines(plan, holders)).toBe(4);
    for (const slot of plan.slots) {
      const principals = slot.courts.map((c) => c.userId).filter((id) => holders.has(id));
      expect(principals.sort()).toEqual(["a", "b"]);
    }
    expect(plan.holderTokenEnforced).toBe(false);
  });

  it("liste null : aucun appel à budget fini, porteurs ignorés comme avant", () => {
    const plan = planSlots(threeCourts(null));

    expect(budgets().every((c) => c.budget === Number.POSITIVE_INFINITY)).toBe(true);
    expect(plan.slots[0]!.courts.map((c) => [c.userId, c.partnerId])).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
    ]);
  });

  it("repli collant : budget minimum non redescendu", () => {
    // 4 courts puis 1 court, un seul porteur (a) : 3 lignes sans porteur au moins dès le 1er créneau.
    // Au 2e créneau (5 lignes), la capacité de a (4 crédits) n'exclut que le budget 0 : sans le
    // minimum collant, la dichotomie sur [1, 4] essaierait d'abord le budget 2.
    const fourThenOne = allCourts(4).filter((s) => s.beginTime === "18H45" || (s.beginTime === "19H30" && s.court === 4));
    planSlots(
      input({
        arrivals: players(["a", "b", "c", "d", "e", "f", "g", "h"]),
        availableSlots: fourThenOne,
        maxCourtsPerSlot: 4,
        maxDailyReservationsPerPlayer: 4,
        bookableHolderIds: new Set(["a"]),
      }),
    );

    const calls = budgets();
    const first = calls.filter((c) => c.slot === "18H45");
    const acquired = Math.min(...first.filter((c) => c.found).map((c) => c.budget));
    expect(acquired).toBe(3);
    const fallbackAt = calls.findIndex((c) => c.found && c.budget > 0);
    expect(calls.slice(fallbackAt + 1).some((c) => c.budget === 0)).toBe(false);
    const second = calls.filter((c) => c.slot === "19H30");
    expect(second.length).toBeGreaterThan(0);
    expect(second.every((c) => c.budget >= acquired)).toBe(true);
  });

  it("durée bornée : repli défavorable, sondes exhaustives de la dichotomie", () => {
    // Crédits rares (c, d, e non réinscrits, c porteur sans crédit) : les sondes sous le vrai minimum
    // sont exhaustives. Garde anti-blocage, pas un benchmark : ≈ 0,7 s mesuré (≈ 0,15 s avec une liste
    // null) ; la borne de 5 s attrape une recherche qui ne serait plus bornée.
    const scarce = (bookableHolderIds: ReadonlySet<string> | null) =>
      input({
        arrivals: players(["a", "b", "c", "d", "e", "f", "g", "h"]),
        availableSlots: allCourts(4),
        maxCourtsPerSlot: 4,
        lenderIds: ["l1", "l2"],
        nameBlockedIds: new Set(["c", "d", "e"]),
        bookableHolderIds,
      });
    const start = performance.now();
    const plan = planSlots(scarce(new Set(["a", "b", "c"])));
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(5000);
    const linesOf = (p: ReturnType<typeof planSlots>) => p.slots.flatMap((s) => s.courts).length;
    expect(linesOf(plan)).toBe(linesOf(planSlots(scarce(null))));
  });

  it("holderTokenBudgeted : vrai pour un budget fini (contraint ou repli économe), faux sinon", () => {
    const economical = planSlots(threeCourts(new Set(["a", "b"])));
    const infinite = planSlots(input({ jokerBookerId: "joshua", bookableHolderIds: new Set(["api"]) }));
    const constrained = planSlots(
      input({ jokerBookerId: "joshua", bookableHolderIds: new Set(["vinz"]), nameBlockedIds: new Set(["mouss"]), availableSlots: courts("18H45").filter((s) => s.court === 4) }),
    );

    expect(economical.holderTokenBudgeted).toBe(true);
    expect(infinite.holderTokenBudgeted).toBe(false);
    expect(constrained.holderTokenBudgeted).toBe(true);
    expect(planSlots(threeCourts(null)).holderTokenBudgeted).toBe(false);
  });
});
