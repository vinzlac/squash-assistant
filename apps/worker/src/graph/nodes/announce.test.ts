import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingRule } from "@squash-assistant/db/schema";
import type { GraphDependencies } from "../dependencies.js";
import type { BookingPlanGroup, PipelineStateType } from "../state.js";
import { HOLDER_TOKEN_WARNING_MARK } from "../../planning/slotPlanner.js";

function group(overrides: Partial<BookingPlanGroup> = {}): BookingPlanGroup {
  return {
    startTime: "18H45",
    plan: {
      dryRun: true,
      proposedBookings: [
        {
          sessionId: "s1",
          court: 4,
          userId: "vincent",
          partnerId: "stephane",
          slotTime: "18H45",
          slotEndTime: "19H30",
          startDate: "2026-07-21T18:45:00+02:00",
        },
      ],
      warnings: [],
      meta: {
        courtsNeeded: 1,
        roundsPlanned: 1,
        dryRun: true,
        groupLabel: "squashacademie-mardi",
        recurringWeekday: 2,
        recurringStartTime: "18H45",
        slotsPerPlayer: 1,
        groupMinSlotsPerPlayer: 1,
        groupMaxSlotsPerPlayer: 1,
        pairCount: 1,
      },
    },
    outOfWindowSessionIds: [],
    ...overrides,
  };
}

vi.mock("../../mcp/resaSquash.js", () => ({
  reserveSlot: vi.fn(async () => ({})),
  cancelReservation: vi.fn(async () => {}),
  listGroupMembers: vi.fn(async () => ({ members: [] })),
  listMyFavorites: vi.fn(async () => ({ favorites: [] })),
  listMyGroups: vi.fn(async () => ({ groups: [] })),
  lookupPlayerByPhone: vi.fn(async () => ({ found: false })),
}));

vi.mock("../../mcp/huddleBot.js", () => ({
  sendMessage: vi.fn(async () => ({})),
}));

vi.mock("../../telegram/telegram.js", () => ({
  sendTelegramMessage: vi.fn(async () => {}),
}));

vi.mock("../../bookingRules.js", () => ({
  getBookingRuleById: vi.fn(async () => undefined),
}));

vi.mock("../bookingQr.js", () => ({
  sendQrCodesWithRetry: vi.fn(async () => {}),
}));

vi.mock("../pinning.js", () => ({
  pinBestEffort: vi.fn(async () => {}),
}));

vi.mock("../../jobRuns.js", () => ({
  setJobRunAnnounceInfo: vi.fn(async () => {}),
  // Sans job en base (undefined) : chemin legacy, l'annonce actuelle.
  getJobRunById: vi.fn(async () => undefined),
}));

vi.mock("../../roster/rosterStore.js", () => ({
  listPollVoteEvents: vi.fn(async () => []),
  mergeRosterIdentities: vi.fn(async () => {}),
  saveRosterFinal: vi.fn(async () => {}),
}));

vi.mock("../computeJobPlan.js", () => ({
  computeJobPlan: vi.fn(async () => []),
}));

vi.mock("../../roster/publishRoster.js", () => ({
  publishRoster: vi.fn(async () => "published"),
}));

const {
  createAnnounceNode,
  resolveConfirmationNotifyJid,
  resolveReservationNotifyJid,
  resolveAnnounceNotifyJid,
  buildVoteBookingSynthesis,
  buildBookingConfirmationMessage,
  completeNamesOutsideGroup,
  fetchGroupMemberDirectory,
  reserveAllForReal,
  reserveLines,
  resolveLiveJokerBookerId,
  buildAnnounceTitle,
  buildTotalFailureMessage,
} = await import("./announce.js");
const { countUnbookedConfirmedPlayers } = await import("../unbookedPlayers.js");
const { sendMessage } = await import("../../mcp/huddleBot.js");
const { sendTelegramMessage } = await import("../../telegram/telegram.js");
const { getBookingRuleById } = await import("../../bookingRules.js");
const { listGroupMembers, listMyFavorites, listMyGroups, reserveSlot, cancelReservation } = await import(
  "../../mcp/resaSquash.js"
);
const { McpToolError } = await import("../../mcp/client.js");
const { computeJobPlan } = await import("../computeJobPlan.js");
const { sendQrCodesWithRetry } = await import("../bookingQr.js");
const { pinBestEffort } = await import("../pinning.js");
const { setJobRunAnnounceInfo, getJobRunById } = await import("../../jobRuns.js");
const { saveRosterFinal } = await import("../../roster/rosterStore.js");
const { publishRoster } = await import("../../roster/publishRoster.js");

/** Jour du match des états de test : seul jour où les QR partent. */
const MATCH_DAY = new Date("2026-07-21T08:00:00Z");
afterEach(() => {
  vi.useRealTimers();
});

function rule(overrides: Partial<BookingRule> = {}): BookingRule {
  return {
    id: "squashacademie-mardi",
    name: null,
    enabled: true,
    whatsappGroupJid: "group@test",
    resaSquashGroupId: "group-1",
    targetWeekday: 2,
    pollDaysBefore: 7,
    pollTime: "10:00",
    decisionDaysBefore: 7,
    decisionTime: "21:30",
    confirmationDaysBefore: 7,
    confirmationTime: "22:30",
    candidateStartTimes: ["18H45"],
    maxCourtsPerSlot: 3,
    minPlayersPerCourt: 2,
    maxPlayersPerCourt: 2,
    maxReservationsPerPlayer: 2,
    priorityBookers: [],
    preferMinPlayersPerCourt: false,
    courtPriority: [4, 3, 2, 1],
    availabilityWindowHours: 3,
    description: null,
    substituteBookers: [],
    maxDailyReservationsPerPlayer: 2,
    unexpectedPlayersMargin: 0,
    reservationNotifyWhatsappGroupJid: null,
    confirmationNotifyWhatsappGroupJid: null,
    cronJitterWindowMinutes: 60,
    requireTelegramGoForAutoJobs: true,
    nextDayReminderEnabled: false,
    pinMessagesEnabled: false,
    startReminderEnabled: false,
    startReminderMinutesBefore: 120,
    jokerBookerId: null,
    ...overrides,
  };
}

function deps(insertedEvents: Array<Record<string, unknown>> = []): GraphDependencies {
  return {
    huddleBot: { client: {} as never, close: async () => {} },
    resaSquash: { client: {} as never, close: async () => {} },
    telegram: { botToken: "test-token", chatId: "test-chat" },
    db: {
      insert: () => ({
        values: async (row: Record<string, unknown>) => {
          insertedEvents.push(row);
        },
      }),
    } as never,
  };
}

describe("resolveReservationNotifyJid", () => {
  it("renvoie le groupe du sondage si aucune override", () => {
    expect(resolveReservationNotifyJid(rule())).toBe("group@test");
  });

  it("renvoie le groupe de notification s'il est défini", () => {
    expect(
      resolveReservationNotifyJid(rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" })),
    ).toBe("vincent-all@g.us");
  });
});

describe("resolveConfirmationNotifyJid", () => {
  it("renvoie le groupe du sondage si aucune override", () => {
    expect(resolveConfirmationNotifyJid(rule())).toBe("group@test");
  });

  it("renvoie le groupe de confirmation s'il est défini", () => {
    expect(
      resolveConfirmationNotifyJid(rule({ confirmationNotifyWhatsappGroupJid: "vincent-all@g.us" })),
    ).toBe("vincent-all@g.us");
  });

  it("traite une chaîne d'espaces comme absente", () => {
    expect(resolveConfirmationNotifyJid(rule({ confirmationNotifyWhatsappGroupJid: "   " }))).toBe("group@test");
  });

  it("ignore le groupe de l'annonce (réglages indépendants)", () => {
    expect(
      resolveConfirmationNotifyJid(rule({ reservationNotifyWhatsappGroupJid: "annonce-test@g.us" })),
    ).toBe("group@test");
  });

  it("accepte un snapshot ancien sans le champ", () => {
    expect(resolveConfirmationNotifyJid({ whatsappGroupJid: "group@test" })).toBe("group@test");
  });
});

describe("resolveAnnounceNotifyJid", () => {
  it("préfère le destinataire live de la règle si défini après création du job", async () => {
    vi.mocked(getBookingRuleById).mockResolvedValueOnce(
      rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }),
    );
    await expect(resolveAnnounceNotifyJid(deps(), rule())).resolves.toBe("vincent-all@g.us");
  });

  it("repli sur l'état graphe si la règle live est introuvable", async () => {
    vi.mocked(getBookingRuleById).mockResolvedValueOnce(undefined);
    await expect(
      resolveAnnounceNotifyJid(deps(), rule({ reservationNotifyWhatsappGroupJid: "from-state@g.us" })),
    ).resolves.toBe("from-state@g.us");
  });
});

describe("createAnnounceNode", () => {
  it("annonce les réservations proposées quand 'go' est confirmé", async () => {
    const state: PipelineStateType = {
      bookingRule: rule(),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    const node = createAnnounceNode(deps());
    const result = await node(state);

    expect(result.announceMessage).toContain("Court 4");
    expect(sendMessage).toHaveBeenCalledWith(expect.anything(), "group@test", expect.any(String));
  });

  it("envoie l'annonce vers le groupe de notification s'il est configuré", async () => {
    vi.mocked(sendMessage).mockClear();
    const state: PipelineStateType = {
      bookingRule: rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    expect(sendMessage).toHaveBeenCalledWith(expect.anything(), "vincent-all@g.us", expect.any(String));
  });

  it("n'annonce rien si 'go' n'a pas été confirmé", async () => {
    const state: PipelineStateType = {
      bookingRule: rule(),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: false,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    const node = createAnnounceNode(deps());
    const result = await node(state);

    expect(result.announceMessage).toBeUndefined();
  });

  it("exclut du message les réservations hors fenêtre (outOfWindowSessionIds)", async () => {
    const state: PipelineStateType = {
      bookingRule: rule(),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group({ outOfWindowSessionIds: ["s1"] })],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    const node = createAnnounceNode(deps());
    const result = await node(state);

    expect(result.announceMessage).toBeUndefined();
  });

  it("réservation réelle le jour du match : envoie les QR d’accès dans le groupe, après l’annonce", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: MATCH_DAY });
    vi.mocked(sendQrCodesWithRetry).mockClear();
    vi.mocked(reserveSlot).mockResolvedValue({} as never);
    const state: PipelineStateType = {
      bookingRule: rule(),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: false,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(
      expect.anything(),
      "job-1",
      "group@test",
      [expect.objectContaining({ sessionId: "s1", court: 4 })],
    );
  });

  it.each([
    ["rappel activé vers ce groupe", { startReminderEnabled: true }, true],
    ["rappel désactivé", { startReminderEnabled: false }, false],
    ["rappel envoyé dans un autre groupe", { startReminderEnabled: true, confirmationNotifyWhatsappGroupJid: "autre@g.us" }, false],
  ])("réservation réelle avant le jour du match, %s : aucun QR, mention adaptée", async (_label, overrides, hinted) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-14T20:00:00Z") });
    vi.mocked(sendQrCodesWithRetry).mockClear();
    vi.mocked(sendMessage).mockClear();
    vi.mocked(reserveSlot).mockResolvedValue({} as never);
    const state: PipelineStateType = {
      bookingRule: rule(overrides),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: false,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
    const text = String(vi.mocked(sendMessage).mock.calls[0]![2]);
    expect(text.includes("QR d'accès envoyés ici le jour du match")).toBe(hinted);
  });

  it("jour du match avec rappel vers ce groupe : le rappel enverra les QR, pas l'annonce (pas de doublon)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: MATCH_DAY });
    vi.mocked(sendQrCodesWithRetry).mockClear();
    vi.mocked(sendMessage).mockClear();
    vi.mocked(reserveSlot).mockResolvedValue({} as never);
    const state: PipelineStateType = {
      bookingRule: rule({ startReminderEnabled: true }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: false,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
  });

  it("dry-run : aucun QR envoyé (rien n’est réservé, donc rien à ouvrir)", async () => {
    vi.mocked(sendQrCodesWithRetry).mockClear();
    const state: PipelineStateType = {
      bookingRule: rule(),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
  });

  it("bugfix 2026-08-26 : réservation réelle en échec (ex. reserve_slot rejeté par TeamR, noCredits) — prévient le groupe WhatsApp au lieu du silence total, et propage l'erreur", async () => {
    vi.mocked(sendMessage).mockClear();
    vi.mocked(reserveSlot).mockRejectedValueOnce(
      new Error(
        'MCP tool "reserve_slot" a échoué : [{"type":"text","text":"Vincent LACOSTE a utilisé tous ses crédits. Vous avez le droit à deux réservations de 1 à 7 jours à l\'avance. (noCredits)"}]',
      ),
    );
    const insertedEvents: Array<Record<string, unknown>> = [];
    const state: PipelineStateType = {
      bookingRule: rule(),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: false, // dryRun === false → réservation réelle (reserveAllForReal).
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    const node = createAnnounceNode(deps(insertedEvents));
    await expect(node(state)).rejects.toThrow("noCredits");

    // Message WhatsApp générique envoyé au groupe — pas le texte brut de l'erreur (réservé à
    // Telegram/DB), mais un signal clair qu'aucun court n'a été réservé.
    expect(sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      "group@test",
      "⚠️ Échec de la réservation du 2026-07-21 : aucun court n'a été réservé. Contactez l'organisateur.",
    );
    // L'annonce normale (avec les créneaux) n'a jamais été envoyée.
    expect(sendMessage).not.toHaveBeenCalledWith(expect.anything(), "group@test", expect.stringContaining("Court 4"));
    // L'événement d'erreur logué en DB garde le texte brut (pour l'UI/Telegram, cf. Pipeline.tsx).
    expect(insertedEvents.some((e) => e.status === "error" && String((e.detail as { error?: string }).error).includes("noCredits"))).toBe(
      true,
    );
  });
});

describe("buildVoteBookingSynthesis", () => {
  it("liste les volontaires non identifiés par leur nom WhatsApp avec « ⚠️ non identifié » (spec 2026-10-09 §3.4)", () => {
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45"] }),
      "2026-07-21",
      { "18H45": ["vincent", "stephane"] },
      [group()],
      { julie: "Julie Durand" },
      ["julie"],
      [],
      [
        { name: "Thomas LECCIA", phone: "+33686870364", option: "Non, mais je peux prêter mon nom" },
        { name: "Henry", phone: null, option: "18H45" },
      ],
    );
    expect(text).toContain("Prête-noms volontaires :\nJulie Durand, Thomas LECCIA ⚠️ non identifié");
    expect(text).not.toContain("Henry ⚠️");
  });

  it("noms WhatsApp des volontaires non identifiés nettoyés comme dans le récap (numéro, invisibles) — jamais de téléphone", () => {
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45"] }),
      "2026-07-21",
      { "18H45": ["vincent"] },
      [group()],
      {},
      [],
      [],
      [
        { name: "Vince +33 6 63 89 21 86", phone: "+33663892186", option: "Non, mais je peux prêter mon nom" },
        { name: "\u202A+33 6 12 34 56 78\u202C", phone: "+33612345678", option: "Non, mais je peux prêter mon nom" },
      ],
    );
    expect(text).toContain("Prête-noms volontaires :\nVince ⚠️ non identifié, un joueur ⚠️ non identifié");
    expect(text).not.toContain("+33");
  });

  it("liste les votes et les réservations effectuées", () => {
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45"] }),
      "2026-07-21",
      { "18H45": ["vincent", "stephane"] },
      [group()],
    );
    expect(text).toContain("vincent, stephane");
    expect(text).toContain("18H45");
    expect(text).toContain("court 4");
  });

  it("synthèse après réservation : pas d'avertissement D4 périmé", () => {
    const d4 = `${HOLDER_TOKEN_WARNING_MARK}vincent n'a pas de token TeamR (lignes de 18H45) : il doit se connecter une fois sur resa-squash avant la réservation.`;
    const base = group();
    const withLines = group({ plan: { ...base.plan, warnings: [d4, "Note ordinaire du plan."] } });
    const withoutLines = group({
      startTime: "19H30",
      plan: { ...base.plan, proposedBookings: [], warnings: [d4, "Aucun court disponible."] },
    });

    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45", "19H30"] }),
      "2026-07-21",
      { "18H45": ["vincent", "stephane"] },
      [withLines, withoutLines],
    );

    expect(text).not.toContain("Token TeamR");
    expect(text).toContain("Note ordinaire du plan.");
    expect(text).toContain("Aucun court disponible.");
  });

  it("explique pourquoi une heure n'a rien réservé, via plan.warnings", () => {
    const emptyGroup = group({
      startTime: "19H30",
      plan: {
        dryRun: true,
        proposedBookings: [],
        warnings: ["Pas assez de joueurs confirmés à 19H30 (1/2 requis) pour proposer un créneau."],
        meta: {
          courtsNeeded: 0,
          roundsPlanned: 0,
          dryRun: true,
          groupLabel: "squashacademie-mardi",
          recurringWeekday: 2,
          recurringStartTime: "19H30",
          slotsPerPlayer: 0,
          groupMinSlotsPerPlayer: 0,
          groupMaxSlotsPerPlayer: 0,
          pairCount: 0,
        },
      },
    });
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["19H30"] }),
      "2026-07-21",
      { "19H30": ["julie"] },
      [emptyGroup],
    );
    expect(text).toContain("Pas assez de joueurs confirmés");
  });

  it("affiche les noms des joueurs quand un mapping memberNames est fourni", () => {
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45"] }),
      "2026-07-21",
      { "18H45": ["vincent", "stephane"] },
      [group()],
      { vincent: "Vincent Lacoste", stephane: "Stéphane Martin" },
    );
    expect(text).toContain("Vincent Lacoste, Stéphane Martin");
    expect(text).toContain("Vincent Lacoste et Stéphane Martin");
    expect(text).not.toContain("vincent, stephane");
  });

  it("affiche l'userId brut quand il est absent du mapping memberNames", () => {
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45"] }),
      "2026-07-21",
      { "18H45": ["vincent", "stephane"] },
      [group()],
      { vincent: "Vincent Lacoste" },
    );
    expect(text).toContain("Vincent Lacoste et stephane");
  });

  it("liste les prête-noms volontaires (ADR-017), résolus en noms si possible", () => {
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45"] }),
      "2026-07-21",
      { "18H45": ["vincent", "stephane"] },
      [group()],
      { vincent: "Vincent Lacoste", stephane: "Stéphane Martin", julie: "Julie Durand" },
      ["julie"],
    );
    expect(text).toContain("Prête-noms volontaires :\nJulie Durand");
  });

  it("affiche '(aucun)' pour les prête-noms volontaires quand la liste est vide", () => {
    const text = buildVoteBookingSynthesis(
      rule({ candidateStartTimes: ["18H45"] }),
      "2026-07-21",
      { "18H45": ["vincent", "stephane"] },
      [group()],
    );
    expect(text).toContain("Prête-noms volontaires :\n(aucun)");
  });
});

describe("createAnnounceNode — synthèse groupe de test", () => {
  it("envoie un 2e message de synthèse quand reservationNotifyWhatsappGroupJid est configuré", async () => {
    vi.mocked(sendMessage).mockClear();
    const state: PipelineStateType = {
      bookingRule: rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: ["julie"],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    vi.mocked(listGroupMembers).mockResolvedValueOnce({
      members: [
        {
          group_id: "group-1",
          user_id: "vincent",
          licensee_id: "l1",
          added_at: "2026-01-01",
          role: "member",
          first_name: "Vincent",
          last_name: "Lacoste",
          nickname: "Vince",
        },
        {
          group_id: "group-1",
          user_id: "stephane",
          licensee_id: "l2",
          added_at: "2026-01-01",
          role: "member",
          first_name: "Stéphane",
          last_name: "Martin",
        },
        {
          group_id: "group-1",
          user_id: "julie",
          licensee_id: "l3",
          added_at: "2026-01-01",
          role: "member",
          first_name: "Julie",
          last_name: "Durand",
          nickname: "Juju",
        },
      ],
    });

    const insertedEvents: Array<Record<string, unknown>> = [];
    await createAnnounceNode(deps(insertedEvents))(state);

    expect(sendMessage).toHaveBeenCalledTimes(2);
    const secondCallArgs = vi.mocked(sendMessage).mock.calls[1]!;
    expect(secondCallArgs[1]).toBe("vincent-all@g.us");
    // Pseudo, sinon prénom seul (Stéphane : MCP sans pseudo) — jamais de nom de famille.
    expect(secondCallArgs[2]).toContain("Vince, Stéphane");
    expect(secondCallArgs[2]).toContain("Prête-noms volontaires :\nJuju");
    expect(secondCallArgs[2]).not.toMatch(/Lacoste|Martin|Durand/);
    expect(insertedEvents).toContainEqual(
      expect.objectContaining({ detail: { step: "synthesis-sent", notifyJid: "vincent-all@g.us" } }),
    );
  });

  it("n'envoie pas de 2e message si reservationNotifyWhatsappGroupJid n'est pas configuré", async () => {
    vi.mocked(sendMessage).mockClear();
    const state: PipelineStateType = {
      bookingRule: rule(),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("n'envoie pas de 2e message si l'override a été retiré côté règle live (pas de fuite vers le groupe de prod)", async () => {
    vi.mocked(sendMessage).mockClear();
    vi.mocked(getBookingRuleById).mockResolvedValueOnce(rule({ reservationNotifyWhatsappGroupJid: null }));
    const state: PipelineStateType = {
      bookingRule: rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(expect.anything(), "group@test", expect.any(String));
  });

  it("ne fait pas échouer le nœud si l'envoi de la synthèse (2e message) rejette", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(sendMessage).mockClear();
    vi.mocked(sendMessage)
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("synthèse KO"));
    const state: PipelineStateType = {
      bookingRule: rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: true,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    const insertedEvents: Array<Record<string, unknown>> = [];
    const result = await createAnnounceNode(deps(insertedEvents))(state);

    expect(result.announceMessage).toContain("Court 4");
    expect(sendMessage).toHaveBeenCalledTimes(2);
    const firstCallArgs = vi.mocked(sendMessage).mock.calls[0]!;
    expect(firstCallArgs[1]).toBe("vincent-all@g.us");
    expect(consoleErrorSpy).toHaveBeenCalled();
    expect(insertedEvents).toContainEqual(
      expect.objectContaining({
        detail: expect.objectContaining({ step: "synthesis-failed", notifyJid: "vincent-all@g.us" }),
      }),
    );

    consoleErrorSpy.mockRestore();
  });
});

describe("fetchGroupMemberDirectory — noms pour les messages", () => {
  it("pseudo, sinon prénom seul ; ni l'un ni l'autre → absent de l'annuaire (le message retombe sur son repli)", async () => {
    const member = { group_id: "g", licensee_id: "l", added_at: "2026-01-01", role: "member" };
    vi.mocked(listGroupMembers).mockResolvedValueOnce({
      members: [
        { ...member, user_id: "vincent", first_name: "Vincent", last_name: "Lacoste", nickname: "Vince" },
        { ...member, user_id: "stephane", first_name: "Stéphane", last_name: "Martin" },
        // resa-squash : pseudo, sinon prénom, sinon NOM — ce dernier repli est ignoré.
        { ...member, user_id: "anonyme", first_name: "", last_name: "LACOSTE", nickname: "LACOSTE" },
      ],
    });

    const { names } = await fetchGroupMemberDirectory({ client: {} } as never, "g");

    expect(names).toEqual({ vincent: "Vince", stephane: "Stéphane" });
  });
});

describe("completeNamesOutsideGroup", () => {
  it("complète le nom d'un joueur hors groupe (joker) via les favoris", async () => {
    vi.mocked(listMyFavorites).mockResolvedValueOnce({
      favorites: [
        { userId: "joshua", firstName: "Joshua", lastName: "Kupfer", nickname: "Josh" },
        { userId: "paul", firstName: "Paul", lastName: "Durand" },
      ],
    } as never);

    const names = await completeNamesOutsideGroup({ client: {} } as never, { martin: "Martin" }, [
      "martin",
      "joshua",
      "paul",
    ]);

    // Pseudo, sinon prénom seul (MCP sans pseudo) — jamais de nom de famille.
    expect(names).toEqual({ martin: "Martin", joshua: "Josh", paul: "Paul" });
  });

  it("n'appelle pas list_my_favorites quand tous les joueurs cités sont déjà connus", async () => {
    vi.mocked(listMyFavorites).mockClear();

    const names = await completeNamesOutsideGroup({ client: {} } as never, { martin: "Martin Merlot" }, [
      "martin",
      null,
    ]);

    expect(listMyFavorites).not.toHaveBeenCalled();
    expect(names).toEqual({ martin: "Martin Merlot" });
  });

  it("laisse l'annuaire inchangé si les favoris sont indisponibles (best-effort)", async () => {
    vi.mocked(listMyFavorites).mockRejectedValueOnce(new Error("resa-squash KO"));

    const names = await completeNamesOutsideGroup({ client: {} } as never, { martin: "Martin Merlot" }, ["joshua"]);

    expect(names).toEqual({ martin: "Martin Merlot" });
  });

  it("ne lit pas les autres groupes quand les favoris suffisent", async () => {
    vi.mocked(listMyGroups).mockClear();
    vi.mocked(listMyFavorites).mockResolvedValueOnce({
      favorites: [{ userId: "joshua", firstName: "Joshua", lastName: "Kupfer" }],
    } as never);

    await completeNamesOutsideGroup({ client: {} } as never, {}, ["joshua"]);

    expect(listMyGroups).not.toHaveBeenCalled();
  });

  it("complète un prête-nom venu d'un autre groupe du compte, absent des favoris", async () => {
    vi.mocked(listMyFavorites).mockResolvedValueOnce({ favorites: [] } as never);
    vi.mocked(listMyGroups).mockResolvedValueOnce({ groups: [{ groupId: "samedi" }] } as never);
    vi.mocked(listGroupMembers).mockResolvedValueOnce({
      members: [{ user_id: "hugo", first_name: "Hugo", last_name: "Mercier" }],
    } as never);

    const names = await completeNamesOutsideGroup({ client: {} } as never, { martin: "Martin" }, ["martin", "hugo"]);

    expect(names).toEqual({ martin: "Martin", hugo: "Hugo" });
  });
});

describe("buildBookingConfirmationMessage", () => {
  const memberNames = {
    martin: "Martin Merlot",
    gaetan: "Gaëtan Coatanroch",
    henry: "Henry Cremniter",
    hugo: "Hugo Mercier",
    julie: "Julie Durand",
  };

  it("annonce minimale : jour, courts fusionnés et votes par heure (sans nom de règle ni prête-noms)", () => {
    const bookingRule = rule({
      id: "squash-samedi-matin",
      candidateStartTimes: ["10H30"],
      substituteBookers: [],
    });
    const bookingPlanGroups: BookingPlanGroup[] = [
      group({
        startTime: "10H30",
        plan: {
          dryRun: false,
          warnings: [],
          meta: group().plan.meta,
          proposedBookings: [
            {
              sessionId: "s1",
              court: 1,
              userId: "martin",
              partnerId: "gaetan",
              slotTime: "10H30",
              slotEndTime: "11H15",
              startDate: "2026-08-22T10:30:00+02:00",
            },
            {
              sessionId: "s2",
              court: 1,
              userId: "martin",
              partnerId: "gaetan",
              slotTime: "11H15",
              slotEndTime: "12H00",
              startDate: "2026-08-22T11:15:00+02:00",
            },
            {
              sessionId: "s3",
              court: 2,
              userId: "henry",
              partnerId: "hugo",
              slotTime: "10H30",
              slotEndTime: "11H15",
              startDate: "2026-08-22T10:30:00+02:00",
            },
            {
              sessionId: "s4",
              court: 2,
              userId: "henry",
              partnerId: "hugo",
              slotTime: "11H15",
              slotEndTime: "12H00",
              startDate: "2026-08-22T11:15:00+02:00",
            },
          ],
        },
      }),
    ];

    const message = buildBookingConfirmationMessage(
      bookingRule,
      "2026-08-22",
      bookingPlanGroups,
      { "10H30": ["martin", "gaetan", "henry", "hugo"] },
      memberNames,
      true,
    );

    expect(message).toBe(
      "✅ Confirmation — Réservation pour samedi\n\n" +
        "📅 2026-08-22\n\n" +
        "Court 1 : 10H30-12H00\n" +
        "Court 2 : 10H30-12H00\n\n" +
        "Oui au sondage :\n" +
        "• 10H30 : Martin Merlot, Gaëtan Coatanroch, Henry Cremniter, Hugo Mercier",
    );
  });

  it("n'affiche ni les prête-noms mobilisés ni la mention d'origine automatique", () => {
    const bookingRule = rule({
      id: "squash-mardi-soir",
      candidateStartTimes: ["18H45"],
      substituteBookers: [],
    });
    const bookingPlanGroups: BookingPlanGroup[] = [
      group({
        startTime: "18H45",
        plan: {
          dryRun: false,
          warnings: [],
          meta: group().plan.meta,
          proposedBookings: [
            {
              sessionId: "s1",
              court: 4,
              userId: "henry",
              partnerId: "julie",
              slotTime: "18H45",
              slotEndTime: "19H30",
              startDate: "2026-08-18T18:45:00+02:00",
            },
          ],
        },
      }),
    ];

    const message = buildBookingConfirmationMessage(
      bookingRule,
      "2026-08-18",
      bookingPlanGroups,
      { "18H45": ["martin", "gaetan", "henry"] },
      memberNames,
      true,
    );

    expect(message).toBe(
      "✅ Confirmation — Réservation pour mardi\n\n" +
        "📅 2026-08-18\n\n" +
        "Court 4 : 18H45-19H30\n\n" +
        "Oui au sondage :\n" +
        "• 18H45 : Martin Merlot, Gaëtan Coatanroch, Henry Cremniter",
    );
  });
});


describe("reserveAllForReal — joker (ADR-024)", () => {
  const JOKER = "joshua";
  const booking = (overrides: Record<string, unknown> = {}) => ({
    sessionId: "s1",
    court: 1,
    userId: "player-a",
    partnerId: "player-b",
    slotTime: "18H45",
    slotEndTime: "19H30",
    startDate: "2026-09-12T18:45:00+02:00",
    groupId: "group-1",
    ...overrides,
  });

  function refusal(reason: string, details: Record<string, unknown> = {}) {
    return new McpToolError("reserve_slot", reason, details, `refus ${reason}`);
  }

  beforeEach(() => {
    vi.mocked(reserveSlot).mockReset();
    vi.mocked(cancelReservation).mockReset();
    vi.mocked(reserveSlot).mockResolvedValue({} as never);
    vi.mocked(cancelReservation).mockResolvedValue(undefined as never);
  });

  it("réserve sans substitution quand tout passe", async () => {
    const { substitutions } = await reserveAllForReal(deps(), [booking()], JOKER);
    expect(substitutions).toEqual([]);
    expect(reserveSlot).toHaveBeenCalledTimes(1);
  });

  it("remplace le joueur désigné non réinscrit par le joker et poursuit", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-b" }] }))
      .mockResolvedValueOnce({} as never);

    const { substitutions } = await reserveAllForReal(deps(), [booking()], JOKER);

    expect(substitutions).toEqual([
      {
        sessionId: "s1",
        slotTime: "18H45",
        replacedUserId: "player-b",
        jokerBookerId: JOKER,
        kind: "joker",
        reason: "PLAYER_NOT_REGISTERED",
      },
    ]);
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({
      userId: "player-a",
      partnerId: JOKER,
    });
    expect(cancelReservation).not.toHaveBeenCalled();
  });

  it("titulaire refusé : promeut le partenaire titulaire et met le joker en partenaire", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-a" }] }))
      .mockResolvedValueOnce({} as never);

    const { substitutions } = await reserveAllForReal(deps(), [booking()], JOKER);

    expect(substitutions[0]).toMatchObject({ replacedUserId: "player-a" });
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({
      userId: "player-b",
      partnerId: JOKER,
    });
  });

  it("quota TeamR sans joueur désigné : tente le partenaire puis la promotion", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED"))
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED"))
      .mockResolvedValueOnce({} as never);

    const { substitutions } = await reserveAllForReal(deps(), [booking()], JOKER);

    expect(substitutions[0]).toMatchObject({ replacedUserId: "player-a" });
    expect(vi.mocked(reserveSlot).mock.calls[2]![1]).toMatchObject({
      userId: "player-b",
      partnerId: JOKER,
    });
  });

  const callPairs = () => vi.mocked(reserveSlot).mock.calls.map(([, p]) => `${p.userId}+${p.partnerId}`);

  it("pas de token pour le joueur principal : rôles inversés, sans le mettre à sec", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("NO_TEAMR_TOKEN_FOR_USER"))
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({} as never);

    const { substitutions } = await reserveAllForReal(
      deps(),
      [booking(), booking({ sessionId: "s2", court: 3, partnerId: "player-c" })],
      JOKER,
    );

    expect(substitutions).toEqual([
      {
        sessionId: "s1",
        slotTime: "18H45",
        replacedUserId: "player-a",
        jokerBookerId: "player-b",
        kind: "swap",
        reason: "NO_TEAMR_TOKEN_FOR_USER",
      },
    ]);
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({ userId: "player-b", partnerId: "player-a" });
    // Le joueur sans token n'est pas écarté : il est retenté sur la ligne suivante.
    expect(vi.mocked(reserveSlot).mock.calls[2]![1]).toMatchObject({ userId: "player-a", partnerId: "player-c" });
  });

  it("PLAYER_NOT_REGISTERED du joueur principal : pas d'inversion", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-a" }] }))
      .mockResolvedValueOnce({} as never);

    const { substitutions } = await reserveAllForReal(deps(), [booking()], JOKER);

    expect(callPairs()).not.toContain("player-b+player-a");
    expect(substitutions[0]).toMatchObject({ kind: "joker" });
  });

  it("swap refusé pour quota : la cascade continue, refus d'origine gardé", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("NO_TEAMR_TOKEN_FOR_USER"))
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED"))
      .mockRejectedValue(refusal("PLAYER_BOOKING_LIMIT_REACHED"));

    const outcome = await reserveLines(deps(), [booking()], JOKER, { substituteIds: ["seb"] });

    expect(callPairs()).toEqual(["player-a+player-b", "player-b+player-a", "seb+player-b", "player-b+joshua"]);
    expect(outcome.failures).toHaveLength(1);
    expect(outcome.failures[0]).toMatchObject({ reason: "NO_TEAMR_TOKEN_FOR_USER" });
    expect(outcome.exhaustedIds).toEqual([]);
  });

  it("ligne solo sans token : inversion permise, jamais le joker", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("NO_TEAMR_TOKEN_FOR_USER"))
      .mockRejectedValue(refusal("NO_TEAMR_TOKEN_FOR_USER"));

    await reserveLines(deps(), [booking({ solo: true, partnerId: "seb" })], JOKER, { substituteIds: [JOKER] });

    const calls = vi.mocked(reserveSlot).mock.calls.map(([, p]) => p);
    expect(calls.some((p) => p.userId === JOKER || p.partnerId === JOKER)).toBe(false);
    expect(calls[1]).toMatchObject({ userId: "seb", partnerId: "player-a" });
  });

  it("réutilise le joker plusieurs fois au même horaire (sans limite en partenaire)", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-b" }] }))
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-d" }] }))
      .mockResolvedValueOnce({} as never);

    const { substitutions } = await reserveAllForReal(
      deps(),
      [booking(), booking({ sessionId: "s2", court: 2, userId: "player-c", partnerId: "player-d" })],
      JOKER,
    );

    expect(substitutions.map((sub) => sub.replacedUserId)).toEqual(["player-b", "player-d"]);
    // Deux réservations au même horaire portent le joker en partenaire : aucun rollback.
    expect(cancelReservation).not.toHaveBeenCalled();
  });

  it("les deux joueurs refusés : aucun titulaire valide, échec du lot", async () => {
    vi.mocked(reserveSlot).mockRejectedValueOnce(
      refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-a" }, { userId: "player-b" }] }),
    );

    await expect(reserveAllForReal(deps(), [booking()], JOKER)).rejects.toThrow(/PLAYER_NOT_REGISTERED/);
    expect(reserveSlot).toHaveBeenCalledTimes(1);
  });

  it("ne substitue pas sur un refus d'une autre nature", async () => {
    vi.mocked(reserveSlot).mockRejectedValueOnce(refusal("SLOT_ALREADY_BOOKED"));

    await expect(reserveAllForReal(deps(), [booking()], JOKER)).rejects.toThrow(/SLOT_ALREADY_BOOKED/);
    expect(reserveSlot).toHaveBeenCalledTimes(1);
  });

  it("sans joker configuré : comportement historique, l'échec reste un échec", async () => {
    vi.mocked(reserveSlot).mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-b" }] }));

    await expect(reserveAllForReal(deps(), [booking()], null)).rejects.toThrow(/PLAYER_NOT_REGISTERED/);
    expect(reserveSlot).toHaveBeenCalledTimes(1);
  });

  describe("libellés des nouveaux refus", () => {
    const lines = () => [
      booking({ sessionId: "s1", slotTime: "18H45" }),
      booking({ sessionId: "s2", slotTime: "19H30" }),
      booking({ sessionId: "s3", slotTime: "20H15" }),
    ];

    it("sans token, TeamR indisponible, rôle manquant : un libellé clair chacun", async () => {
      // Seul NO_TEAMR_TOKEN_FOR_USER déclenche un essai de swap : 4 rejets exactement.
      vi.mocked(reserveSlot)
        .mockRejectedValueOnce(refusal("NO_TEAMR_TOKEN_FOR_USER")) // s1
        .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED")) // swap de s1
        .mockRejectedValueOnce(refusal("TEAMR_UNAVAILABLE")) // s2
        .mockRejectedValueOnce(refusal("PLAYERS_NOT_ALLOWED")); // s3

      const outcome = await reserveLines(deps(), lines(), null);

      expect(outcome.failures.map((f) => f.message)).toEqual([
        "player-a doit se connecter une fois sur resa-squash",
        "TeamR indisponible au moment de la réservation",
        "réservation refusée : la clé API de squash-assistant n'a pas le rôle POWER_USER/ADMIN sur resa-squash",
      ]);
    });

    it("le message TeamR reste prioritaire sur le libellé sans token", async () => {
      vi.mocked(reserveSlot)
        .mockRejectedValueOnce(refusal("NO_TEAMR_TOKEN_FOR_USER", { teamr: { message: "Utilisateur X non autorisé." } }))
        .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED"));

      const outcome = await reserveLines(deps(), [booking()], null);

      expect(outcome.failures.map((f) => f.message)).toEqual(["Utilisateur X non autorisé."]);
    });
  });
});

describe("resolveLiveJokerBookerId — joker relu sur la règle live (ADR-024)", () => {
  beforeEach(() => {
    vi.mocked(getBookingRuleById).mockReset();
  });

  it("prend le joker de la règle live, pas celui figé au lancement du sondage", async () => {
    // Cas réel du 2026-09-01 : sondage envoyé avant que le joker soit configuré → l'état du
    // graphe portait jokerBookerId=null et la substitution était ignorée toute la semaine.
    vi.mocked(getBookingRuleById).mockResolvedValueOnce(rule({ jokerBookerId: "joshua" }));

    expect(await resolveLiveJokerBookerId(deps(), rule({ jokerBookerId: null }))).toBe("joshua");
  });

  it("un joker retiré depuis la création du job est bien retiré (null live fait foi)", async () => {
    vi.mocked(getBookingRuleById).mockResolvedValueOnce(rule({ jokerBookerId: null }));

    expect(await resolveLiveJokerBookerId(deps(), rule({ jokerBookerId: "joshua" }))).toBeNull();
  });

  it("règle live introuvable : repli sur la valeur figée dans l'état", async () => {
    vi.mocked(getBookingRuleById).mockResolvedValueOnce(undefined);

    expect(await resolveLiveJokerBookerId(deps(), rule({ jokerBookerId: "joshua" }))).toBe("joshua");
  });

  it("erreur de lecture DB : repli sur la valeur figée, jamais d'échec du nœud", async () => {
    vi.mocked(getBookingRuleById).mockRejectedValueOnce(new Error("db down"));

    expect(await resolveLiveJokerBookerId(deps(), rule({ jokerBookerId: "joshua" }))).toBe("joshua");
  });
});

describe("reserveAllForReal — lot partiel, fin du tout-ou-rien (2026-09-09)", () => {
  const JOKER = "joshua";
  const booking = (overrides: Record<string, unknown> = {}) => ({
    sessionId: "s1",
    court: 4,
    userId: "player-a",
    partnerId: "player-b",
    slotTime: "18H45",
    slotEndTime: "19H30",
    startDate: "2026-09-15T18:45:00+02:00",
    groupId: "group-1",
    ...overrides,
  });
  const refusal = (reason: string, details: Record<string, unknown> = {}) =>
    new McpToolError("reserve_slot", reason, details, `MCP tool "reserve_slot" a échoué : refus ${reason}`);

  beforeEach(() => {
    vi.mocked(reserveSlot).mockReset().mockResolvedValue({} as never);
    vi.mocked(cancelReservation).mockReset().mockResolvedValue(undefined as never);
  });

  it("un refus non rattrapable ne roule rien en arrière et laisse tenter les lignes suivantes", async () => {
    vi.mocked(reserveSlot)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(refusal("SLOT_ALREADY_BOOKED"))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(
      deps(),
      [booking(), booking({ sessionId: "s2", court: 3 }), booking({ sessionId: "s3", court: 2 })],
      null,
    );

    expect(cancelReservation).not.toHaveBeenCalled();
    expect(reserveSlot).toHaveBeenCalledTimes(3);
    expect(outcome.substitutions).toEqual([]);
    expect(outcome.failures).toEqual([
      {
        sessionId: "s2",
        court: 3,
        slotTime: "18H45",
        slotEndTime: "19H30",
        userId: "player-a",
        partnerId: "player-b",
        reason: "SLOT_ALREADY_BOOKED",
        message: expect.any(String),
        rawError: expect.stringContaining("SLOT_ALREADY_BOOKED"),
      },
    ]);
  });

  it("motif lisible : reprend le message TeamR quand resa-squash le fournit (cas réel joker noCredits, job fcd8c206)", async () => {
    vi.mocked(reserveSlot)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(
        refusal("PLAYER_BOOKING_LIMIT_REACHED", {
          teamr: { status: "noCredits", name: "Joshua J", message: "Joshua J a utilisé tous ses crédits." },
        }),
      );

    // La 2e ligne porte déjà le joker en partenaire : aucune substitution possible.
    const outcome = await reserveAllForReal(
      deps(),
      [booking(), booking({ sessionId: "s2", court: 2, userId: "player-c", partnerId: JOKER })],
      JOKER,
    );

    expect(outcome.failures).toHaveLength(1);
    expect(outcome.failures[0]).toMatchObject({
      sessionId: "s2",
      reason: "PLAYER_BOOKING_LIMIT_REACHED",
      message: "Joshua J a utilisé tous ses crédits.",
    });
    expect(cancelReservation).not.toHaveBeenCalled();
  });

  it("motif lisible : une erreur technique (non MCP) ou sans message TeamR ne fuite jamais le texte brut aux joueurs", async () => {
    vi.mocked(reserveSlot)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(new Error("ECONNRESET socket hang up at TCPConnectWrap"))
      .mockRejectedValueOnce(refusal("SLOT_ALREADY_BOOKED"));

    const outcome = await reserveAllForReal(
      deps(),
      [booking(), booking({ sessionId: "s2", court: 3 }), booking({ sessionId: "s3", court: 2 })],
      null,
    );

    expect(outcome.failures.map((f) => f.message)).toEqual([
      "erreur technique, contactez l'organisateur",
      "créneau déjà pris",
    ]);
    expect(outcome.failures[0]!.rawError).toContain("ECONNRESET");
    expect(outcome.failures[0]!.message).not.toContain("ECONNRESET");
  });

  it("aucune ligne réservée : l'échec reste un échec, sans annulation à faire", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("SLOT_ALREADY_BOOKED"))
      .mockRejectedValueOnce(refusal("SLOT_ALREADY_BOOKED"));

    await expect(
      reserveAllForReal(deps(), [booking(), booking({ sessionId: "s2", court: 3 })], null),
    ).rejects.toThrow(/SLOT_ALREADY_BOOKED/);
    expect(reserveSlot).toHaveBeenCalledTimes(2);
    expect(cancelReservation).not.toHaveBeenCalled();
  });
});

describe("createAnnounceNode — réservation partielle (2026-09-09)", () => {
  const twoCourts = (): BookingPlanGroup =>
    group({
      plan: {
        ...group().plan,
        proposedBookings: [
          { ...group().plan.proposedBookings[0]! },
          { ...group().plan.proposedBookings[0]!, sessionId: "s2", court: 3, userId: "mustapha", partnerId: "stephane2" },
        ],
      },
    });
  const partialState = (): PipelineStateType => ({
    bookingRule: rule(),
    jobRunId: "job-1",
    targetDate: "2026-07-21",
    pollRequestId: "poll-1",
    clubClosed: false,
    confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane", "mustapha", "stephane2"] },
    volunteerSubstituteIds: [],
    unresolvedVoters: [], voterNames: {},
    bookingPlanGroups: [twoCourts()],
    goConfirmed: true,
    dryRun: false,
    announceMessage: undefined,
      reservationFailures: undefined,
  });

  beforeEach(() => {
    vi.mocked(sendMessage).mockClear();
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(sendQrCodesWithRetry).mockClear();
    vi.mocked(cancelReservation).mockReset().mockResolvedValue(undefined as never);
    vi.mocked(reserveSlot)
      .mockReset()
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(
        new McpToolError(
          "reserve_slot",
          "PLAYER_BOOKING_LIMIT_REACHED",
          { teamr: { status: "noCredits", message: "Joshua J a utilisé tous ses crédits." } },
          'MCP tool "reserve_slot" a échoué : PLAYER_BOOKING_LIMIT_REACHED (noCredits)',
        ),
      );
  });

  it("garde les résas prises et annonce sur WhatsApp les courts pris + les non réservés avec le motif", async () => {
    const result = await createAnnounceNode(deps())(partialState());

    expect(cancelReservation).not.toHaveBeenCalled();
    const announce = vi.mocked(sendMessage).mock.calls.find((c) => String(c[2]).startsWith("🏸 Réservation confirmée"));
    expect(announce).toBeDefined();
    const text = String(announce![2]);
    expect(text).toContain("Court 4 : 18H45-19H30");
    expect(text).not.toContain("Court 3 : 18H45-19H30");
    // Groupe des joueurs : ni détail par créneau ni motif TeamR, seulement la raison du manque (2026-10-30).
    expect(text).not.toContain("Non réservé");
    expect(text).not.toContain("court 3");
    expect(text).not.toContain("crédits");
    expect(text).toContain("par manque de joueurs");
    expect(text).toContain("il aurait fallu 1 prête-nom de plus pour réserver 1 créneau de plus");
    expect(text).not.toContain("Échec de la réservation");
    expect(result.announceMessage).toBe(text);
    expect(result.reservationFailures).toEqual([expect.objectContaining({ sessionId: "s2", court: 3 })]);
  });

  it("annonce redirigée vers un autre groupe (test) : garde le détail « Non réservé » avec le motif", async () => {
    await createAnnounceNode(deps())({
      ...partialState(),
      bookingRule: rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }),
    });

    const announce = vi.mocked(sendMessage).mock.calls.find(
      (c) => c[1] === "vincent-all@g.us" && String(c[2]).startsWith("🏸 Réservation confirmée"),
    );
    const text = String(announce![2]);
    expect(text).toContain("Non réservé");
    expect(text).toContain("18H45-19H30 (court 3)");
    expect(text).toContain("Joshua J a utilisé tous ses crédits.");
  });

  it("groupe de test configuré : reçoit le détail « Non réservé » en plus de l'annonce aux joueurs", async () => {
    await createAnnounceNode({ ...deps(), testGroupJid: "vincent-all@g.us" })(partialState());

    const detail = vi.mocked(sendMessage).mock.calls.find((c) => c[1] === "vincent-all@g.us");
    expect(detail).toBeDefined();
    expect(String(detail![2])).toContain("Non réservé");
    expect(String(detail![2])).toContain("18H45-19H30 (court 3)");
    expect(String(detail![2])).toContain("Joshua J a utilisé tous ses crédits.");
    const toPlayers = vi.mocked(sendMessage).mock.calls.find((c) => c[1] === "group@test" && String(c[2]).startsWith("🏸"));
    expect(String(toPlayers![2])).not.toContain("Non réservé");
  });

  it("groupe de test = destinataire de l'annonce : pas de détail en double", async () => {
    await createAnnounceNode({ ...deps(), testGroupJid: "vincent-all@g.us" })({
      ...partialState(),
      bookingRule: rule({ reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }),
    });
    const toTest = vi.mocked(sendMessage).mock.calls.filter((c) => c[1] === "vincent-all@g.us" && String(c[2]).includes("Non réservé"));
    expect(toTest).toHaveLength(1); // l'annonce elle-même, sans message séparé
  });

  it("échec d'envoi au groupe de test : non bloquant", async () => {
    const original = vi.mocked(sendMessage).getMockImplementation()!;
    vi.mocked(sendMessage).mockImplementation(async (client, jid, text) => {
      if (jid === "vincent-all@g.us") throw new Error("groupe injoignable");
      return original(client, jid, text);
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await createAnnounceNode({ ...deps(), testGroupJid: "vincent-all@g.us" })(partialState());
      expect(result.reservationFailures).toEqual([expect.objectContaining({ sessionId: "s2" })]);
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
      vi.mocked(sendMessage).mockImplementation(original);
    }
  });

  it("pas de groupe de test configuré : aucun envoi supplémentaire", async () => {
    await createAnnounceNode(deps())(partialState());
    expect(vi.mocked(sendMessage).mock.calls.filter((c) => c[1] !== "group@test")).toEqual([]);
  });

  it("logue les refus dans l'événement « announced » et les détaille sur Telegram", async () => {
    const inserted: Array<Record<string, unknown>> = [];
    await createAnnounceNode(deps(inserted))(partialState());

    const announced = inserted.find((e) => (e.detail as { step?: string }).step === "announced");
    expect(announced).toBeDefined();
    expect((announced!.detail as { reservationFailures?: unknown[] }).reservationFailures).toEqual([
      expect.objectContaining({ sessionId: "s2", reason: "PLAYER_BOOKING_LIMIT_REACHED" }),
    ]);
    expect(sendTelegramMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/Annonce envoyée[\s\S]*Non réservé[\s\S]*18H45-19H30 \(court 3\)[\s\S]*PLAYER_BOOKING_LIMIT_REACHED/),
    );
  });

  it("n'envoie le QR d'accès que pour les courts réellement réservés", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: MATCH_DAY });
    await createAnnounceNode(deps())(partialState());

    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), "job-1", "group@test", [
      expect.objectContaining({ sessionId: "s1", court: 4 }),
    ]);
  });
});

describe("messages dérivés — ignorent les lignes non réservées (2026-09-09)", () => {
  const failure = {
    sessionId: "s2",
    court: 3,
    slotTime: "18H45",
    slotEndTime: "19H30",
    userId: "mustapha",
    partnerId: "stephane2",
    reason: "PLAYER_BOOKING_LIMIT_REACHED",
    message: "Joshua J a utilisé tous ses crédits.",
    rawError: "raw",
  };
  const twoCourts = (): BookingPlanGroup =>
    group({
      plan: {
        ...group().plan,
        proposedBookings: [
          { ...group().plan.proposedBookings[0]! },
          { ...group().plan.proposedBookings[0]!, sessionId: "s2", court: 3, userId: "mustapha", partnerId: "stephane2" },
        ],
      },
    });

  it("rappel J+1 : seuls les courts réellement réservés", () => {
    const text = buildBookingConfirmationMessage(rule(), "2026-07-21", [twoCourts()], {}, {}, true, [failure]);
    expect(text).toContain("Court 4 : 18H45-19H30");
    expect(text).not.toContain("Court 3");
  });

  it("synthèse : marque la ligne non réservée avec son motif", () => {
    const text = buildVoteBookingSynthesis(rule(), "2026-07-21", { "18H45": ["vincent"] }, [twoCourts()], {}, [], [failure]);
    expect(text).toMatch(/court 3\).*non réservé.*Joshua J a utilisé tous ses crédits\./);
  });
});

describe("reserveAllForReal — cascade prête-noms puis joker à la réservation (2026-09-09)", () => {
  const JOKER = "joshua";
  const booking = (overrides: Record<string, unknown> = {}) => ({
    sessionId: "s1",
    court: 2,
    userId: "martin",
    partnerId: JOKER,
    slotTime: "19H30",
    slotEndTime: "20H15",
    startDate: "2026-09-15T19:30:00+02:00",
    groupId: "group-1",
    ...overrides,
  });
  const refusal = (reason: string, details: Record<string, unknown> = {}) =>
    new McpToolError("reserve_slot", reason, details, `MCP tool "reserve_slot" a échoué : refus ${reason}`);

  beforeEach(() => {
    vi.mocked(reserveSlot).mockReset().mockResolvedValue({} as never);
    vi.mocked(cancelReservation).mockReset().mockResolvedValue(undefined as never);
  });

  it("joker à sec : la ligne est reprise par le premier prête-nom disponible (cas réel job fcd8c206)", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED", { teamr: { message: "Joshua a utilisé tous ses crédits." } }))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(deps(), [booking()], JOKER, {
      substituteIds: ["sub-1", "sub-2"],
      maxDailyReservationsPerPlayer: 2,
    });

    expect(outcome.failures).toEqual([]);
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({ userId: "martin", partnerId: "sub-1" });
    expect(outcome.substitutions).toEqual([
      { sessionId: "s1", slotTime: "19H30", replacedUserId: JOKER, jokerBookerId: "sub-1", kind: "substitute", reason: "PLAYER_BOOKING_LIMIT_REACHED" },
    ]);
  });

  it("un prête-nom lui-même refusé par TeamR passe la main au suivant, puis au joker", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-b" }] }))
      .mockRejectedValueOnce(refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "sub-1" }] }))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "player-a", partnerId: "player-b" })], JOKER, {
      substituteIds: ["sub-1"],
      maxDailyReservationsPerPlayer: 2,
    });

    expect(reserveSlot).toHaveBeenCalledTimes(3);
    expect(vi.mocked(reserveSlot).mock.calls[2]![1]).toMatchObject({ userId: "player-a", partnerId: JOKER });
    expect(outcome.substitutions[0]).toMatchObject({ replacedUserId: "player-b", jokerBookerId: JOKER, kind: "joker" });
  });

  it("un prête-nom au plafond du jour (lignes du plan + substitutions déjà faites) est sauté", async () => {
    // sub-1 porte déjà 2 lignes du plan ce jour → plafond 2 atteint → sub-2 est pris.
    vi.mocked(reserveSlot)
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED"))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(
      deps(),
      [
        booking({ sessionId: "p1", court: 4, slotTime: "18H45", userId: "x", partnerId: "sub-1" }),
        booking({ sessionId: "p2", court: 4, slotTime: "19H30", userId: "x", partnerId: "sub-1" }),
        booking(),
      ],
      JOKER,
      { substituteIds: ["sub-1", "sub-2"], maxDailyReservationsPerPlayer: 2 },
    );

    expect(outcome.failures).toEqual([]);
    expect(vi.mocked(reserveSlot).mock.calls[3]![1]).toMatchObject({ userId: "martin", partnerId: "sub-2" });
  });

  it("ligne solo refusée : passe au prête-nom suivant", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: "sub-1" }] }))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "tin", partnerId: "sub-1", solo: true })], JOKER, {
      substituteIds: ["sub-1", "sub-2"],
      maxDailyReservationsPerPlayer: 2,
    });

    expect(outcome.failures).toEqual([]);
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({ userId: "tin", partnerId: "sub-2" });
  });

  it("ligne solo refusée, plus de prête-nom : jamais le joker, la ligne échoue", async () => {
    vi.mocked(reserveSlot).mockRejectedValue(refusal("PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: "sub-1" }] }));

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "tin", partnerId: "sub-1", solo: true })], JOKER, {
      substituteIds: ["sub-1"],
      maxDailyReservationsPerPlayer: 2,
    }).catch((e) => e);

    expect(outcome).toBeInstanceOf(McpToolError);
    for (const call of vi.mocked(reserveSlot).mock.calls) {
      expect([call[1].userId, call[1].partnerId]).not.toContain(JOKER);
    }
  });

  it("ligne solo refusée, joker aussi prête-nom : jamais le joker", async () => {
    vi.mocked(reserveSlot).mockRejectedValue(refusal("PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: "sub-1" }] }));

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "tin", partnerId: "sub-1", solo: true })], JOKER, {
      substituteIds: ["sub-1", JOKER],
      maxDailyReservationsPerPlayer: 2,
    }).catch((e) => e);

    expect(outcome).toBeInstanceOf(McpToolError);
    for (const call of vi.mocked(reserveSlot).mock.calls) {
      expect([call[1].userId, call[1].partnerId]).not.toContain(JOKER);
    }
  });

  it("même ligne sans marquage solo (plan enregistré avant le déploiement) : le joker est tenté", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: "sub-1" }] }))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "tin", partnerId: "sub-1" })], JOKER, {
      substituteIds: ["sub-1"],
      maxDailyReservationsPerPlayer: 2,
    });

    expect(outcome.substitutions[0]).toMatchObject({ replacedUserId: "sub-1", jokerBookerId: JOKER, kind: "joker" });
  });
});

describe("reserveAllForReal — joueur sans crédit non retenté (2026-10-30)", () => {
  const JOKER = "joshua";
  const line = (sessionId: string, slotTime: string, overrides: Record<string, unknown> = {}) => ({
    sessionId,
    court: 3,
    userId: "martin",
    partnerId: JOKER,
    slotTime,
    slotEndTime: "20H15",
    startDate: "2026-11-03T18:45:00+01:00",
    groupId: "group-1",
    ...overrides,
  });
  const noCredits = () =>
    new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", { teamr: { message: "Joshua a utilisé tous ses crédits." } }, "noCredits");

  const member = (user_id: string, first_name: string, last_name: string) => ({ user_id, first_name, last_name });
  /** Annuaire resa-squash : permet de rapprocher le nom cité par TeamR d'un userId. */
  const knowDirectory = () =>
    vi.mocked(listGroupMembers).mockResolvedValue({
      members: [member(JOKER, "Joshua", "JACQUES-PHINERA"), member("martin", "Martin", "Dupont"), member("paul", "Paul", "Durand"), member("luc", "Luc", "Petit")],
    } as never);
  const noCreditsFor = (name: string) =>
    new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", { teamr: { message: `${name} a utilisé tous ses crédits.` } }, "noCredits");

  beforeEach(() => {
    vi.mocked(reserveSlot).mockReset();
    vi.mocked(listGroupMembers).mockReset().mockResolvedValue({ members: [] } as never);
    vi.mocked(listMyFavorites).mockReset().mockResolvedValue({ favorites: [] } as never);
  });

  it("joker à sec sans prête-nom : la ligne suivante n'appelle plus reserve_slot et garde le motif TeamR", async () => {
    knowDirectory();
    vi.mocked(reserveSlot).mockRejectedValueOnce(noCredits());

    const outcome = await reserveAllForReal(deps(), [line("s1", "18H45"), line("s2", "19H30", { userId: "paul" })], JOKER, {
      substituteIds: [],
    }).catch((err) => err);

    // Aucune ligne prise : l'erreur d'origine est relancée, mais une seule tentative a été faite.
    expect(outcome).toBeInstanceOf(McpToolError);
    expect(reserveSlot).toHaveBeenCalledTimes(1);
  });

  it("une ligne déjà prise avant : le joker à sec n'est pas retenté, l'échec est consigné avec son motif", async () => {
    knowDirectory();
    vi.mocked(reserveSlot)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(noCredits());

    const outcome = await reserveAllForReal(
      deps(),
      [line("ok", "18H45", { partnerId: "luc" }), line("s1", "18H45"), line("s2", "19H30", { userId: "paul" })],
      JOKER,
      { substituteIds: [] },
    );

    expect(reserveSlot).toHaveBeenCalledTimes(2);
    expect(outcome.failures.map((f) => f.sessionId)).toEqual(["s1", "s2"]);
    expect(outcome.failures[1]).toMatchObject({ reason: "PLAYER_BOOKING_LIMIT_REACHED", message: "Joshua a utilisé tous ses crédits." });
  });

  it("le nom cité est celui du titulaire : seul lui est écarté, le joker reste utilisable", async () => {
    knowDirectory();
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(noCreditsFor("Martin"))
      .mockResolvedValue({} as never);

    const outcome = await reserveAllForReal(deps(), [line("s1", "18H45"), line("s2", "19H30")], JOKER, { substituteIds: ["sub-1"] });

    expect(outcome.failures).toEqual([]);
    expect(reserveSlot).toHaveBeenCalledTimes(3); // s1 refusé puis (sub-1, joker) ; s2 directement (sub-1, joker)
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({ userId: "sub-1", partnerId: JOKER });
    expect(vi.mocked(reserveSlot).mock.calls[2]![1]).toMatchObject({ userId: "sub-1", partnerId: JOKER });
  });

  it("resa-squash désigne le joueur à sec (details.players) : pas d'annuaire, il est écarté des lignes suivantes", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(
        new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: JOKER }], teamr: { message: "Joshua JACQUES-PHINERA a utilisé tous ses crédits." } }, "noCredits"),
      )
      .mockResolvedValue({} as never);

    const outcome = await reserveAllForReal(deps(), [line("s1", "18H45"), line("s2", "19H30", { userId: "paul" })], JOKER, { substituteIds: ["sub-1"] });

    expect(outcome.failures).toEqual([]);
    expect(listGroupMembers).not.toHaveBeenCalled();
    expect(reserveSlot).toHaveBeenCalledTimes(3); // s1 refusé puis (martin, sub-1) ; s2 directement (paul, sub-1)
    expect(vi.mocked(reserveSlot).mock.calls[2]![1]).toMatchObject({ userId: "paul", partnerId: "sub-1" });
  });

  it("annuaire chargé une seule fois pour plusieurs refus de quota, jamais pour un autre refus", async () => {
    knowDirectory();
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(new McpToolError("reserve_slot", "SLOT_ALREADY_BOOKED", {}, "pris"))
      .mockResolvedValueOnce({} as never)
      .mockRejectedValue(noCredits());

    await reserveAllForReal(
      deps(),
      [line("s0", "18H00", { partnerId: "luc" }), line("s1", "18H45", { userId: "paul", partnerId: "luc" }), line("s2", "19H30"), line("s3", "20H15", { userId: "paul" })],
      JOKER,
      { substituteIds: [] },
    );

    // s0 (autre refus) n'ouvre pas l'annuaire ; s2 puis s3 (si tentée) le partagent.
    expect(listGroupMembers).toHaveBeenCalledTimes(1);
  });

  it("membres du groupe indisponibles : repli prudent, sans planter", async () => {
    vi.mocked(listGroupMembers).mockRejectedValue(new Error("resa-squash KO"));
    vi.mocked(reserveSlot).mockRejectedValue(noCredits());

    const outcome = await reserveAllForReal(deps(), [line("s1", "18H45")], JOKER, { substituteIds: [] }).catch((e) => e);

    expect(outcome).toBeInstanceOf(McpToolError);
  });

  it("nom cité inconnu de l'annuaire : personne n'est désigné à tort (le titulaire connu n'est pas écarté)", async () => {
    knowDirectory();
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(noCreditsFor("Inconnu Total"))
      .mockResolvedValue({} as never);

    const outcome = await reserveAllForReal(deps(), [line("s1", "18H45"), line("s2", "19H30")], JOKER, { substituteIds: ["sub-1"] });

    expect(outcome.failures).toEqual([]);
    // Pas de désignation : le titulaire martin n'est pas écarté de s2 (tenté directement).
    expect(vi.mocked(reserveSlot).mock.calls.some((c, i) => i >= 2 && (c[1] as { userId: string }).userId === "martin")).toBe(true);
  });

  it("sans annuaire (nom non rapprochable) : le joker est soupçonné, pas condamné — même partenaire, on retente", async () => {
    vi.mocked(reserveSlot).mockRejectedValue(noCredits());

    const outcome = await reserveAllForReal(deps(), [line("s1", "18H45"), line("s2", "19H30")], JOKER, { substituteIds: [] }).catch((e) => e);

    expect(outcome).toBeInstanceOf(McpToolError);
    expect(reserveSlot).toHaveBeenCalledTimes(2); // la 2e ligne a le même partenaire : ambigu, donc tentée
  });

  it("sans annuaire : le joker est confirmé au 2e refus avec un autre partenaire, puis écarté", async () => {
    vi.mocked(reserveSlot).mockResolvedValueOnce({} as never).mockRejectedValue(noCredits());

    const outcome = await reserveAllForReal(
      deps(),
      [line("ok", "18H00", { partnerId: "luc" }), line("s1", "18H45"), line("s2", "19H30", { userId: "paul" }), line("s3", "20H15", { userId: "luc" })],
      JOKER,
      { substituteIds: [] },
    );

    expect(reserveSlot).toHaveBeenCalledTimes(3); // ok, s1 (refusé), s2 (refusé → joker confirmé) ; s3 écartée sans appel
    expect(outcome.failures.map((f) => f.sessionId)).toEqual(["s1", "s2", "s3"]);
  });

  it("sans annuaire : un autre partenaire réussit avec le joker — c'était le titulaire du 1er refus qui était à sec", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(noCredits()) // s1 (martin, joker) refusé
      .mockResolvedValueOnce({} as never) // s2 (paul, joker) pris : le joker a des crédits
      .mockRejectedValueOnce(noCredits()); // martin, retenté s3 : ne doit pas arriver (écarté)

    const outcome = await reserveAllForReal(
      deps(),
      [line("s1", "18H45"), line("s2", "19H30", { userId: "paul" }), line("s3", "20H15")],
      JOKER,
      { substituteIds: [] },
    );

    expect(reserveSlot).toHaveBeenCalledTimes(2); // s3 (martin) écartée d'avance
    expect(outcome.failures.map((f) => f.sessionId)).toEqual(["s1", "s3"]);
  });

  it("joker à sec remplacé par un prête-nom : les lignes suivantes passent directement au prête-nom", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(noCredits())
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(deps(), [line("s1", "18H45"), line("s2", "19H30", { userId: "paul" })], JOKER, {
      substituteIds: ["sub-1"],
    });

    expect(outcome.failures).toEqual([]);
    expect(reserveSlot).toHaveBeenCalledTimes(3);
    expect(vi.mocked(reserveSlot).mock.calls[2]![1]).toMatchObject({ userId: "paul", partnerId: "sub-1" });
  });

  it("joker connu à sec : pas proposé en recours sur une ligne où il n'est pas prévu", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(noCredits()) // s1 (martin, joker) : joker à sec, remplacé par sub-1
      .mockResolvedValueOnce({} as never)
      .mockRejectedValue(new McpToolError("reserve_slot", "PLAYER_NOT_REGISTERED", { players: [{ userId: "paul" }] }, "pas réinscrit"));

    const outcome = await reserveAllForReal(
      deps(),
      [line("s1", "18H45"), line("s2", "19H30", { userId: "paul", partnerId: "luc" })],
      JOKER,
      { substituteIds: ["sub-1"] },
    );

    // s2 : refus de paul → sub-1 en titulaire (échoue ici), mais jamais le joker à sec.
    const attemptsOnS2 = vi.mocked(reserveSlot).mock.calls.slice(2).map((c) => c[1] as { userId: string; partnerId: string });
    expect(attemptsOnS2.every((a) => a.userId !== JOKER && a.partnerId !== JOKER)).toBe(true);
    expect(outcome.failures.map((f) => f.sessionId)).toEqual(["s2"]);
  });

  it("un prête-nom sans crédit n'est plus proposé aux lignes suivantes", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(noCredits()) // s1 direct : joker à sec
      .mockResolvedValueOnce({} as never) // s1 avec sub-1
      .mockResolvedValueOnce({} as never); // s2 avec sub-1

    await reserveAllForReal(deps(), [line("s1", "18H45"), line("s2", "19H30", { userId: "paul" })], JOKER, {
      substituteIds: ["sub-1"],
    });

    const usedOnS2 = vi.mocked(reserveSlot).mock.calls[2]![1] as { partnerId: string };
    expect(usedOnS2.partnerId).not.toBe(JOKER);
  });
});

describe("createAnnounceNode — file de prête-noms à la réservation (2026-09-09)", () => {
  it("construit la file depuis les volontaires du sondage puis les prête-noms de la règle, et le signale sur Telegram", async () => {
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(reserveSlot)
      .mockReset()
      .mockRejectedValueOnce(
        new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", {}, 'MCP tool "reserve_slot" a échoué : noCredits'),
      )
      .mockResolvedValueOnce({} as never);
    const state: PipelineStateType = {
      bookingRule: rule({ substituteBookers: ["rule-sub"] }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: ["volunteer"],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: false,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    const result = await createAnnounceNode(deps())(state);

    expect(result.reservationFailures).toEqual([]);
    // Le volontaire passe avant le prête-nom de la règle.
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({ userId: "vincent", partnerId: "volunteer" });
    expect(sendTelegramMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/prête-nom[\s\S]*volunteer/),
    );
  });
});

describe("createAnnounceNode — prête-nom non réinscrit écarté à la réservation (2026-11-27)", () => {
  afterEach(() => {
    vi.mocked(listGroupMembers).mockImplementation(async () => ({ members: [] }));
    vi.mocked(listMyGroups).mockImplementation(async () => ({ groups: [] }) as never);
  });

  it("un prête-nom non réinscrit, même membre d'un autre groupe, n'est pas proposé : le suivant reprend la ligne", async () => {
    vi.mocked(reserveSlot)
      .mockReset()
      .mockRejectedValueOnce(
        new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", {}, 'MCP tool "reserve_slot" a échoué : noCredits'),
      )
      .mockResolvedValueOnce({} as never);
    vi.mocked(listMyGroups).mockImplementation(async () => ({ groups: [{ groupId: "samedi" }] }) as never);
    vi.mocked(listGroupMembers).mockImplementation(async (_client, groupId) =>
      groupId === "samedi"
        ? ({ members: [{ user_id: "robin", first_name: "Robin", last_name: "Duval", isRegistered: false }] } as never)
        : { members: [] },
    );
    const state: PipelineStateType = {
      bookingRule: rule({ substituteBookers: ["robin", "hugo"] }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun: false,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    await createAnnounceNode(deps())(state);

    const partners = vi.mocked(reserveSlot).mock.calls.map((c) => (c[1] as { partnerId: string }).partnerId);
    expect(partners).not.toContain("robin");
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({ userId: "vincent", partnerId: "hugo" });
  });
});

describe("createAnnounceNode — épinglage", () => {
  function pinState(overrides: Partial<BookingRule>, dryRun = true): PipelineStateType {
    return {
      bookingRule: rule(overrides),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [group()],
      goConfirmed: true,
      dryRun,
      announceMessage: undefined,
      reservationFailures: undefined,
    };
  }

  beforeEach(() => {
    vi.mocked(sendMessage).mockClear();
    vi.mocked(pinBestEffort).mockClear();
    vi.mocked(setJobRunAnnounceInfo).mockClear();
  });

  it("épingle l'annonce sur le groupe de notification et la mémorise", async () => {
    vi.mocked(sendMessage).mockResolvedValueOnce({ msgId: "ann-1" });

    await createAnnounceNode(deps())(pinState({ pinMessagesEnabled: true, reservationNotifyWhatsappGroupJid: "vincent-all@g.us" }));

    expect(pinBestEffort).toHaveBeenCalledWith(expect.anything(), "squashacademie-mardi", "vincent-all@g.us", "ann-1", "de l'annonce");
    expect(setJobRunAnnounceInfo).toHaveBeenCalledWith(expect.anything(), "job-1", { msgId: "ann-1", jid: "vincent-all@g.us" });
  });

  it("n'épingle rien quand la règle ne l'active pas", async () => {
    vi.mocked(sendMessage).mockResolvedValueOnce({ msgId: "ann-1" });

    await createAnnounceNode(deps())(pinState({}));

    expect(pinBestEffort).not.toHaveBeenCalled();
    expect(setJobRunAnnounceInfo).not.toHaveBeenCalled();
  });

  it("n'épingle pas le message d'échec total de réservation", async () => {
    vi.mocked(sendMessage).mockResolvedValue({ msgId: "fail-1" });
    vi.mocked(reserveSlot).mockRejectedValueOnce(new Error("boom"));

    await expect(createAnnounceNode(deps())(pinState({ pinMessagesEnabled: true }, false))).rejects.toThrow("boom");

    expect(pinBestEffort).not.toHaveBeenCalled();
  });
});

describe("buildBookingConfirmationMessage — variant", () => {
  const groups = [
    {
      startTime: "18H45",
      outOfWindowSessionIds: [],
      plan: {
        proposedBookings: [{ sessionId: "s1", court: 4, userId: "u1", partnerId: "u2", slotTime: "18H45", slotEndTime: "19H30" }],
        warnings: [],
        dryRun: false,
        meta: {} as never,
      },
    },
  ] as BookingPlanGroup[];
  const votes = { "18H45": ["u1", "u2"] };
  const names = { u1: "Vincent", u2: "Stéphane" };

  it("sans variant : titre de confirmation inchangé (réel et dry-run)", () => {
    expect(buildBookingConfirmationMessage(rule({ candidateStartTimes: ["18H45"] }), "2026-08-11", groups, votes, names, true)).toMatch(
      /^✅ Confirmation — Réservation pour mardi\n/,
    );
    expect(buildBookingConfirmationMessage(rule({ candidateStartTimes: ["18H45"] }), "2026-08-11", groups, votes, names, false)).toMatch(
      /^✅ Confirmation — Réservation \(dry-run\) pour mardi\n/,
    );
  });

  it("start-reminder réel : titre rappel, même corps", () => {
    const text = buildBookingConfirmationMessage(rule({ candidateStartTimes: ["18H45"] }), "2026-08-11", groups, votes, names, true, [], "start-reminder");
    expect(text).toBe(
      "⏰ Rappel — Squash aujourd'hui (mardi)\n\n📅 2026-08-11\n\nCourt 4 : 18H45-19H30\n\nOui au sondage :\n• 18H45 : Vincent, Stéphane",
    );
  });

  it("avec inscrits du roster : « Inscrits : » remplace « Oui au sondage », dans l'ordre des heures candidates", () => {
    const text = buildBookingConfirmationMessage(
      rule({ candidateStartTimes: ["18H45", "19H30"] }),
      "2026-08-11",
      groups,
      votes,
      names,
      true,
      [],
      "confirmation",
      { "19H30": ["Hugo2"], "18H45": ["Vincent", "Hugo2"], "20H15": ["Inconnu"] },
    );
    expect(text).toContain("\n\nInscrits :\n• 18H45 : Vincent, Hugo2\n• 19H30 : Hugo2");
    expect(text).not.toContain("Oui au sondage");
    expect(text).not.toContain("Stéphane");
    expect(text).not.toContain("Inconnu");
  });

  it("inscrits fournis mais aucune heure inscrite : pas de bloc", () => {
    const text = buildBookingConfirmationMessage(
      rule({ candidateStartTimes: ["18H45"] }), "2026-08-11", groups, votes, names, true, [], "confirmation", { "18H45": [] },
    );
    expect(text).not.toContain("Inscrits");
    expect(text).not.toContain("Oui au sondage");
  });

  it("start-reminder dry-run : le titre dit qu'aucun court n'est réservé", () => {
    const text = buildBookingConfirmationMessage(rule({ candidateStartTimes: ["18H45"] }), "2026-08-11", groups, votes, names, false, [], "start-reminder");
    expect(text.split("\n")[0]).toBe("⏰ Rappel (dry-run — aucun court réservé) — mardi");
  });
});

describe("countUnbookedConfirmedPlayers (spec 2026-10-09 §4.2)", () => {
  const booking = (sessionId: string, court: number) => ({
    sessionId,
    court,
    userId: "x",
    partnerId: "y",
    slotTime: "10H30",
    slotEndTime: "11H15",
  });
  const planGroup = (
    proposed: Array<ReturnType<typeof booking>>,
    courtGroups: Array<{ members: string[]; sessionIds: string[] }> | undefined,
    outOfWindowSessionIds: string[] = [],
  ): BookingPlanGroup =>
    group({
      startTime: "10H30",
      outOfWindowSessionIds,
      plan: { ...group().plan, proposedBookings: proposed, meta: { ...group().plan.meta, courtGroups } },
    });
  const votes = { "10H30": ["hugo", "vincent", "gaetan", "martin"] };

  it("job 04578758 : les deux groupes jouent (un round manquant) → 0", () => {
    const groups = [
      planGroup([booking("s1", 4), booking("s2", 4), booking("s3", 3), booking("s4", 3)], [
        { members: ["vincent", "hugo"], sessionIds: ["s1", "s2"] },
        { members: ["gaetan", "martin"], sessionIds: ["s3", "s4"] },
      ]),
    ];
    expect(countUnbookedConfirmedPlayers(groups, votes)).toBe(0);
  });

  it("groupe sans aucune réservation : ses membres sont comptés", () => {
    const groups = [
      planGroup([booking("s1", 4)], [
        { members: ["vincent", "hugo"], sessionIds: ["s1"] },
        { members: ["gaetan", "martin"], sessionIds: [] },
      ]),
    ];
    expect(countUnbookedConfirmedPlayers(groups, votes)).toBe(2);
  });

  it("confirmé absent de tout groupe de court : compté", () => {
    const groups = [planGroup([booking("s1", 4)], [{ members: ["vincent", "hugo"], sessionIds: ["s1"] }])];
    expect(countUnbookedConfirmedPlayers(groups, { "10H30": ["vincent", "hugo", "gaetan"] })).toBe(1);
  });

  it("joueur en rotation (membre du groupe, sans ligne TeamR) : non compté", () => {
    const groups = [planGroup([booking("s1", 4)], [{ members: ["vincent", "hugo", "gaetan"], sessionIds: ["s1"] }])];
    expect(countUnbookedConfirmedPlayers(groups, { "10H30": ["vincent", "hugo", "gaetan"] })).toBe(0);
  });

  it("créneaux hors fenêtre ou refusés : le groupe compte comme non réservé", () => {
    const outOfWindow = [planGroup([booking("s1", 4)], [{ members: ["vincent", "hugo"], sessionIds: ["s1"] }], ["s1"])];
    expect(countUnbookedConfirmedPlayers(outOfWindow, { "10H30": ["vincent", "hugo"] })).toBe(2);

    const refused = [planGroup([booking("s1", 4)], [{ members: ["vincent", "hugo"], sessionIds: ["s1"] }])];
    const failure = { sessionId: "s1", court: 4, slotTime: "10H30", slotEndTime: "11H15", userId: "x", partnerId: "y", reason: null, message: "m", rawError: "r" };
    expect(countUnbookedConfirmedPlayers(refused, { "10H30": ["vincent", "hugo"] }, [failure])).toBe(2);
  });

  it("membre non confirmé (marge, prête-nom) d'un groupe sans réservation : non compté", () => {
    const groups = [planGroup([], [{ members: ["sub-1", "sub-2"], sessionIds: [] }])];
    expect(countUnbookedConfirmedPlayers(groups, { "10H30": [] })).toBe(0);
  });

  it("ancien checkpoint sans courtGroups : 0", () => {
    const groups = [planGroup([], undefined)];
    expect(countUnbookedConfirmedPlayers(groups, votes)).toBe(0);
  });
});

describe("annonce allégée (spec 2026-10-09 §4.3)", () => {
  it("titre accordé au nombre de créneaux fusionnés, sans nom de règle ni « (s) »", () => {
    expect(buildAnnounceTitle(true, 1)).toBe("🏸 Réservation confirmée");
    expect(buildAnnounceTitle(true, 2)).toBe("🏸 Réservations confirmées");
    expect(buildAnnounceTitle(false, 1)).toBe("🏸 Réservation");
    expect(buildAnnounceTitle(false, 3)).toBe("🏸 Réservations");
  });

  it("message d'échec total", () => {
    expect(buildTotalFailureMessage("2026-07-21")).toBe(
      "⚠️ Échec de la réservation du 2026-07-21 : aucun court n'a été réservé. Contactez l'organisateur.",
    );
  });

  it("buildTotalFailureMessage sans joueur : inchangé", () => {
    expect(buildTotalFailureMessage("2026-07-21", [])).toBe(
      "⚠️ Échec de la réservation du 2026-07-21 : aucun court n'a été réservé. Contactez l'organisateur.",
    );
  });

  const announceState = (dryRun: boolean): PipelineStateType => ({
    bookingRule: rule({ name: "Mardi soir" }),
    jobRunId: "job-1",
    targetDate: "2026-07-21",
    pollRequestId: "poll-1",
    clubClosed: false,
    confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
    volunteerSubstituteIds: [],
    unresolvedVoters: [], voterNames: {},
    bookingPlanGroups: [group()],
    goConfirmed: true,
    dryRun,
    announceMessage: undefined,
    reservationFailures: undefined,
  });

  it("dry-run : titre court, pas de nom de règle", async () => {
    const result = await createAnnounceNode(deps())(announceState(true));
    expect(result.announceMessage).toBe("🏸 Réservation\n\n📅 2026-07-21\n\nCourt 4 : 18H45-19H30");
  });

  it("réel : « confirmée » et plus de signature 🤖", async () => {
    vi.mocked(reserveSlot).mockReset().mockResolvedValue({} as never);
    const result = await createAnnounceNode(deps())(announceState(false));
    expect(result.announceMessage).toBe("🏸 Réservation confirmée\n\n📅 2026-07-21\n\nCourt 4 : 18H45-19H30");
    expect(result.announceMessage).not.toContain("squash-assistant");
  });
});

describe("createAnnounceNode — roster définitif (spec roster vivant §4.5, CA-3)", () => {
  const snapshot = {
    tPlan: "2026-07-20T18:00:00.000Z",
    state: { "tel:+331": { option: "18H45", lastAt: 1000 }, "tel:+332": { option: "18H45", lastAt: 1100 } },
    integratedEventIds: [],
  };
  const rosterJob = {
    id: "job-1",
    targetDate: "2026-07-21",
    pollMsgId: "poll-msg",
    candidateStartTimes: ["18H45"],
    rosterPhoto: {
      capturedAt: "2026-07-20T10:00:00.000Z",
      integratedEventIds: [],
      voters: [
        { key: "tel:+331", phone: "+331", waName: "Vincent", option: "18H45", votedAt: 1000 },
        { key: "tel:+332", phone: "+332", waName: "Stéphane", option: "18H45", votedAt: 1100 },
      ],
    },
    rosterIdentities: { "tel:+331": { userId: "vincent", name: "Vincent" }, "tel:+332": { userId: "stephane", name: "Stéphane" } },
    rosterPlanSnapshot: snapshot,
    rosterFinal: null,
  };

  const rosterState = (dryRun: boolean): PipelineStateType => ({
    bookingRule: rule({ name: "Mardi soir" }),
    jobRunId: "job-1",
    targetDate: "2026-07-21",
    pollRequestId: "poll-1",
    clubClosed: false,
    confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
    volunteerSubstituteIds: [],
    unresolvedVoters: [], voterNames: {},
    bookingPlanGroups: [group()],
    goConfirmed: true,
    dryRun,
    announceMessage: undefined,
    reservationFailures: undefined,
  });

  beforeEach(() => {
    vi.mocked(sendMessage).mockClear();
    vi.mocked(setJobRunAnnounceInfo).mockClear();
    vi.mocked(pinBestEffort).mockClear();
    vi.mocked(saveRosterFinal).mockClear();
    vi.mocked(publishRoster).mockReset().mockResolvedValue("published");
    vi.mocked(getJobRunById).mockResolvedValue(rosterJob as never);
    vi.mocked(reserveSlot).mockReset().mockResolvedValue({} as never);
  });

  afterEach(() => {
    vi.mocked(getJobRunById).mockResolvedValue(undefined);
  });

  it("CA-3 : announce publie le roster définitif (créneaux, (n/cap), pied de désistement) à la place de l'annonce", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: MATCH_DAY });
    const insertedEvents: Array<Record<string, unknown>> = [];
    const result = await createAnnounceNode(deps(insertedEvents))(rosterState(false));

    expect(sendMessage).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.stringContaining("🏸 Réservation"));
    expect(setJobRunAnnounceInfo).not.toHaveBeenCalled();
    expect(saveRosterFinal).toHaveBeenCalledWith(
      expect.anything(),
      "job-1",
      expect.objectContaining({ hours: [{ time: "18H45", capacity: 2 }], realBooking: true, title: "🏸 Réservation confirmée" }),
    );
    const [ctx, text, phase] = vi.mocked(publishRoster).mock.calls[0]!;
    expect(phase).toBe("final");
    expect(ctx.notifyJid).toBe("group@test");
    expect(text).toContain("Court 4 : 18H45-19H30");
    expect(text).toContain("⏰ 18h45 (2/2) : Vincent, Stéphane");
    expect(text).toContain("Pour te désister");
    expect(result.announceMessage).toBe(text);
    const announced = insertedEvents.find((e) => (e.detail as { step?: string }).step === "announced");
    expect((announced!.detail as { message: string }).message).toBe(text);
    expect(sendQrCodesWithRetry).toHaveBeenCalled();
  });

  it("réservation partielle : le roster du groupe des joueurs et sa base n'ont pas le détail « Non réservé »", async () => {
    vi.mocked(reserveSlot).mockReset().mockResolvedValueOnce({} as never).mockRejectedValueOnce(
      new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", { teamr: { message: "Joshua J a utilisé tous ses crédits." } }, "noCredits"),
    );
    const twoLines = group({
      plan: {
        ...group().plan,
        proposedBookings: [
          { ...group().plan.proposedBookings[0]! },
          { ...group().plan.proposedBookings[0]!, sessionId: "s2", court: 3 },
        ],
      },
    });

    await createAnnounceNode(deps())({ ...rosterState(false), bookingPlanGroups: [twoLines] });

    const [, text] = vi.mocked(publishRoster).mock.calls[0]!;
    expect(text).not.toContain("Non réservé");
    expect(text).not.toContain("crédits");
    expect(text).toContain("par manque de joueurs");
    const saved = vi.mocked(saveRosterFinal).mock.calls[0]![2] as { failuresNote: string; capacityNote: string };
    expect(saved.failuresNote).toBe("");
    expect(saved.capacityNote).not.toContain("Non réservé");
  });

  it("dry-run : roster définitif publié avec le titre dry-run", async () => {
    await createAnnounceNode(deps())(rosterState(true));
    const [, text] = vi.mocked(publishRoster).mock.calls[0]!;
    expect(text.startsWith("🏸 Réservation\n")).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("annonce legacy inchangée sans rosterPlanSnapshot", async () => {
    vi.mocked(getJobRunById).mockResolvedValue({ ...rosterJob, rosterPlanSnapshot: null } as never);
    const result = await createAnnounceNode(deps())(rosterState(true));
    expect(result.announceMessage).toBe("🏸 Réservation\n\n📅 2026-07-21\n\nCourt 4 : 18H45-19H30");
    expect(sendMessage).toHaveBeenCalledWith(expect.anything(), "group@test", result.announceMessage);
    expect(publishRoster).not.toHaveBeenCalled();
    expect(saveRosterFinal).not.toHaveBeenCalled();
  });

  it("B1-8 (décision du 2026-10-25) : publishRoster \"failed\" → Telegram, puis QR, annonce et fin normales", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: MATCH_DAY });
    vi.mocked(publishRoster).mockResolvedValue("failed");
    vi.mocked(sendQrCodesWithRetry).mockClear();
    vi.mocked(sendTelegramMessage).mockClear();
    const insertedEvents: Array<Record<string, unknown>> = [];

    const result = await createAnnounceNode(deps(insertedEvents))(rosterState(false));

    // B2-5 : le Telegram d'échec vient de publishRoster seul (mocké ici) ; l'annonce dit que le roster n'est pas parti.
    const telegrams = vi.mocked(sendTelegramMessage).mock.calls.map(([, text]) => text);
    expect(telegrams.some((t) => t.includes("Roster définitif non envoyé"))).toBe(false);
    expect(telegrams.filter((t) => t.includes("Annonce envoyée"))).toEqual([
      expect.stringContaining("(roster non envoyé, nouvel essai par le tick)"),
    ]);
    expect(sendQrCodesWithRetry).toHaveBeenCalled();
    expect(saveRosterFinal).toHaveBeenCalled();
    expect(result.announceMessage).toContain("Pour te désister");
    const announced = insertedEvents.find((e) => (e.detail as { step?: string }).step === "announced");
    expect((announced!.detail as { rosterSent?: boolean }).rosterSent).toBe(false);
  });

  it("B2-5 : roster définitif publié → rosterSent: true, Telegram d'annonce sans mention d'échec", async () => {
    vi.mocked(publishRoster).mockResolvedValue("published");
    vi.mocked(sendTelegramMessage).mockClear();
    const insertedEvents: Array<Record<string, unknown>> = [];

    await createAnnounceNode(deps(insertedEvents))(rosterState(false));

    const telegrams = vi.mocked(sendTelegramMessage).mock.calls.map(([, text]) => text);
    expect(telegrams.some((t) => t.includes("roster non envoyé"))).toBe(false);
    const announced = insertedEvents.find((e) => (e.detail as { step?: string }).step === "announced");
    expect((announced!.detail as { rosterSent?: boolean }).rosterSent).toBe(true);
  });

  it("publishRoster \"busy\" : pas d'erreur, le tick republiera", async () => {
    vi.mocked(publishRoster).mockResolvedValue("busy");
    const result = await createAnnounceNode(deps())(rosterState(true));
    expect(result.announceMessage).toContain("Pour te désister");
  });
});

describe("createAnnounceNode — joker refusé : plan recalculé avant les autres lignes (ADR-039)", () => {
  afterEach(() => {
    vi.mocked(reserveSlot).mockReset();
    vi.mocked(reserveSlot).mockImplementation(async () => ({}) as never);
    vi.mocked(cancelReservation).mockClear();
    vi.mocked(computeJobPlan).mockReset();
  });

  it("annule la ligne du joker déjà prise, recalcule sans lui et réserve le nouveau plan", async () => {
    const at = (sessionId: string, court: number, slotTime: string, userId: string, partnerId: string) => ({
      sessionId, court, userId, partnerId, slotTime, slotEndTime: "21H00", startDate: "2026-07-21T19:30:00+02:00",
    });
    const withJoker = group({
      startTime: "19H30",
      plan: { ...group().plan, proposedBookings: [at("c3-1930", 3, "19H30", "tin", "joshua"), at("c3-2015", 3, "20H15", "tin", "joshua")] },
    });
    const vinzLine = group({ plan: { ...group().plan, proposedBookings: [at("c4-1845", 4, "18H45", "vincent", "stephane")] } });
    const replanned = [vinzLine, group({ startTime: "19H30", plan: { ...group().plan, proposedBookings: [at("c3-1930", 3, "19H30", "tin", "stephane")] } })];
    vi.mocked(computeJobPlan).mockResolvedValue(replanned);
    vi.mocked(reserveSlot).mockImplementation(async (_client, params) => {
      if (params.sessionId === "c3-2015" && params.partnerId === "joshua") {
        throw new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", {}, "Joshua a utilisé tous ses crédits (noCredits)");
      }
      return {} as never;
    });

    const state: PipelineStateType = {
      bookingRule: rule({ jokerBookerId: "joshua" }),
      jobRunId: "job-1",
      targetDate: "2026-07-21",
      pollRequestId: "poll-1",
      clubClosed: false,
      confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"], "19H30": ["tin"] },
      volunteerSubstituteIds: [],
      unresolvedVoters: [], voterNames: {},
      bookingPlanGroups: [vinzLine, withJoker],
      goConfirmed: true,
      dryRun: false,
      announceMessage: undefined,
      reservationFailures: undefined,
    };

    const result = await createAnnounceNode(deps())(state);

    // Les lignes du joker passent en premier, avant celle de Vincent.
    expect(vi.mocked(reserveSlot).mock.calls[0]![1].sessionId).toBe("c3-1930");
    expect(cancelReservation).toHaveBeenCalledWith(expect.anything(), { sessionId: "c3-1930", userId: "tin", partnerId: "joshua" });
    expect(computeJobPlan).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), "2026-07-21", state.confirmedPlayerIdsByTime, [], new Set(["joshua"]),
      [{ sessionId: "c3-1930", court: 3, beginTime: "19H30", endTime: "21H00" }],
    );
    expect(result.bookingPlanGroups).toBe(replanned);
    expect(result.reservationFailures).toEqual([]);
    const booked = vi.mocked(reserveSlot).mock.calls.map(([, p]) => `${p.sessionId} ${p.userId}+${p.partnerId}`);
    expect(booked.slice(-2).sort()).toEqual(["c3-1930 tin+stephane", "c4-1845 vincent+stephane"]);
  });
});

describe("createAnnounceNode — joueur principal sans token (2026-12-16)", () => {
  const at = (sessionId: string, court: number, slotTime: string, userId: string, partnerId: string) => ({
    sessionId, court, userId, partnerId, slotTime, slotEndTime: "21H00", startDate: "2026-07-21T18:45:00+02:00",
  });
  const tokenState = (): PipelineStateType => ({
    bookingRule: rule(),
    jobRunId: "job-1",
    targetDate: "2026-07-21",
    pollRequestId: "poll-1",
    clubClosed: false,
    confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane", "stefy", "hugo"] },
    volunteerSubstituteIds: [],
    unresolvedVoters: [], voterNames: {},
    bookingPlanGroups: [
      group({
        plan: {
          ...group().plan,
          proposedBookings: [
            at("s1", 4, "18H45", "vincent", "stephane"),
            at("s2", 3, "19H30", "stefy", "hugo"),
            at("s3", 2, "20H15", "stefy", "stephane"),
          ],
        },
      }),
    ],
    goConfirmed: true,
    dryRun: false,
    announceMessage: undefined,
    reservationFailures: undefined,
  });
  const noToken = (message = 'MCP tool "reserve_slot" a échoué : NO_TEAMR_TOKEN_FOR_USER') =>
    new McpToolError("reserve_slot", "NO_TEAMR_TOKEN_FOR_USER", {}, message);

  /** Stefy principal refusé faute de token ; le swap (hugo ou stephane principal) réussit ou non. */
  function stefyHasNoToken(options: { rawError?: string; swapSucceeds?: boolean } = {}) {
    vi.mocked(reserveSlot).mockImplementation(async (_client, params) => {
      if (params.userId === "stefy") throw noToken(options.rawError);
      if (params.sessionId !== "s1" && !options.swapSucceeds) {
        throw new McpToolError("reserve_slot", "PLAYER_BOOKING_LIMIT_REACHED", {}, "quota du partenaire");
      }
      return {} as never;
    });
  }

  beforeEach(() => {
    vi.mocked(reserveSlot).mockReset();
    vi.mocked(sendMessage).mockClear();
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(listGroupMembers).mockResolvedValue({
      members: [{ user_id: "stefy", first_name: "Stéphanie", last_name: "Durand", nickname: "Stefy" }],
    } as never);
  });

  afterEach(() => {
    vi.mocked(reserveSlot).mockReset();
    vi.mocked(reserveSlot).mockImplementation(async () => ({}) as never);
    vi.mocked(listGroupMembers).mockImplementation(async () => ({ members: [] }));
    vi.mocked(listMyGroups).mockImplementation(async () => ({ groups: [] }) as never);
    vi.mocked(listMyFavorites).mockImplementation(async () => ({ favorites: [] }) as never);
  });

  it("pseudo résolu dans l'état, l'UI et le groupe de test", async () => {
    stefyHasNoToken();
    const inserted: Array<Record<string, unknown>> = [];

    const result = await createAnnounceNode({ ...deps(inserted), testGroupJid: "vincent-all@g.us" })(tokenState());

    expect(result.reservationFailures![0]!.message).toBe("Stefy doit se connecter une fois sur resa-squash");
    const toTest = vi.mocked(sendMessage).mock.calls.find((c) => c[1] === "vincent-all@g.us");
    expect(String(toTest![2])).toContain("— Stefy doit se connecter une fois sur resa-squash");
    const announced = inserted.find((e) => (e.detail as { step?: string }).step === "announced");
    expect((announced!.detail as { reservationFailures: Array<{ message: string }> }).reservationFailures[0]!.message).toBe(
      "Stefy doit se connecter une fois sur resa-squash",
    );
     // Règle §7 : sur WhatsApp (groupe des joueurs et groupe de test), le pseudo seulement, jamais « Prénom Nom ».
    const whatsapp = vi.mocked(sendMessage).mock.calls.map((c) => String(c[2])).join("\n");
    expect(whatsapp).toContain("Stefy");
    expect(whatsapp).not.toMatch(/Stéphanie|Durand/);
  });

  it("ligne Telegram raison — libellé puis texte brut", async () => {
    stefyHasNoToken();

    await createAnnounceNode(deps())(tokenState());

    const finalMessage = vi.mocked(sendTelegramMessage).mock.calls.map((c) => String(c[1])).find((m) => m.includes("Annonce envoyée"));
    expect(finalMessage).toMatch(
      /NO_TEAMR_TOKEN_FOR_USER — Stefy doit se connecter une fois sur resa-squash\n\s+MCP tool "reserve_slot" a échoué/,
    );
  });

  it("en-tête Substitutions", async () => {
    stefyHasNoToken({ swapSucceeds: true });

    await createAnnounceNode(deps())(tokenState());

    const telegram = vi.mocked(sendTelegramMessage).mock.calls.map((c) => String(c[1]));
    expect(telegram.some((m) => m.includes("Substitutions pour le 2026-07-21 :"))).toBe(true);
    expect(telegram.some((m) => m.includes("rôles inversés : hugo joueur principal (pas de token pour Stefy)"))).toBe(true);
    expect(telegram.some((m) => m.includes("Joker utilisé"))).toBe(false);
    const whatsapp = vi.mocked(sendMessage).mock.calls.map((c) => String(c[2])).join("\n");
    expect(whatsapp).not.toMatch(/Stéphanie|Durand/);
  });

  it("annonce partielle : une ligne pour les joueurs sans token, sans id brut", async () => {
    stefyHasNoToken();

    await createAnnounceNode(deps())(tokenState());

    const toPlayers = vi.mocked(sendMessage).mock.calls.filter((c) => c[1] === "group@test").map((c) => String(c[2]));
    const announce = toPlayers.find((m) => m.includes("Court 4"));
    const line = "⚠️ Stefy doit se connecter une fois sur resa-squash.";
    expect(announce).toContain(line);
    expect(announce!.split(line)).toHaveLength(2);
    expect(announce).not.toContain("stefy");
  });

  describe("échec total", () => {
    const refusedLine = (sessionId: string, userId: string, partnerId: string, slotTime: string, court: number) => ({
      sessionId, court, userId, partnerId, slotTime, slotEndTime: "21H00", startDate: "2026-07-21T18:45:00+02:00",
    });
    const totalFailureState = (): PipelineStateType => ({
      ...tokenState(),
      confirmedPlayerIdsByTime: { "18H45": ["stefy", "seb", "amadigi", "vincent", "stephane"] },
      bookingPlanGroups: [
        group({
          plan: {
            ...group().plan,
            proposedBookings: [
              refusedLine("t1", "stefy", "vincent", "18H45", 4),
              refusedLine("t2", "seb", "vincent", "19H30", 3),
              refusedLine("t3", "amadigi", "vincent", "20H15", 2),
              refusedLine("t4", "amadigi", "stephane", "20H15", 1),
            ],
          },
        }),
      ],
    });
    const totalFailureMessageSent = (): string[] =>
      vi.mocked(sendMessage).mock.calls.filter((c) => c[1] === "group@test").map((c) => String(c[2]));

    it("échec du 15/12 : 4 refus, 3 joueurs", async () => {
      vi.mocked(reserveSlot).mockImplementation(async () => {
        throw noToken();
      });
      vi.mocked(listGroupMembers).mockResolvedValue({
        members: [
          { user_id: "stefy", first_name: "Stéphanie", last_name: "Durand", nickname: "Stefy" },
          { user_id: "seb", first_name: "Sébastien", last_name: "Martin", nickname: "Seb" },
          { user_id: "amadigi", first_name: "Amadi", last_name: "Gi", nickname: "Amadigi" },
        ],
      } as never);

      await expect(createAnnounceNode(deps())(totalFailureState())).rejects.toBeDefined();

      expect(totalFailureMessageSent()).toContain(
        "⚠️ Échec de la réservation du 2026-07-21 : aucun court n'a été réservé. Contactez l'organisateur.\n\n⚠️ Stefy, Seb, Amadigi doivent se connecter une fois sur resa-squash.",
      );
    });

    it("annuaire partiel : le message ne cite que les pseudos résolus, jamais un id", async () => {
      vi.mocked(reserveSlot).mockImplementation(async () => {
        throw noToken();
      });
      // Stefy est connue, Seb et Amadigi non : seul son pseudo est cité.

      await expect(createAnnounceNode(deps())(totalFailureState())).rejects.toBeDefined();

      const sent = totalFailureMessageSent().join("\n");
      expect(sent).toContain("\n\n⚠️ Stefy doit se connecter une fois sur resa-squash.");
      expect(sent).not.toMatch(/seb|amadigi/);
    });

    it("annuaire indisponible : message générique", async () => {
      vi.mocked(reserveSlot).mockImplementation(async () => {
        throw noToken();
      });
      vi.mocked(listGroupMembers).mockRejectedValue(new Error("annuaire HS"));
      vi.mocked(listMyFavorites).mockRejectedValue(new Error("annuaire HS"));
      vi.mocked(listMyGroups).mockRejectedValue(new Error("annuaire HS"));

      await expect(createAnnounceNode(deps())(totalFailureState())).rejects.toBeDefined();

      expect(totalFailureMessageSent()).toContain(
        "⚠️ Échec de la réservation du 2026-07-21 : aucun court n'a été réservé. Contactez l'organisateur.",
      );
    });
  });
});
