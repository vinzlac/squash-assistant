import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "@langchain/langgraph";
import type { JobRun } from "@squash-assistant/db/schema";
import type { BookingRule } from "../config.js";
import type { PipelineGraph } from "../graph/buildGraph.js";
import { resumeAfterPlanInterrupt } from "./scheduler.js";

vi.mock("../jobRuns.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../jobRuns.js")>();
  return {
    ...actual,
    findActiveJobRunForDate: vi.fn(),
    markNextDayReminderSent: vi.fn(async () => {}),
    getJobRunById: vi.fn(),
    claimStartReminder: vi.fn(async () => true),
    releaseStartReminder: vi.fn(async () => {}),
    listJobRunsWithPinnedRecap: vi.fn(async () => []),
    setJobRunRecapInfo: vi.fn(async () => {}),
  };
});
vi.mock("../bookingRules.js", () => ({
  loadBookingRules: vi.fn(async () => []),
  getBookingRuleById: vi.fn(),
}));
vi.mock("../mcp/huddleBot.js", () => ({ sendMessage: vi.fn(async () => {}), unpinMessage: vi.fn(async () => {}), getResponses: vi.fn() }));
vi.mock("../mcp/resaSquash.js", () => ({
  listGroupMembers: vi.fn(async () => ({ members: [] })),
  lookupPlayerByPhone: vi.fn(),
}));
vi.mock("../roster/rosterStore.js", () => ({
  mergeRosterIdentities: vi.fn(async () => {}),
  listPollVoteEvents: vi.fn(async () => []),
}));
vi.mock("../roster/finalRoster.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../roster/finalRoster.js")>();
  return { ...actual, computeLiveRosters: vi.fn(actual.computeLiveRosters) };
});
vi.mock("../graph/bookingQr.js", () => ({
  sendQrCodesWithRetry: vi.fn(async () => {}),
}));
vi.mock("../telegram/telegram.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../telegram/telegram.js")>();
  return { ...actual, sendTelegramMessage: vi.fn(async () => {}), waitForGoConfirmation: vi.fn(async () => true) };
});

import {
  claimStartReminder,
  findActiveJobRunForDate,
  getJobRunById,
  listJobRunsWithPinnedRecap,
  markNextDayReminderSent,
  releaseStartReminder,
  setJobRunRecapInfo,
} from "../jobRuns.js";
import { loadBookingRules } from "../bookingRules.js";
import { getResponses, sendMessage, unpinMessage } from "../mcp/huddleBot.js";
import { listGroupMembers, lookupPlayerByPhone } from "../mcp/resaSquash.js";
import { sendQrCodesWithRetry } from "../graph/bookingQr.js";
import { listPollVoteEvents, mergeRosterIdentities } from "../roster/rosterStore.js";
import { computeLiveRosters } from "../roster/finalRoster.js";
import { sendTelegramMessage, waitForGoConfirmation } from "../telegram/telegram.js";
import {
  __resetRecapUnpinLogForTests,
  __resetStartReminderLogForTests,
  triggerBookingConfirmation,
  triggerRecapUnpins,
  triggerRecomputePlan,
  triggerRetry,
  triggerSendPoll,
  triggerStartReminders,
} from "./scheduler.js";
import { START_REMINDER_SINCE, startReminderOffsetMinutes } from "./startReminder.js";

/** Le jour du match des jobs de test (2026-08-11) : seul jour où les QR partent. */
function onMatchDay(): void {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-11T08:30:00Z") });
}
afterEach(() => {
  vi.useRealTimers();
});

function rule(overrides: Partial<BookingRule> = {}): BookingRule {
  return {
    id: "test-rule",
    name: null,
    enabled: true,
    whatsappGroupJid: "g@test",
    resaSquashGroupId: "resa-1",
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
    maxPlayersPerCourt: 3,
    maxReservationsPerPlayer: 2,
    priorityBookers: [],
    preferMinPlayersPerCourt: true,
    courtPriority: [4, 3, 2, 1],
    availabilityWindowHours: 3,
    description: null,
    substituteBookers: [],
    maxDailyReservationsPerPlayer: 2,
  jokerBookerId: null,
    unexpectedPlayersMargin: 0,
    reservationNotifyWhatsappGroupJid: null,
    confirmationNotifyWhatsappGroupJid: null,
    cronJitterWindowMinutes: 60,
    requireTelegramGoForAutoJobs: true,
    nextDayReminderEnabled: false,
    pinMessagesEnabled: false,
    startReminderEnabled: false,
    startReminderMinutesBefore: 120,
    ...overrides,
  };
}

function job(overrides: Partial<JobRun> = {}): JobRun {
  return {
    id: "job-1",
    bookingRuleId: "test-rule",
    targetDate: "2026-08-11",
    pollRequestId: null,
    pollMsgId: null,
    announceMsgId: null,
    announceJid: null,
    cancelledAt: null,
    createdAt: new Date(),
    candidateStartTimes: null,
    ruleSnapshot: null,
    auto: true,
    nextDayReminderSentAt: null,
    startReminderSentAt: null,
    qrPending: null,
    pollClosedAt: null,
    recapMsgId: null,
    recapJid: null,
    rosterPhoto: null,
    rosterIdentities: null,
    rosterPlanSnapshot: null,
    rosterFinal: null,
    rosterMsgId: null,
    rosterJid: null,
    rosterSentAt: null,
    rosterFingerprint: null,
    rosterPinnedAt: null,
    rosterOrphan: null,
    rosterClaimedAt: null,
    rosterStoppedAt: null,
    pollUnpinnedAt: null,
    cancelReason: null,
    clubClosureId: null,
    ...overrides,
  };
}

describe("resumeAfterPlanInterrupt", () => {
  it("job auto + requireTelegramGoForAutoJobs=false → go-real sans polling", async () => {
    const invoke = vi.fn().mockResolvedValue({});
    const graph = { invoke } as unknown as PipelineGraph;
    const telegram = { botToken: "t", chatId: "c" };
    const config = { configurable: { thread_id: "test:job-1" } };
    vi.mocked(getJobRunById).mockResolvedValue(job());

    await resumeAfterPlanInterrupt(rule({ requireTelegramGoForAutoJobs: false }), job(), graph, telegram, config, {} as never);

    expect(invoke).toHaveBeenCalledWith(new Command({ resume: "go-real" }), config);
  });

  it("chemin rapide (sans go) mais job annulé entre-temps → ne reprend pas le graphe et logue", async () => {
    const invoke = vi.fn();
    const graph = { invoke } as unknown as PipelineGraph;
    const telegram = { botToken: "t", chatId: "c" };
    const config = { configurable: { thread_id: "test:job-1" } };
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(getJobRunById).mockResolvedValue(
      job({ cancelledAt: new Date("2026-09-12T10:00:00Z"), cancelReason: "PUC fermé : tournoi" }),
    );

    await resumeAfterPlanInterrupt(rule({ requireTelegramGoForAutoJobs: false }), job(), graph, telegram, config, {} as never);

    expect(invoke).not.toHaveBeenCalled();
    expect(sendTelegramMessage).toHaveBeenCalledWith(telegram, '[test-rule] "go" ignoré — job du 2026-08-11 annulé (PUC fermé : tournoi).');
  });

  it("relecture du job en échec (DB) → fail closed : ne reprend pas le graphe et alerte Telegram", async () => {
    const invoke = vi.fn();
    const graph = { invoke } as unknown as PipelineGraph;
    const telegram = { botToken: "t", chatId: "c" };
    const config = { configurable: { thread_id: "test:job-1" } };
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(getJobRunById).mockRejectedValue(new Error("connection refused"));

    await resumeAfterPlanInterrupt(rule({ requireTelegramGoForAutoJobs: false }), job(), graph, telegram, config, {} as never);

    expect(invoke).not.toHaveBeenCalled();
    expect(sendTelegramMessage).toHaveBeenCalledWith(
      telegram,
      '[test-rule] Relecture du job du 2026-08-11 impossible avant reprise (connection refused) — reprise refusée par sécurité, relancer à la main depuis l\'UI.',
    );
  });

  it("« go » Telegram reçu après annulation du job → ne reprend pas le graphe et logue", async () => {
    const invoke = vi.fn();
    const graph = { invoke } as unknown as PipelineGraph;
    const telegram = { botToken: "t", chatId: "c" };
    const config = { configurable: { thread_id: "test:job-1" } };
    vi.mocked(waitForGoConfirmation).mockResolvedValue(true);
    vi.mocked(getJobRunById).mockResolvedValue(
      job({ cancelledAt: new Date("2026-09-12T10:00:00Z"), cancelReason: "PUC fermé : tournoi" }),
    );

    await resumeAfterPlanInterrupt(rule({ requireTelegramGoForAutoJobs: true }), job(), graph, telegram, config, {} as never);
    await vi.waitFor(() => expect(sendTelegramMessage).toHaveBeenCalledWith(telegram, expect.stringContaining("\"go\" ignoré")));

    expect(invoke).not.toHaveBeenCalled();
    expect(sendTelegramMessage).toHaveBeenCalledWith(telegram, '[test-rule] "go" ignoré — job du 2026-08-11 annulé (PUC fermé : tournoi).');
  });

  it("« go » Telegram sur un job toujours actif → reprend le graphe", async () => {
    const invoke = vi.fn().mockResolvedValue({});
    const graph = { invoke } as unknown as PipelineGraph;
    const telegram = { botToken: "t", chatId: "c" };
    const config = { configurable: { thread_id: "test:job-1" } };
    vi.mocked(waitForGoConfirmation).mockResolvedValue(true);
    vi.mocked(getJobRunById).mockResolvedValue(job());

    await resumeAfterPlanInterrupt(rule({ requireTelegramGoForAutoJobs: true }), job(), graph, telegram, config, {} as never);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());

    expect(invoke).toHaveBeenCalledWith(new Command({ resume: "go-real" }), config);
  });
});


const ROSTER_FINAL_STUB = {
  base: { tPlan: "2026-08-10T10:00:00Z", state: {}, integratedEventIds: [] },
  hours: [],
  realBooking: true,
  title: "t",
  courtsBlock: "c",
  failuresNote: "",
  capacityNote: "",
} as unknown as NonNullable<JobRun["rosterFinal"]>;

/** Roster vivant : Hugo2 inscrit à 18H45 (Henry désisté, absent des places). */
function liveRostersWithHugo2() {
  const seat = (key: string | null) => ({ key, replaces: null, freedBy: null, freedSeq: null });
  return {
    text: "roster",
    phase: "final" as const,
    rosters: [{ time: "18H45", capacity: 2, slots: [seat("tel:+33600000001"), seat(null)], waiting: [] }],
    identities: { "tel:+33600000001": { userId: null, name: "Hugo2" } },
  };
}

describe("triggerBookingConfirmation", () => {
  const huddleBot = { client: {} as never, close: async () => {} };
  const resaSquash = { client: {} as never, close: async () => {} };
  const telegram = { botToken: "t", chatId: "c" };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-11T22:10:00Z")); // 2026-08-12 00h10 Paris → hier = 2026-08-11
    vi.mocked(findActiveJobRunForDate).mockReset();
    vi.mocked(markNextDayReminderSent).mockReset().mockResolvedValue(undefined);
    vi.mocked(sendMessage).mockReset().mockResolvedValue({});
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(listGroupMembers).mockReset().mockResolvedValue({ members: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ne fait rien si aucun job actif pour la date cible", async () => {
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(undefined);
    const graph = { getState: vi.fn() } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(sendMessage).not.toHaveBeenCalled();
    expect(markNextDayReminderSent).not.toHaveBeenCalled();
  });

  it("cherche le job via le décalage de la décision, pas celui stocké pour la confirmation", async () => {
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(undefined);
    const graph = { getState: vi.fn() } as unknown as PipelineGraph;

    await triggerBookingConfirmation(
      rule({ confirmationDaysBefore: 0, decisionDaysBefore: 5 }),
      graph,
      telegram,
      {} as never,
      huddleBot,
      resaSquash,
    );

    // 2026-08-12 Paris + 5 jours (décision), pas + 0 (ancien ancrage sur la date cible).
    expect(findActiveJobRunForDate).toHaveBeenCalledWith(expect.anything(), "test-rule", "2026-08-17");
  });

  it("ne fait rien si le rappel a déjà été envoyé pour ce job", async () => {
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(
      job({ nextDayReminderSentAt: new Date("2026-08-11T00:05:00Z") }),
    );
    const graph = { getState: vi.fn() } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(sendMessage).not.toHaveBeenCalled();
    expect(markNextDayReminderSent).not.toHaveBeenCalled();
  });

  it("ne fait rien si le job n'est pas dans l'état finished-announced", async () => {
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(job());
    const graph = {
      getState: vi.fn().mockResolvedValue({ next: ["waitForGoConfirmation"], values: {} }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(sendMessage).not.toHaveBeenCalled();
    expect(markNextDayReminderSent).not.toHaveBeenCalled();
  });

  it("recalcule le message (résumé courts + votes résolus en noms) et marque le rappel comme envoyé", async () => {
    const activeJob = job();
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(activeJob);
    vi.mocked(listGroupMembers).mockResolvedValue({
      members: [
        {
          group_id: "resa-1",
          user_id: "vincent",
          licensee_id: "l1",
          added_at: "2026-01-01",
          role: "member",
          first_name: "Vincent",
          last_name: "Lacoste",
          nickname: "Vince",
        },
        {
          group_id: "resa-1",
          user_id: "stephane",
          licensee_id: "l2",
          added_at: "2026-01-01",
          role: "member",
          first_name: "Stéphane",
          last_name: "Martin",
        },
      ],
    });
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["vincent", "stephane"] },
          volunteerSubstituteIds: [],
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [
                  {
                    sessionId: "s1",
                    court: 4,
                    userId: "vincent",
                    partnerId: "stephane",
                    slotTime: "18H45",
                    slotEndTime: "19H30",
                  },
                ],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: false,
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(sendMessage).toHaveBeenCalledWith(
      huddleBot.client,
      "g@test",
      "✅ Confirmation — Réservation pour mardi\n\n" +
        "📅 2026-08-11\n\n" +
        "Court 4 : 18H45-19H30\n\n" +
        "Oui au sondage :\n" +
        "• 18H45 : Vince, Stéphane",
    );
    expect(markNextDayReminderSent).toHaveBeenCalledWith({}, activeJob.id);
  });

  it("confirmation avec roster : « Inscrits : », Hugo2 présent, Henry absent", async () => {
    const ruleCopy = rule({ candidateStartTimes: ["18H45"] });
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(job({ rosterFinal: ROSTER_FINAL_STUB, ruleSnapshot: ruleCopy as never }));
    vi.mocked(computeLiveRosters).mockResolvedValueOnce(liveRostersWithHugo2());
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["henry"] },
          bookingPlanGroups: [
            { startTime: "18H45", outOfWindowSessionIds: [], plan: { proposedBookings: [{ sessionId: "s1", court: 4, userId: "henry", slotTime: "18H45", slotEndTime: "19H30" }], warnings: [], meta: {} as never } },
          ],
          goConfirmed: true,
          dryRun: false,
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    const sent = String(vi.mocked(sendMessage).mock.calls[0]![2]);
    expect(sent).toContain("Inscrits :\n• 18H45 : Hugo2");
    expect(sent).not.toContain("Oui au sondage");
    expect(sent).not.toContain("henry");
    // règle prise par le job, pas la règle live (P2-12)
    expect(vi.mocked(computeLiveRosters).mock.calls.at(-1)![2]).toBe(ruleCopy);
  });

  it("sans roster : « Oui au sondage » inchangé, computeLiveRosters non appelé", async () => {
    vi.mocked(computeLiveRosters).mockClear();
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(job());
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: { pollRequestId: "poll-1", confirmedPlayerIdsByTime: { "18H45": ["vincent"] }, bookingPlanGroups: [{ startTime: "18H45", outOfWindowSessionIds: [], plan: { proposedBookings: [{ sessionId: "s1", court: 4, userId: "vincent", slotTime: "18H45", slotEndTime: "19H30" }], warnings: [], meta: {} as never } }], goConfirmed: true, dryRun: true },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(String(vi.mocked(sendMessage).mock.calls[0]![2])).toContain("Oui au sondage");
    expect(computeLiveRosters).not.toHaveBeenCalled();
  });

  it("échec du calcul du roster : console.error puis ancien bloc, le message part quand même", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(job({ rosterFinal: ROSTER_FINAL_STUB }));
    vi.mocked(computeLiveRosters).mockRejectedValueOnce(new Error("db down"));
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: { pollRequestId: "poll-1", confirmedPlayerIdsByTime: { "18H45": ["vincent"] }, bookingPlanGroups: [{ startTime: "18H45", outOfWindowSessionIds: [], plan: { proposedBookings: [{ sessionId: "s1", court: 4, userId: "vincent", slotTime: "18H45", slotEndTime: "19H30" }], warnings: [], meta: {} as never } }], goConfirmed: true, dryRun: true },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(errorSpy).toHaveBeenCalled();
    expect(String(vi.mocked(sendMessage).mock.calls[0]![2])).toContain("Oui au sondage");
    errorSpy.mockRestore();
  });

  it("envoie la confirmation au groupe de notification des réservations", async () => {
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(job());
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [
                  { sessionId: "s1", court: 4, userId: "vincent", slotTime: "18H45", slotEndTime: "19H30" },
                ],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: true,
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(
      rule({ confirmationNotifyWhatsappGroupJid: "notify@test" }),
      graph,
      telegram,
      {} as never,
      huddleBot,
      resaSquash,
    );

    expect(sendMessage).toHaveBeenCalledWith(huddleBot.client, "notify@test", expect.stringContaining("Oui au sondage"));
  });

  describe("destinataire de la confirmation (ADR-035)", () => {
    function announcedGraph(dryRun: boolean): PipelineGraph {
      return {
        getState: vi.fn().mockResolvedValue({
          next: [],
          values: {
            pollRequestId: "poll-1",
            confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
            volunteerSubstituteIds: [],
            bookingPlanGroups: [
              {
                startTime: "18H45",
                outOfWindowSessionIds: [],
                plan: {
                  proposedBookings: [
                    { sessionId: "s1", court: 4, userId: "vincent", slotTime: "18H45", slotEndTime: "19H30" },
                  ],
                  warnings: [],
                  meta: {} as never,
                },
              },
            ],
            goConfirmed: true,
            dryRun,
          },
        }),
      } as unknown as PipelineGraph;
    }

    it("annonce sur le groupe de test, confirmation à null → groupe du sondage", async () => {
      vi.mocked(sendMessage).mockClear();
      vi.mocked(findActiveJobRunForDate).mockResolvedValue(job());

      await triggerBookingConfirmation(
        rule({ reservationNotifyWhatsappGroupJid: "annonce-test@g.us", confirmationNotifyWhatsappGroupJid: null }),
        announcedGraph(true),
        telegram,
        {} as never,
        huddleBot,
        resaSquash,
      );

      expect(sendMessage).toHaveBeenCalledWith(huddleBot.client, "g@test", expect.stringContaining("Oui au sondage"));
      expect(sendMessage).not.toHaveBeenCalledWith(huddleBot.client, "annonce-test@g.us", expect.anything());
    });

    it("réservation réelle : message et QR vont au même groupe de confirmation", async () => {
      onMatchDay();
      vi.mocked(sendMessage).mockClear();
      vi.mocked(sendQrCodesWithRetry).mockClear();
      vi.mocked(findActiveJobRunForDate).mockResolvedValue(job());

      await triggerBookingConfirmation(
        rule({ reservationNotifyWhatsappGroupJid: "annonce-test@g.us", confirmationNotifyWhatsappGroupJid: "confirm@g.us" }),
        announcedGraph(false),
        telegram,
        {} as never,
        huddleBot,
        resaSquash,
      );

      expect(sendMessage).toHaveBeenCalledWith(huddleBot.client, "confirm@g.us", expect.stringContaining("Oui au sondage"));
      expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), expect.any(String), "confirm@g.us", expect.any(Array));
    });

    it("dry-run : aucun QR, message au groupe de confirmation", async () => {
      vi.mocked(sendMessage).mockClear();
      vi.mocked(sendQrCodesWithRetry).mockClear();
      vi.mocked(findActiveJobRunForDate).mockResolvedValue(job());

      await triggerBookingConfirmation(
        rule({ confirmationNotifyWhatsappGroupJid: "confirm@g.us" }),
        announcedGraph(true),
        telegram,
        {} as never,
        huddleBot,
        resaSquash,
      );

      expect(sendMessage).toHaveBeenCalledWith(huddleBot.client, "confirm@g.us", expect.any(String));
      expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
    });
  });

  it("rejoue les QR d’accès avec un lien neuf (celui de la veille a expiré)", async () => {
    onMatchDay();
    vi.mocked(sendQrCodesWithRetry).mockClear();
    const activeJob = job();
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(activeJob);
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
          volunteerSubstituteIds: [],
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: ["s2"],
              plan: {
                proposedBookings: [
                  { sessionId: "s1", court: 4, userId: "vincent", partnerId: "stephane", slotTime: "18H45", slotEndTime: "19H30" },
                  { sessionId: "s2", court: 1, userId: "vincent", partnerId: "stephane", slotTime: "18H45", slotEndTime: "19H30" },
                ],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: false,
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    // s2 est hors fenêtre : jamais réservé, donc pas de QR.
    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), expect.any(String), "g@test", [
      expect.objectContaining({ sessionId: "s1" }),
    ]);
  });

  it("réservation partielle : le rappel et les QR ignorent les lignes refusées (2026-09-09)", async () => {
    onMatchDay();
    vi.mocked(sendQrCodesWithRetry).mockClear();
    const activeJob = job();
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(activeJob);
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
          volunteerSubstituteIds: [],
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [
                  { sessionId: "s1", court: 4, userId: "vincent", partnerId: "stephane", slotTime: "18H45", slotEndTime: "19H30" },
                  { sessionId: "s2", court: 3, userId: "mustapha", partnerId: "stef", slotTime: "18H45", slotEndTime: "19H30" },
                ],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: false,
          announceMessage: "…",
          reservationFailures: [
            {
              sessionId: "s2",
              court: 3,
              slotTime: "18H45",
              slotEndTime: "19H30",
              userId: "mustapha",
              partnerId: "stef",
              reason: "PLAYER_BOOKING_LIMIT_REACHED",
              message: "crédits épuisés",
              rawError: "raw",
            },
          ],
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(sendMessage).toHaveBeenCalledWith(expect.anything(), "g@test", expect.stringContaining("Court 4 : 18H45-19H30"));
    expect(sendMessage).not.toHaveBeenCalledWith(expect.anything(), "g@test", expect.stringContaining("Court 3"));
    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), expect.any(String), "g@test", [
      expect.objectContaining({ sessionId: "s1" }),
    ]);
  });

  it("réservation réelle avant le jour du match : confirmation sans QR (TeamR ne les a pas encore)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-04T08:30:00Z") });
    vi.mocked(sendMessage).mockClear();
    vi.mocked(sendQrCodesWithRetry).mockClear();
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(job());
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [{ sessionId: "s1", court: 4, userId: "vincent", partnerId: "stephane", slotTime: "18H45", slotEndTime: "19H30" }],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: false,
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
  });

  it("ne rejoue pas de QR pour un job resté en dry-run", async () => {
    vi.mocked(sendQrCodesWithRetry).mockClear();
    const activeJob = job();
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(activeJob);
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
          volunteerSubstituteIds: [],
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [
                  { sessionId: "s1", court: 4, userId: "vincent", partnerId: "stephane", slotTime: "18H45", slotEndTime: "19H30" },
                ],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: true,
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
  });

  it("n'expose pas les prête-noms mobilisés par le plan dans le rappel du groupe", async () => {
    const activeJob = job();
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(activeJob);
    const graph = {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
          volunteerSubstituteIds: ["julie"],
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [
                  {
                    sessionId: "s1",
                    court: 4,
                    userId: "vincent",
                    partnerId: "julie",
                    slotTime: "18H45",
                    slotEndTime: "19H30",
                  },
                ],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: false,
        },
      }),
    } as unknown as PipelineGraph;

    await triggerBookingConfirmation(rule(), graph, telegram, {} as never, huddleBot, resaSquash);

    const sentMessage = vi.mocked(sendMessage).mock.calls[0]![2] as string;
    expect(sentMessage).not.toContain("Prête-nom");
    expect(sentMessage).not.toContain("julie");
  });
});

describe("triggerStartReminders", () => {
  const huddleBot = { client: {} as never, close: async () => {} };
  const resaSquash = { client: {} as never, close: async () => {} };
  const telegram = { botToken: "t", chatId: "c" };
  const JOB_ID = "job-rappel";
  const offset = startReminderOffsetMinutes(JOB_ID);
  // 2026-08-11 (mardi, UTC+2) ; premier créneau 18H45, délai 120 → envoi à 16h45 + offset Paris
  const atParis = (minutes: number) => new Date(Date.UTC(2026, 7, 10, 22, 0) + minutes * 60_000);
  const dueNow = atParis(18 * 60 + 45 - 120 + offset);

  function reminderRule(overrides: Partial<BookingRule> = {}): BookingRule {
    return rule({ startReminderEnabled: true, startReminderMinutesBefore: 120, confirmationNotifyWhatsappGroupJid: "confirm@g.us", ...overrides });
  }
  function reminderJob(overrides: Partial<JobRun> = {}): JobRun {
    return job({ id: JOB_ID, targetDate: "2026-08-11", createdAt: new Date(START_REMINDER_SINCE.getTime() + 1), ...overrides });
  }
  function announcedGraph(values: Record<string, unknown> = {}): PipelineGraph {
    return {
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "poll-1",
          bookingRule: reminderRule(),
          confirmedPlayerIdsByTime: { "18H45": ["vincent"] },
          bookingPlanGroups: [
            {
              startTime: "18H45",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [{ sessionId: "s1", court: 4, userId: "vincent", slotTime: "18H45", slotEndTime: "19H30" }],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
          goConfirmed: true,
          dryRun: false,
          reservationFailures: [],
          ...values,
        },
      }),
    } as unknown as PipelineGraph;
  }

  beforeEach(() => {
    __resetStartReminderLogForTests();
    vi.mocked(loadBookingRules).mockReset().mockResolvedValue([reminderRule()]);
    vi.mocked(findActiveJobRunForDate).mockReset().mockResolvedValue(reminderJob());
    vi.mocked(claimStartReminder).mockReset().mockResolvedValue(true);
    vi.mocked(releaseStartReminder).mockReset().mockResolvedValue(undefined);
    vi.mocked(sendMessage).mockReset().mockResolvedValue({});
    vi.mocked(sendQrCodesWithRetry).mockClear();
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(listGroupMembers).mockReset().mockResolvedValue({ members: [] });
  });

  it("nominal réel : réserve, envoie le rappel au groupe de confirmation, puis les QR, puis logue", async () => {
    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);

    expect(findActiveJobRunForDate).toHaveBeenCalledWith(expect.anything(), "test-rule", "2026-08-11");
    expect(claimStartReminder).toHaveBeenCalledWith({}, JOB_ID);
    expect(sendMessage).toHaveBeenCalledWith(huddleBot.client, "confirm@g.us", expect.stringMatching(/^⏰ Rappel — Squash aujourd'hui \(mardi\)/));
    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), expect.any(String), "confirm@g.us", expect.any(Array));
    expect(sendTelegramMessage).toHaveBeenCalledWith(telegram, "[test-rule] Rappel avant match envoyé pour le 2026-08-11 (WhatsApp confirm@g.us).");
  });

  it("rappel avant match avec roster : « Inscrits : », Hugo2 présent, Henry absent", async () => {
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(reminderJob({ rosterFinal: ROSTER_FINAL_STUB }));
    vi.mocked(computeLiveRosters).mockResolvedValueOnce(liveRostersWithHugo2());

    await triggerStartReminders(dueNow, announcedGraph({ confirmedPlayerIdsByTime: { "18H45": ["henry"] }, bookingRule: reminderRule({ candidateStartTimes: ["18H45"] }) }), telegram, {} as never, huddleBot, resaSquash);

    const text = String(vi.mocked(sendMessage).mock.calls[0]![2]);
    expect(text).toContain("Inscrits :\n• 18H45 : Hugo2");
    expect(text).not.toContain("Oui au sondage");
    expect(text).not.toContain("henry");
  });

  it("rappel : joueurs affichés par pseudo, jamais par nom de famille", async () => {
    vi.mocked(listGroupMembers).mockResolvedValue({
      members: [
        { group_id: "resa-1", user_id: "vincent", licensee_id: "l1", added_at: "2026-01-01", role: "member", first_name: "Vincent", last_name: "Lacoste", nickname: "Vince" },
      ],
    });

    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);

    const text = String(vi.mocked(sendMessage).mock.calls[0]![2]);
    expect(text).toContain("• 18H45 : Vince");
    expect(text).not.toContain("Lacoste");
  });

  it("avant l'heure d'envoi : ne réserve rien", async () => {
    await triggerStartReminders(atParis(12 * 60), announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    expect(claimStartReminder).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("tick après le premier créneau (pod resté arrêté) : aucun envoi tardif", async () => {
    await triggerStartReminders(atParis(18 * 60 + 50), announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    expect(claimStartReminder).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("deux ticks concurrents : un seul envoi (la réservation n'est obtenue qu'une fois)", async () => {
    vi.mocked(claimStartReminder).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await Promise.all([
      triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash),
      triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash),
    ]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("échec de sendMessage : libère la réservation, un seul log d'erreur sur deux ticks, puis envoi au tick suivant", async () => {
    vi.mocked(sendMessage).mockRejectedValueOnce(new Error("huddle down")).mockRejectedValueOnce(new Error("huddle down")).mockResolvedValue({});
    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    expect(releaseStartReminder).toHaveBeenCalledTimes(2);
    const errorLogs = vi.mocked(sendTelegramMessage).mock.calls.filter(([, text]) => String(text).includes("Rappel avant match non envoyé"));
    expect(errorLogs).toHaveLength(1);
    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();

    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    expect(sendQrCodesWithRetry).toHaveBeenCalledTimes(1);
  });

  it("échec de la libération après un échec d'envoi : log Telegram « rappel perdu » une fois, sans lever", async () => {
    vi.mocked(sendMessage).mockRejectedValue(new Error("huddle down"));
    vi.mocked(releaseStartReminder).mockRejectedValue(new Error("db down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash)).resolves.toBeUndefined();
    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    errorSpy.mockRestore();
    const logs = vi.mocked(sendTelegramMessage).mock.calls.filter(([, text]) => String(text).includes("Rappel avant match perdu"));
    expect(logs).toHaveLength(1);
    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
  });

  it("échec de construction du message avant l'envoi : la ligne n'est pas réservée (retry au tick suivant)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const malformed = announcedGraph({ bookingPlanGroups: [{}] });
    await triggerStartReminders(dueNow, malformed, telegram, {} as never, huddleBot, resaSquash);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("rappel avant match « test-rule » échec"), expect.anything());
    errorSpy.mockRestore();
    expect(claimStartReminder).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("dry-run vers le groupe du sondage : aucun envoi", async () => {
    vi.mocked(loadBookingRules).mockResolvedValue([reminderRule({ confirmationNotifyWhatsappGroupJid: null })]);
    await triggerStartReminders(dueNow, announcedGraph({ dryRun: true }), telegram, {} as never, huddleBot, resaSquash);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("dry-run vers un groupe de test : rappel dry-run, sans QR", async () => {
    await triggerStartReminders(dueNow, announcedGraph({ dryRun: true }), telegram, {} as never, huddleBot, resaSquash);
    expect(sendMessage).toHaveBeenCalledWith(huddleBot.client, "confirm@g.us", expect.stringMatching(/^⏰ Rappel \(dry-run — aucun court réservé\)/));
    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
  });

  it("job non annoncé le jour cible : un seul log Telegram sur plusieurs ticks, aucun envoi", async () => {
    const graph = { getState: vi.fn().mockResolvedValue({ next: ["waitForGoConfirmation"], values: { pollRequestId: "p" } }) } as unknown as PipelineGraph;
    await triggerStartReminders(atParis(1), graph, telegram, {} as never, huddleBot, resaSquash);
    await triggerStartReminders(atParis(2), graph, telegram, {} as never, huddleBot, resaSquash);
    const logs = vi.mocked(sendTelegramMessage).mock.calls.filter(([, text]) => String(text).includes("job non annoncé"));
    expect(logs).toHaveLength(1);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("job terminé sans annonce (rien à réserver) le jour cible : aucun log Telegram", async () => {
    const graph = { getState: vi.fn().mockResolvedValue({ next: [], values: { pollRequestId: "p", bookingPlanGroups: [] } }) } as unknown as PipelineGraph;
    await triggerStartReminders(atParis(1), graph, telegram, {} as never, huddleBot, resaSquash);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("règle éditée après le job : délai de la règle live, votes depuis le snapshot", async () => {
    // Live : délai 60 et candidateStartTimes sans 18H45 ; snapshot (état du graphe) : 18H45.
    vi.mocked(loadBookingRules).mockResolvedValue([reminderRule({ startReminderMinutesBefore: 60, candidateStartTimes: ["19H30"] })]);
    // À l'heure prévue pour 120 min, on est trop tôt pour 60 min → rien.
    await triggerStartReminders(dueNow, announcedGraph({ bookingRule: reminderRule({ candidateStartTimes: ["18H45"] }) }), telegram, {} as never, huddleBot, resaSquash);
    expect(sendMessage).not.toHaveBeenCalled();

    await triggerStartReminders(
      atParis(18 * 60 + 45 - 60 + offset),
      announcedGraph({ bookingRule: reminderRule({ candidateStartTimes: ["18H45"] }) }),
      telegram,
      {} as never,
      huddleBot,
      resaSquash,
    );
    expect(sendMessage).toHaveBeenCalledWith(huddleBot.client, "confirm@g.us", expect.stringContaining("• 18H45 : vincent"));
  });

  it("plusieurs jobs pour la date : seul le job actif (findActiveJobRunForDate) est traité", async () => {
    vi.mocked(findActiveJobRunForDate).mockResolvedValue(reminderJob({ id: JOB_ID }));
    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    expect(findActiveJobRunForDate).toHaveBeenCalledTimes(1);
    expect(claimStartReminder).toHaveBeenCalledTimes(1);
    expect(claimStartReminder).toHaveBeenCalledWith({}, JOB_ID);
  });

  it("règle sans rappel activé : ne cherche même pas de job", async () => {
    vi.mocked(loadBookingRules).mockResolvedValue([reminderRule({ startReminderEnabled: false })]);
    await triggerStartReminders(dueNow, announcedGraph(), telegram, {} as never, huddleBot, resaSquash);
    expect(findActiveJobRunForDate).not.toHaveBeenCalled();
  });
});

describe("triggerRecapUnpins (spec 2026-10-09 §2.3)", () => {
  const huddleBot = { client: {} as never, close: async () => {} };
  const telegram = { botToken: "t", chatId: "c" };
  const db = {} as never;
  // samedi 10 octobre 2026, Paris = UTC+2
  const atParis = (minutes: number) => new Date(Date.UTC(2026, 9, 9, 22, 0) + minutes * 60_000);
  const recapJob = (overrides: Partial<JobRun> = {}) =>
    job({ id: "job-recap", targetDate: "2026-10-10", recapMsgId: "recap-1", recapJid: "group@test", ...overrides });
  const announcedGraph = () =>
    ({
      getState: vi.fn().mockResolvedValue({
        next: [],
        values: {
          pollRequestId: "p",
          goConfirmed: true,
          bookingPlanGroups: [
            {
              startTime: "10H30",
              outOfWindowSessionIds: [],
              plan: {
                proposedBookings: [{ sessionId: "s1", court: 4, userId: "a", partnerId: "b", slotTime: "10H30", slotEndTime: "11H15" }],
                warnings: [],
                meta: {} as never,
              },
            },
          ],
        },
      }),
    }) as unknown as PipelineGraph;

  beforeEach(() => {
    __resetRecapUnpinLogForTests();
    vi.mocked(unpinMessage).mockReset().mockResolvedValue(undefined);
    vi.mocked(setJobRunRecapInfo).mockClear();
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(loadBookingRules).mockResolvedValue([rule({ enabled: false, startReminderEnabled: false })]);
  });

  it("jour du match, à l'heure du premier créneau : désépingle et oublie (règle et rappel désactivés)", async () => {
    vi.mocked(listJobRunsWithPinnedRecap).mockResolvedValue([recapJob()]);

    await triggerRecapUnpins(atParis(10 * 60 + 30), announcedGraph(), telegram, db, huddleBot);

    expect(listJobRunsWithPinnedRecap).toHaveBeenCalledWith(db, "2026-10-10");
    expect(unpinMessage).toHaveBeenCalledWith(huddleBot.client, "group@test", "recap-1");
    expect(setJobRunRecapInfo).toHaveBeenCalledWith(db, "job-recap", null);
  });

  it("avant le premier créneau : rien", async () => {
    vi.mocked(listJobRunsWithPinnedRecap).mockResolvedValue([recapJob()]);

    await triggerRecapUnpins(atParis(10 * 60 + 29), announcedGraph(), telegram, db, huddleBot);

    expect(unpinMessage).not.toHaveBeenCalled();
  });

  it("job non annoncé (aucun créneau réservé) : 23h59", async () => {
    vi.mocked(listJobRunsWithPinnedRecap).mockResolvedValue([recapJob()]);
    const graph = { getState: vi.fn().mockResolvedValue({ next: [], values: { pollRequestId: "p", bookingPlanGroups: [] } }) } as unknown as PipelineGraph;

    await triggerRecapUnpins(atParis(23 * 60 + 58), graph, telegram, db, huddleBot);
    expect(unpinMessage).not.toHaveBeenCalled();
    await triggerRecapUnpins(atParis(23 * 60 + 59), graph, telegram, db, huddleBot);
    expect(unpinMessage).toHaveBeenCalledTimes(1);
  });

  it("rattrapage : match passé, état LangGraph non lu", async () => {
    vi.mocked(listJobRunsWithPinnedRecap).mockResolvedValue([recapJob({ targetDate: "2026-10-03" })]);
    const graph = { getState: vi.fn() } as unknown as PipelineGraph;

    await triggerRecapUnpins(atParis(8 * 60), graph, telegram, db, huddleBot);

    expect(unpinMessage).toHaveBeenCalledWith(huddleBot.client, "group@test", "recap-1");
    expect(graph.getState).not.toHaveBeenCalled();
  });

  it("match passé depuis plus de 7 jours : recap_msg_id remis à null sans appeler huddle-bot", async () => {
    vi.mocked(listJobRunsWithPinnedRecap).mockResolvedValue([recapJob({ targetDate: "2026-10-02" })]);

    await triggerRecapUnpins(atParis(8 * 60), announcedGraph(), telegram, db, huddleBot);

    expect(unpinMessage).not.toHaveBeenCalled();
    expect(setJobRunRecapInfo).toHaveBeenCalledWith(db, "job-recap", null);
  });

  it("job annulé, match dans 5 jours : désépinglé tout de suite", async () => {
    vi.mocked(listJobRunsWithPinnedRecap).mockResolvedValue([recapJob({ targetDate: "2026-10-15", cancelledAt: new Date() })]);

    await triggerRecapUnpins(atParis(12 * 60), announcedGraph(), telegram, db, huddleBot);

    expect(unpinMessage).toHaveBeenCalled();
  });

  it("désépinglage en échec : recap_msg_id conservé, un seul Telegram sur deux ticks", async () => {
    vi.mocked(listJobRunsWithPinnedRecap).mockResolvedValue([recapJob({ targetDate: "2026-10-03" })]);
    vi.mocked(unpinMessage).mockRejectedValue(new Error("huddle down"));

    await triggerRecapUnpins(atParis(8 * 60), announcedGraph(), telegram, db, huddleBot);
    await triggerRecapUnpins(atParis(8 * 60 + 1), announcedGraph(), telegram, db, huddleBot);

    expect(setJobRunRecapInfo).not.toHaveBeenCalled();
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(sendTelegramMessage).toHaveBeenCalledWith(telegram, expect.stringContaining("Désépinglage du récap échoué : huddle down"));
  });
});

describe("triggerRecomputePlan — votants non identifiés (spec 2026-10-09 §3.3)", () => {
  const telegram = { botToken: "t", chatId: "c" };
  const resaSquash = { client: {} as never, close: async () => {} };
  const SUB = "Non, mais je peux prêter mon nom";
  const config = { configurable: { thread_id: "test-rule:job-1" } };

  function awaitingGoGraph(values: Record<string, unknown>) {
    return {
      getState: vi.fn().mockResolvedValue({
        next: ["waitForGoConfirmation"],
        values: {
          pollRequestId: "p",
          bookingPlanGroups: [],
          confirmedPlayerIdsByTime: { "10H30": ["u1"] },
          volunteerSubstituteIds: [],
          voterNames: { u1: "Hugo MERCIER" },
          ...values,
        },
      }),
      updateState: vi.fn(async () => ({})),
      invoke: vi.fn(async () => ({})),
    };
  }

  beforeEach(() => {
    vi.mocked(sendTelegramMessage).mockClear();
    vi.mocked(lookupPlayerByPhone).mockReset();
    vi.mocked(getResponses).mockClear();
  });

  it("recherche à nouveau par téléphone, met à jour l'état avant le recalcul, résumé Telegram, sans relire le sondage", async () => {
    vi.mocked(lookupPlayerByPhone).mockImplementation(async (_c, phone) =>
      phone === "+33663892186"
        ? { found: true, userId: "u-vince", firstName: "Vincent", lastName: "ALL", nickname: "Vince" }
        : phone === "+33600000009"
          ? { found: true, userId: "u-henry", firstName: "Henry", lastName: "DUPONT" }
          : { found: false },
    );
    const thomas = { name: "Thomas LECCIA", phone: "+33686870364", option: SUB };
    const graph = awaitingGoGraph({
      unresolvedVoters: [{ name: "Vince", phone: "+33663892186", option: SUB }, thomas, { name: "Henry", phone: "+33600000009", option: "10H30" }],
    });

    await triggerRecomputePlan(rule(), job(), graph as unknown as PipelineGraph, telegram, {} as never, resaSquash);

    expect(graph.updateState).toHaveBeenCalledWith(
      config,
      {
        confirmedPlayerIdsByTime: { "10H30": ["u1", "u-henry"] },
        volunteerSubstituteIds: ["u-vince"],
        unresolvedVoters: [thomas],
        voterNames: { u1: "Hugo MERCIER", "u-vince": "Vince", "u-henry": "Henry" },
      },
      "waitForPlanTrigger",
    );
    expect(vi.mocked(graph.updateState).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(graph.invoke).mock.invocationCallOrder[0]!);
    expect(sendTelegramMessage).toHaveBeenCalledWith(
      telegram,
      "[test-rule] Recalcul : Vince identifié (prête-nom), Henry identifié (10H30), Thomas LECCIA toujours inconnu",
    );
    expect(getResponses).not.toHaveBeenCalled();
  });

  it("R1-4 : identifié par Recalculer → reste identifié après le recalcul des votes", async () => {
    vi.mocked(mergeRosterIdentities).mockClear();
    vi.mocked(lookupPlayerByPhone).mockImplementation(async (_c, phone) =>
      phone === "+33600000009" ? { found: true, userId: "u-henry", firstName: "Henry", lastName: "DUPONT" } : { found: false },
    );
    const graph = awaitingGoGraph({});
    const db = {} as never;
    // Mode roster : les non-identifiés viennent du recalcul des votes (photo + identités), pas de l'état.
    const rosterJob = job({
      pollMsgId: "poll-msg",
      rosterPhoto: {
        capturedAt: "x",
        integratedEventIds: [],
        voters: [
          { key: "tel:+33600000009", phone: "+33600000009", waName: "Henry WA", option: "10H30", votedAt: 1 },
          { key: "tel:+33686870364", phone: "+33686870364", waName: "Thomas", option: "10H30", votedAt: 2 },
        ],
      },
      rosterIdentities: {
        "tel:+33600000009": { userId: null, name: "Henry WA" },
        "tel:+33686870364": { userId: null, name: "Thomas" },
      },
    });

    await triggerRecomputePlan(rule({ candidateStartTimes: ["10H30"] }), rosterJob, graph as unknown as PipelineGraph, telegram, db, resaSquash);

    // Override : écrase l'identité « non identifiée » mémorisée ; BookSlots (refreshVotes) la retrouve ensuite.
    expect(mergeRosterIdentities).toHaveBeenCalledWith(db, "job-1", { "tel:+33600000009": { userId: "u-henry", name: "Henry" } }, "override");
    expect(vi.mocked(mergeRosterIdentities).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(graph.updateState).mock.invocationCallOrder[0]!);
  });

  it("B1-3 : votant tardif dont la recherche a échoué au tick → identifié dès le premier « Recalculer »", async () => {
    vi.mocked(mergeRosterIdentities).mockClear();
    vi.mocked(lookupPlayerByPhone).mockImplementation(async (_c, phone) =>
      phone === "+33611111111" ? { found: true, userId: "u-lea", firstName: "Léa", lastName: "MARTIN" } : { found: false },
    );
    // Léa a voté après le plan : absente de l'état du dernier plan, mémorisée non identifiée par le tick.
    vi.mocked(listPollVoteEvents).mockResolvedValueOnce([
      {
        eventId: "e-lea",
        eventType: "poll_vote_creation",
        createdAt: new Date(3000),
        occurredAt: new Date(3000),
        actorPhone: "+33611111111",
        actorJid: "33611111111@s.whatsapp.net",
        actorName: "Léa",
        selectedOptions: ["10H30"],
        previousOptions: [],
      },
    ]);
    const graph = awaitingGoGraph({ unresolvedVoters: [] });
    const db = {} as never;
    const rosterJob = job({
      pollMsgId: "poll-msg",
      rosterPhoto: { capturedAt: "x", integratedEventIds: [], voters: [] },
      rosterIdentities: { "tel:+33611111111": { userId: null, name: "Léa" } },
    });

    await triggerRecomputePlan(rule({ candidateStartTimes: ["10H30"] }), rosterJob, graph as unknown as PipelineGraph, telegram, db, resaSquash);

    expect(lookupPlayerByPhone).toHaveBeenCalledTimes(1);
    expect(mergeRosterIdentities).toHaveBeenCalledWith(db, "job-1", { "tel:+33611111111": { userId: "u-lea", name: "Léa" } }, "override");
    expect(vi.mocked(mergeRosterIdentities).mock.invocationCallOrder.at(-1)).toBeLessThan(vi.mocked(graph.updateState).mock.invocationCallOrder[0]!);
    expect(sendTelegramMessage).toHaveBeenCalledWith(telegram, "[test-rule] Recalcul : Léa identifié (10H30)");
  });

  it("job legacy (sans photo) : aucune identité mémorisée", async () => {
    vi.mocked(mergeRosterIdentities).mockClear();
    vi.mocked(lookupPlayerByPhone).mockResolvedValue({ found: true, userId: "u-henry", firstName: "Henry" });
    const graph = awaitingGoGraph({ unresolvedVoters: [{ name: "Henry", phone: "+33600000009", option: "10H30" }] });

    await triggerRecomputePlan(rule(), job(), graph as unknown as PipelineGraph, telegram, {} as never, resaSquash);

    expect(mergeRosterIdentities).not.toHaveBeenCalled();
  });

  it("aucun votant non identifié : état inchangé, aucune recherche", async () => {
    const graph = awaitingGoGraph({});

    await triggerRecomputePlan(rule(), job(), graph as unknown as PipelineGraph, telegram, {} as never, resaSquash);

    expect(graph.updateState).toHaveBeenCalledWith(config, {}, "waitForPlanTrigger");
    expect(lookupPlayerByPhone).not.toHaveBeenCalled();
  });
});

describe("triggerRetry — attente du « go » seulement si le graphe attend le go", () => {
  const telegram = { botToken: "t", chatId: "c" };
  const config = { configurable: { thread_id: "test-rule:job-1" } };

  function retryGraph(nextAfterInvoke: string[]) {
    const values = { pollRequestId: "p", bookingPlanGroups: [] };
    return {
      getState: vi
        .fn()
        .mockResolvedValueOnce({ next: ["collectVotes"], values })
        .mockResolvedValue({ next: nextAfterInvoke, values }),
      invoke: vi.fn(async () => ({ __interrupt__: [{ value: "pause" }] })),
    };
  }

  beforeEach(() => {
    vi.mocked(getJobRunById).mockReset().mockResolvedValue(job());
    vi.mocked(waitForGoConfirmation).mockClear();
  });

  it("relance d'une collecte en erreur → job à « Calculer le plan », attente du go NON lancée", async () => {
    const graph = retryGraph(["waitForPlanTrigger"]);

    await triggerRetry(rule({ requireTelegramGoForAutoJobs: false }), job(), graph as unknown as PipelineGraph, telegram, {} as never);
    await new Promise((r) => setTimeout(r, 0));

    expect(graph.invoke).toHaveBeenCalledTimes(1);
    expect(graph.invoke).toHaveBeenCalledWith(null, config);
    expect(getJobRunById).not.toHaveBeenCalled();
    expect(waitForGoConfirmation).not.toHaveBeenCalled();
  });

  it("relance d'une étape qui aboutit en attente du go → attente du go lancée comme avant", async () => {
    const graph = retryGraph(["waitForGoConfirmation"]);

    await triggerRetry(rule({ requireTelegramGoForAutoJobs: false }), job(), graph as unknown as PipelineGraph, telegram, {} as never);
    await vi.waitFor(() => expect(graph.invoke).toHaveBeenCalledTimes(2));

    expect(graph.invoke).toHaveBeenLastCalledWith(new Command({ resume: "go-real" }), config);
  });
});

describe("triggerSendPoll — relance du cron (incident WhatsApp 2026-12-01)", () => {
  const telegram = { botToken: "t", chatId: "c" };

  function pollGraph(invoke: () => Promise<unknown>) {
    return { getState: vi.fn(async () => ({ next: [], values: {} })), invoke: vi.fn(invoke) };
  }

  beforeEach(() => {
    vi.mocked(sendTelegramMessage).mockClear();
  });

  it("reportErrors false : propage l'erreur sans message Telegram", async () => {
    const graph = pollGraph(async () => Promise.reject(new Error("Not connected")));

    await expect(
      triggerSendPoll(rule(), job(), graph as unknown as PipelineGraph, telegram, { reportErrors: false }),
    ).rejects.toThrow("Not connected");

    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it("par défaut (envoi manuel) : signale l'erreur sur Telegram", async () => {
    const graph = pollGraph(async () => Promise.reject(new Error("Not connected")));

    await expect(triggerSendPoll(rule(), job(), graph as unknown as PipelineGraph, telegram)).rejects.toThrow();

    expect(sendTelegramMessage).toHaveBeenCalledWith(telegram, expect.stringContaining("Erreur SendPoll"));
  });

  it("refuse un 2e envoi simultané pour le même job (relance + clic UI)", async () => {
    let release: () => void = () => {};
    const graph = pollGraph(() => new Promise<void>((resolve) => (release = resolve)));

    const first = triggerSendPoll(rule(), job(), graph as unknown as PipelineGraph, telegram);
    await vi.waitFor(() => expect(graph.invoke).toHaveBeenCalledTimes(1));
    await expect(triggerSendPoll(rule(), job(), graph as unknown as PipelineGraph, telegram)).rejects.toThrow(
      "déjà en cours",
    );
    release();
    await first;

    expect(graph.invoke).toHaveBeenCalledTimes(1);
  });
});
