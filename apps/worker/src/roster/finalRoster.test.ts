import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingRule, JobRun } from "@squash-assistant/db/schema";
import type { Identities, RosterFinal, RosterPlanSnapshot, VoteEventRow, VotePhoto } from "@squash-assistant/db/rosterTypes";
import type { GraphDependencies } from "../graph/dependencies.js";
import type { BookingPlanGroup, ReservationFailure } from "../graph/state.js";

vi.mock("../mcp/resaSquash.js", () => ({ lookupPlayerByPhone: vi.fn(async () => ({ found: false })) }));
vi.mock("../telegram/telegram.js", () => ({ sendTelegramMessage: vi.fn(async () => {}) }));
vi.mock("./rosterStore.js", () => ({
  listPollVoteEvents: vi.fn(async () => []),
  mergeRosterIdentities: vi.fn(async () => {}),
  saveRosterFinal: vi.fn(async () => {}),
}));
vi.mock("./publishRoster.js", () => ({ publishRoster: vi.fn(async () => "published") }));
vi.mock("../planning/loadPlayerPlaySlots.js", () => ({ loadPlaySlotsConfig: vi.fn() }));

const { buildRosterFinal, computeLiveRosters, publishFinalRoster } = await import("./finalRoster.js");
const { __resetRefreshVotesTelegramLogForTests } = await import("./refreshVotes.js");
const { lookupPlayerByPhone } = await import("../mcp/resaSquash.js");
const { loadPlaySlotsConfig } = await import("../planning/loadPlayerPlaySlots.js");
const { listPollVoteEvents, saveRosterFinal } = await import("./rosterStore.js");
const { sendTelegramMessage } = await import("../telegram/telegram.js");

const deps = {
  db: {} as never,
  resaSquash: { client: {} as never, close: async () => {} },
  telegram: { botToken: "t", chatId: "c" },
} as unknown as Pick<GraphDependencies, "db" | "resaSquash" | "telegram">;

const GROUP = "group@g.us";
const TIMES = ["9H00", "10H30"];
const rule = { id: "rule-1", whatsappGroupJid: GROUP, candidateStartTimes: TIMES } as BookingRule;

const snapshot: RosterPlanSnapshot = {
  tPlan: "2026-10-25T18:00:00.000Z",
  state: {
    "tel:+331": { option: "9H00", lastAt: 1000 },
    "tel:+332": { option: "9H00", lastAt: 1100 },
    "tel:+333": { option: "10H30", lastAt: 1200 },
    "tel:+335": { option: null, lastAt: 1500 },
  },
  integratedEventIds: ["e0"],
};

const photo: VotePhoto = {
  capturedAt: "2026-10-24T10:00:00.000Z",
  integratedEventIds: ["e0"],
  voters: [
    { key: "tel:+331", phone: "+331", waName: "Henry", option: "9H00", votedAt: 1000 },
    { key: "tel:+332", phone: "+332", waName: "Stef", option: "9H00", votedAt: 1100 },
    { key: "tel:+333", phone: "+333", waName: "Lulu", option: "10H30", votedAt: 1200 },
    { key: "tel:+335", phone: "+335", waName: "Nono", option: "Non", votedAt: 1500 },
  ],
};
const identities: Identities = {
  "tel:+331": { userId: "u1", name: "Henry" },
  "tel:+332": { userId: "u2", name: "Stef" },
  "tel:+333": { userId: "u3", name: "Lulu" },
};

function booking(sessionId: string, slotTime: string) {
  return { sessionId, court: 4, userId: "u1", partnerId: "u2", slotTime, slotEndTime: "x", startDate: "d" };
}

function planGroup(startTime: string, bookings: ReturnType<typeof booking>[]): BookingPlanGroup {
  return { startTime, plan: { proposedBookings: bookings, warnings: [] } as never, outOfWindowSessionIds: [] };
}

function failure(sessionId: string): ReservationFailure {
  return { sessionId, court: 4, slotTime: "9H00", slotEndTime: "9H45", userId: "u1", partnerId: "u2", reason: null, message: "m", rawError: "r" };
}

const texts = { title: "🏸 Réservation", courtsBlock: "Court 4 : 9h00-9h45", failuresNote: "", capacityNote: "" };

describe("buildRosterFinal (spec roster vivant §4.5, R1-5)", () => {
  it("buildRosterFinal : heure avec créneau pris → capacity = nb de oui", () => {
    const final = buildRosterFinal({
      snapshot,
      groups: [planGroup("9H00", [booking("s1", "9H00")]), planGroup("10H30", [booking("s2", "10H30")])],
      failures: [],
      candidateStartTimes: TIMES,
      realBooking: true,
      ...texts,
    });
    expect(final).toEqual({
      base: snapshot,
      hours: [{ time: "9H00", capacity: 2 }, { time: "10H30", capacity: 1 }],
      realBooking: true,
      ...texts,
    });
  });

  it("buildRosterFinal : heure dont tous les créneaux sont refusés → capacity 0", () => {
    const final = buildRosterFinal({
      snapshot,
      groups: [planGroup("9H00", [booking("s1", "9H00"), booking("s3", "9H45")]), planGroup("10H30", [booking("s2", "10H30")])],
      failures: [failure("s1"), failure("s3")],
      candidateStartTimes: TIMES,
      realBooking: true,
      ...texts,
    });
    expect(final.hours).toEqual([{ time: "9H00", capacity: 0 }, { time: "10H30", capacity: 1 }]);
  });

  it("buildRosterFinal : heure dont le seul votant a été déplacé (groupe vide) → capacity 0", () => {
    const final = buildRosterFinal({
      snapshot,
      groups: [planGroup("9H00", [booking("s1", "9H00"), booking("s2", "9H00")]), planGroup("10H30", [])],
      failures: [],
      candidateStartTimes: TIMES,
      realBooking: false,
      ...texts,
    });
    expect(final.hours).toEqual([{ time: "9H00", capacity: 2 }, { time: "10H30", capacity: 0 }]);
  });

  // Samedi 2027-01-02 : 3 « oui » au plan, 2 courts réservés 90 min (le 4e nom est un prête-nom).
  const saturday = {
    snapshot: {
      ...snapshot,
      state: { "tel:+331": { option: "10H30", lastAt: 1 }, "tel:+332": { option: "10H30", lastAt: 2 }, "tel:+333": { option: "10H30", lastAt: 3 } },
    },
    groups: [planGroup("10H30", [booking("a", "10H30"), booking("b", "10H30"), booking("c", "11H15"), booking("d", "11H15")])],
    candidateStartTimes: TIMES,
    realBooking: true,
    ...texts,
  };

  it("places selon le temps réservé : 3 oui, 2 courts de 90 min → 4 places", () => {
    expect(buildRosterFinal({ ...saturday, failures: [] }).hours).toEqual([{ time: "10H30", capacity: 4 }]);
  });

  it("une ligne refusée n'ouvre pas de place", () => {
    expect(buildRosterFinal({ ...saturday, failures: [failure("d")] }).hours).toEqual([{ time: "10H30", capacity: 3 }]);
  });

  it("une ligne hors fenêtre ne compte pas comme prise", () => {
    const final = buildRosterFinal({
      snapshot,
      groups: [{ ...planGroup("9H00", [booking("s1", "9H00")]), outOfWindowSessionIds: ["s1"] }, planGroup("10H30", [booking("s2", "10H30")])],
      failures: [],
      candidateStartTimes: TIMES,
      realBooking: false,
      ...texts,
    });
    expect(final.hours[0]).toEqual({ time: "9H00", capacity: 0 });
  });
});

function event(overrides: Partial<VoteEventRow>): VoteEventRow {
  return {
    eventId: "e1",
    eventType: "poll_vote_creation",
    createdAt: new Date(3000),
    occurredAt: new Date(3000),
    actorPhone: "+334",
    actorJid: "334@s.whatsapp.net",
    actorName: "Max",
    selectedOptions: ["9H00"],
    previousOptions: [],
    ...overrides,
  };
}

function job(overrides: Partial<JobRun> = {}): JobRun {
  return {
    id: "job-1",
    targetDate: "2026-11-01",
    pollMsgId: "poll-msg",
    candidateStartTimes: TIMES,
    rosterPhoto: photo,
    rosterIdentities: identities,
    rosterPlanSnapshot: snapshot,
    rosterFinal: null,
    ...overrides,
  } as JobRun;
}

const final: RosterFinal = {
  base: snapshot,
  hours: [{ time: "9H00", capacity: 2 }, { time: "10H30", capacity: 1 }],
  realBooking: true,
  ...texts,
};

describe("computeLiveRosters (spec roster vivant §4.5, P2-4)", () => {
  beforeEach(() => {
    vi.mocked(listPollVoteEvents).mockReset().mockResolvedValue([]);
    vi.mocked(lookupPlayerByPhone).mockReset().mockResolvedValue({ found: false });
    vi.mocked(sendTelegramMessage).mockClear();
    __resetRefreshVotesTelegramLogForTests();
  });

  it("job legacy (roster_photo nul) : null", async () => {
    expect(await computeLiveRosters(deps, job({ rosterPhoto: null }), rule, "Samedi")).toBeNull();
  });

  it("computeLiveRosters : un vote après le plan est appliqué (attente), jamais réécrit au tick suivant", async () => {
    vi.mocked(listPollVoteEvents).mockResolvedValue([event({ eventId: "e0" }), event({ eventId: "e1" })]);

    const first = await computeLiveRosters(deps, job(), rule, "Samedi", { final });
    const second = await computeLiveRosters(deps, job(), rule, "Samedi", { final });

    expect(listPollVoteEvents).toHaveBeenCalledWith(deps.db, { chatJid: GROUP, pollMsgId: "poll-msg" });
    expect(first!.phase).toBe("final");
    expect(first!.text).toContain("⏰ 9h (2/2) : Henry, Stef");
    expect(first!.text).toContain("⏳ En attente 9h : Max");
    expect(first!.text).toContain("Pour te désister");
    expect(first!.rosters.find((r) => r.time === "9H00")!.waiting).toEqual(["tel:+334"]);
    expect(second!.text).toBe(first!.text);
  });

  it("vote après le plan avec une place jamais prise : inscrit directement, sans « remplace »", async () => {
    const roomy = { ...final, hours: [{ time: "9H00", capacity: 3 }, { time: "10H30", capacity: 1 }] };
    const before = await computeLiveRosters(deps, job(), rule, "Samedi", { final: roomy });
    expect(before!.text).toContain("⏰ 9h (2/3) : Henry, Stef — 1 place libre");

    vi.mocked(listPollVoteEvents).mockResolvedValue([event({ eventId: "e1" })]);
    const after = await computeLiveRosters(deps, job(), rule, "Samedi", { final: roomy });
    expect(after!.text).toContain("⏰ 9h (3/3) : Henry, Stef, Max");
    expect(after!.text).not.toContain("En attente");
  });

  // R2-16 / BR1-6 : un retrait sans option (avant ni après) est un désistement, la place passe au premier en attente.
  const maxWaiting = event({ eventId: "e1" });
  const henryEmptyRetraction = event({
    eventId: "e2",
    occurredAt: new Date(4000),
    actorPhone: "+331",
    actorName: "Henry",
    actorJid: "331@s.whatsapp.net",
    selectedOptions: [],
    previousOptions: [],
  });

  it("retrait vide d'un inscrit : le premier en attente prend sa place, Telegram avec l'ancienne option", async () => {
    vi.mocked(listPollVoteEvents).mockResolvedValue([maxWaiting, henryEmptyRetraction]);

    const result = await computeLiveRosters(deps, job(), rule, "Samedi", { final });

    expect(result!.text).toContain("Max (remplace Henry)");
    expect(result!.text).not.toContain("En attente 9h");
    const telegrams = vi.mocked(sendTelegramMessage).mock.calls.map(([, text]) => text);
    // Max (+334) est un votant tardif inconnu de resa-squash : son Telegram B1-4 s'ajoute, indépendamment du retrait.
    const retractions = telegrams.filter((t) => t.includes("désistement"));
    expect(retractions).toHaveLength(1);
    expect(retractions[0]).toContain("avait 9H00");
    expect(retractions[0]).toContain("Henry (331@s.whatsapp.net)");
    expect(telegrams.filter((t) => !t.includes("désistement")).join("\n")).toContain("Max");
  });

  it("retrait vide puis revote de la même heure à la même seconde : Henry repasse en fin d'attente", async () => {
    const henryRevote = event({
      eventId: "e3",
      occurredAt: new Date(4000),
      actorPhone: "+331",
      actorName: "Henry",
      actorJid: "331@s.whatsapp.net",
      selectedOptions: ["9H00"],
      previousOptions: [],
    });
    vi.mocked(listPollVoteEvents).mockResolvedValue([maxWaiting, henryEmptyRetraction, henryRevote]);

    const result = await computeLiveRosters(deps, job(), rule, "Samedi", { final });

    expect(result!.text).toContain("Max (remplace Henry)");
    expect(result!.text).toContain("⏳ En attente 9h : Henry");
  });

  it("utilise job.rosterFinal sans option", async () => {
    const result = await computeLiveRosters(deps, job({ rosterFinal: final }), rule, "Samedi");
    expect(result!.phase).toBe("final");
    expect(result!.text.startsWith("🏸 Réservation")).toBe(true);
  });

  it("sans rosterFinal : texte provisoire (photo + événements), un « Non » passé à « oui » affiché par son nom", async () => {
    vi.mocked(listPollVoteEvents).mockResolvedValue([
      event({ eventId: "e1", actorPhone: "+335", actorName: "Nono", selectedOptions: ["10H30"], previousOptions: ["Non"] }),
    ]);

    const result = await computeLiveRosters(deps, job({ rosterPlanSnapshot: null }), rule, "Samedi");

    expect(result!.phase).toBe("provisional");
    expect(result!.rosters).toEqual([]);
    expect(result!.text).toContain("Lulu, Nono");
    expect(result!.text).toContain("Les courts arrivent bientôt 😉");
  });

  it("heure fusionnée sur la session d'une autre heure : ses joueurs ont une place (ADR-039)", () => {
    const merged = planGroup("10H30", []);
    merged.plan = { ...merged.plan, meta: { courtGroups: [{ members: ["u3"], sessionIds: ["s1"] }] } } as never;
    const base = { snapshot, candidateStartTimes: TIMES, realBooking: true, ...texts };
    const kept = buildRosterFinal({ ...base, groups: [planGroup("9H00", [booking("s1", "9H00")]), merged], failures: [] });
    expect(kept.hours).toEqual([{ time: "9H00", capacity: 2 }, { time: "10H30", capacity: 1 }]);
    // Session d'accueil refusée : plus de place pour personne.
    const refused = buildRosterFinal({ ...base, groups: [planGroup("9H00", [booking("s1", "9H00")]), merged], failures: [failure("s1")] });
    expect(refused.hours).toEqual([{ time: "9H00", capacity: 0 }, { time: "10H30", capacity: 0 }]);
  });
});

describe("publishFinalRoster : places selon le temps réservé", () => {
  const defaults = { defaultMinPlaySlots: 2, defaultMaxPlaySlots: 2 };
  // 2 « oui » à 9H00 (Henry u1, Stef u2), 1 court de 3 créneaux : la 3e place dépend de leurs minimums.
  const publish = async (ruleOver: Partial<BookingRule> = {}) => {
    vi.mocked(saveRosterFinal).mockClear();
    await publishFinalRoster({
      deps: deps as GraphDependencies,
      job: job(),
      snapshot,
      rule: { ...rule, maxPlayersPerCourt: 3, ...ruleOver },
      ruleLabel: "Samedi",
      notifyJid: GROUP,
      groups: [planGroup("9H00", [booking("s1", "9H00"), booking("s2", "9H45"), booking("s3", "10H30")])],
      failures: [],
      realBooking: true,
      ...texts,
    });
    return vi.mocked(saveRosterFinal).mock.calls[0]![2].hours[0];
  };

  beforeEach(() => {
    vi.mocked(listPollVoteEvents).mockReset().mockResolvedValue([]);
    vi.mocked(loadPlaySlotsConfig).mockReset().mockResolvedValue({ defaults, overrides: new Map() });
  });

  it("minimum par défaut : une 3e place", async () => {
    expect(await publish()).toEqual({ time: "9H00", capacity: 3 });
  });

  it("préférence /players d'un inscrit prise en compte par son userId", async () => {
    vi.mocked(loadPlaySlotsConfig).mockResolvedValue({ defaults, overrides: new Map([["u1", { minSlots: 3, maxSlots: 3 }]]) });
    expect(await publish()).toEqual({ time: "9H00", capacity: 2 });
  });

  it("maxPlayersPerCourt de la règle respecté", async () => {
    expect(await publish({ maxPlayersPerCourt: 2 })).toEqual({ time: "9H00", capacity: 2 });
  });

  it("préférences illisibles : défauts, l'étape continue", async () => {
    vi.mocked(loadPlaySlotsConfig).mockRejectedValue(new Error("db"));
    expect(await publish()).toEqual({ time: "9H00", capacity: 3 });
  });
});
