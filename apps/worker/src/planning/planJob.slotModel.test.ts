import { describe, expect, it } from "vitest";
import { planJobBookings } from "./planJob.js";
import type { AvailableSlot } from "./courtAssignment.js";
import type { BookingRule } from "../config.js";
import type { BookingPlanGroup } from "../graph/state.js";
import { countUnbookedConfirmedPlayers } from "../graph/unbookedPlayers.js";
import { HOLDER_TOKEN_WARNING_MARK } from "./slotPlanner.js";

// ADR-039 : plan créneau par créneau, scénario réel du mardi 2026-11-10 (job 3c01d13f).
const VINZ = "vinz";
const MOUSS = "mouss";
const TER = "ter";
const TIN = "tin";
const SEB = "seb";
const JOKER = "joshua";

const VOTES = { "18H45": [VINZ, MOUSS, TER], "19H30": [TIN] };
const PREFS = {
  defaults: { defaultMinPlaySlots: 2, defaultMaxPlaySlots: 2 },
  overrides: new Map([
    [VINZ, { minSlots: 2, maxSlots: 3 }],
    [MOUSS, { minSlots: 2, maxSlots: 3 }],
  ]),
};

const TIMES: Array<[string, string]> = [
  ["18H45", "19H30"],
  ["19H30", "20H15"],
  ["20H15", "21H00"],
  ["21H00", "21H45"],
  ["21H45", "22H30"],
];

function allCourtsFree(): AvailableSlot[] {
  return [4, 3, 2, 1].flatMap((court) =>
    TIMES.map(([beginTime, endTime]) => ({ sessionId: `s-${court}-${beginTime}`, court, beginTime, endTime })),
  );
}

function rule(overrides: Partial<BookingRule> = {}): BookingRule {
  return {
    id: "squashacademie-mardi-v2",
    name: null,
    enabled: true,
    whatsappGroupJid: "group@test",
    resaSquashGroupId: "group-1",
    targetWeekday: 2,
    pollDaysBefore: 7,
    pollTime: "10:00",
    decisionDaysBefore: 5,
    decisionTime: "09:00",
    confirmationDaysBefore: 5,
    confirmationTime: "10:30",
    candidateStartTimes: ["18H45", "19H30"],
    maxCourtsPerSlot: 3,
    minPlayersPerCourt: 2,
    maxPlayersPerCourt: 3,
    maxReservationsPerPlayer: 2,
    priorityBookers: [VINZ],
    preferMinPlayersPerCourt: true,
    courtPriority: [4, 3, 2, 1],
    availabilityWindowHours: 3,
    description: null,
    substituteBookers: [],
    maxDailyReservationsPerPlayer: 2,
    unexpectedPlayersMargin: 0,
    reservationNotifyWhatsappGroupJid: null,
    confirmationNotifyWhatsappGroupJid: null,
    cronJitterWindowMinutes: 60,
    requireTelegramGoForAutoJobs: false,
    nextDayReminderEnabled: false,
    pinMessagesEnabled: false,
    startReminderEnabled: false,
    startReminderMinutesBefore: 60,
    jokerBookerId: null,
    ...overrides,
  };
}

function lines(groups: BookingPlanGroup[]) {
  return groups.flatMap((g) => g.plan.proposedBookings);
}

function courtSlots(groups: BookingPlanGroup[]): string[] {
  return lines(groups)
    .map((b) => `C${b.court} ${b.slotTime}`)
    .sort();
}

function namedLines(groups: BookingPlanGroup[]): string[] {
  return lines(groups)
    .map((b) => `${b.slotTime} C${b.court} ${b.userId}+${b.partnerId}`)
    .sort();
}

function namesCount(groups: BookingPlanGroup[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const b of lines(groups)) {
    for (const id of [b.userId, b.partnerId]) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Invariants TeamR : 2 noms distincts par ligne, un nom au plus une fois par créneau, plafond respecté. */
function expectValidNames(groups: BookingPlanGroup[], cap: number, uncapped: string[] = []) {
  const bySlot = new Map<string, string[]>();
  for (const b of lines(groups)) {
    expect(b.partnerId).toBeTruthy();
    expect(b.userId).not.toBe(b.partnerId);
    bySlot.set(b.slotTime, [...(bySlot.get(b.slotTime) ?? []), b.userId, b.partnerId!]);
  }
  for (const names of bySlot.values()) expect(new Set(names).size).toBe(names.length);
  for (const [id, n] of namesCount(groups)) if (!uncapped.includes(id)) expect(n).toBeLessThanOrEqual(cap);
}

describe("planJobBookings — plan créneau par créneau (ADR-039)", () => {
  it("prête-nom non réinscrit (fixe ou volontaire) : aucune ligne à son nom, même plan que sans prête-nom (2026-11-27)", () => {
    const blocked = new Set([SEB]);
    const fixed = planJobBookings(rule({ substituteBookers: [SEB] }), "2026-11-10", VOTES, [], allCourtsFree(), null, PREFS, blocked);
    const volunteer = planJobBookings(rule(), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, PREFS, blocked);

    for (const groups of [fixed, volunteer]) {
      expect(lines(groups).some((b) => b.userId === SEB || b.partnerId === SEB)).toBe(false);
      expect(courtSlots(groups)).toEqual(["C3 19H30", "C4 18H45", "C4 19H30", "C4 20H15"]);
    }
  });

  it("avec un prête-nom volontaire : court 4 de 18H45 à 21H00 et court 3 de 19H30 à 21H00", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, PREFS);

    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]);
    // Plan validé par l'organisateur le 2026-11-07, nom pour nom.
    expect(namedLines(groups)).toEqual([
      "18H45 C4 vinz+mouss",
      "19H30 C3 tin+seb",
      "19H30 C4 vinz+ter",
      "20H15 C3 tin+seb",
      "20H15 C4 mouss+ter",
    ]);
    expectValidNames(groups, 2);
    expect(namesCount(groups).get(SEB)).toBe(2);
    expect(namesCount(groups).has(JOKER)).toBe(false);
    // Le court 3 est ouvert pour Tin : il appartient à l'heure 19H30 (roster : Tin a un court).
    const at1930 = groups.find((g) => g.startTime === "19H30")!;
    expect(at1930.plan.proposedBookings.map((b) => b.court)).toEqual([3, 3]);
    expect(countUnbookedConfirmedPlayers(groups, VOTES)).toBe(0);
  });

  it("sans prête-nom ni joker : 4 lignes, le manque retombe sur 20H15, Tin joue", () => {
    const groups = planJobBookings(rule(), "2026-11-10", VOTES, [], allCourtsFree(), null, PREFS);

    expect(courtSlots(groups)).toEqual(["C3 19H30", "C4 18H45", "C4 19H30", "C4 20H15"]);
    expectValidNames(groups, 2);
    for (const id of [VINZ, MOUSS, TER, TIN]) expect(namesCount(groups).get(id)).toBe(2);
    expect(countUnbookedConfirmedPlayers(groups, VOTES)).toBe(0);
  });

  it("joker refusé (exclu au recalcul) : même plan que sans prête-nom ni joker", () => {
    const withJoker = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [], allCourtsFree(), null, PREFS);
    expect(namesCount(withJoker).get(JOKER)).toBe(2);
    expect(courtSlots(withJoker)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]);

    const replanned = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [], allCourtsFree(), null, {
      ...PREFS,
      excludedBookerIds: new Set([JOKER]),
    });
    expect(courtSlots(replanned)).toEqual(["C3 19H30", "C4 18H45", "C4 19H30", "C4 20H15"]);
    expect(namesCount(replanned).has(JOKER)).toBe(false);
    expect(countUnbookedConfirmedPlayers(replanned, VOTES)).toBe(0);
  });

  it("le joker n'est jamais titulaire d'une ligne", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [], allCourtsFree(), null, PREFS);
    expect(lines(groups).some((b) => b.userId === JOKER)).toBe(false);
  });

  it("aucun créneau ajouté une fois tous les minima atteints", () => {
    const groups = planJobBookings(rule(), "2026-11-10", { "18H45": [VINZ, MOUSS] }, [SEB], allCourtsFree(), null, PREFS);
    expect(courtSlots(groups)).toEqual(["C4 18H45", "C4 19H30"]);
  });

  it("un joueur n'est jamais placé avant son heure votée", () => {
    const groups = planJobBookings(rule(), "2026-11-10", { "18H45": [VINZ, MOUSS], "19H30": [TER, TIN] }, [], allCourtsFree(), null, PREFS);
    for (const b of lines(groups)) {
      if (b.slotTime === "18H45") expect([b.userId, b.partnerId].some((id) => id === TER || id === TIN)).toBe(false);
    }
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30"]);
  });

  it("fenêtre appliquée à chaque joueur : aucune ligne planifiée n'est hors fenêtre", () => {
    const oneCourt = allCourtsFree().filter((slot) => slot.court === 4);
    const groups = planJobBookings(
      rule({ availabilityWindowHours: 1 }),
      "2026-11-10",
      { "18H45": [VINZ, MOUSS], "19H30": [TIN] },
      [],
      oneCourt,
      null,
      PREFS,
    );
    expect(groups.every((g) => g.outOfWindowSessionIds.length === 0)).toBe(true);
    // Tin (19H30 + 1 h) ne joue pas au-delà de 20H15.
    for (const b of lines(groups)) if (b.userId === TIN || b.partnerId === TIN) expect(["19H30", "20H15"]).toContain(b.slotTime);
  });

  it("un créneau sans court libre est sauté, le suivant est utilisé", () => {
    const gap = allCourtsFree().filter((slot) => slot.court === 4 && slot.beginTime !== "19H30");
    const groups = planJobBookings(rule(), "2026-11-10", { "18H45": [VINZ, MOUSS] }, [], gap, null, PREFS);
    expect(courtSlots(groups)).toEqual(["C4 18H45", "C4 20H15"]);
  });

  it("un joker qui vote comme joueur est plafonné comme les autres", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", { "18H45": [VINZ, JOKER] }, [], allCourtsFree(), null, PREFS);
    expect(courtSlots(groups)).toEqual(["C4 18H45", "C4 19H30"]);
    expectValidNames(groups, 2);
  });
});


describe("planJobBookings — joueur seul à son heure (2026-12-08)", () => {
  const SOLO_VOTES = { "18H45": [TIN], "19H30": [VINZ, MOUSS, TER] };
  const at = (groups: BookingPlanGroup[], time: string) => lines(groups).filter((b) => b.slotTime === time);
  const names = (b: { userId: string; partnerId?: string }) => [b.userId, b.partnerId];

  it("avec un volontaire : court 4 à 18H45 au nom de Tin + Seb, puis 2 courts à 19H30 et 20H15", () => {
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(namedLines(groups)).toContain("18H45 C4 tin+seb");
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]);
    expect(Object.fromEntries(namesCount(groups))).toEqual({ tin: 2, vinz: 2, mouss: 2, ter: 2, seb: 2 });
    expectValidNames(groups, 2);
  });

  it("sans prête-nom ni joker : Tin + un votant de 19H30 à 18H45, un seul court à 20H15", () => {
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    const [solo] = at(groups, "18H45");
    expect(solo!.userId).toBe(TIN);
    expect([VINZ, MOUSS, TER]).toContain(solo!.partnerId);
    expect(at(groups, "19H30")).toHaveLength(2);
    expect(at(groups, "20H15")).toHaveLength(1);
    expectValidNames(groups, 2);
  });

  it("joker configuré, pas de prête-nom : le joker porte des lignes du groupe, jamais celle de 18H45", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    expect(at(groups, "18H45").flatMap(names)).not.toContain(JOKER);
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]);
    expect(at(groups, "20H15").flatMap(names)).toContain(JOKER);
    // Le joker peut porter 2 courts au même horaire : on ne vérifie ici que le plafond des autres noms.
    for (const [id, n] of namesCount(groups)) if (id !== JOKER) expect(n).toBeLessThanOrEqual(2);
  });

  it("seul votant de la journée avec un volontaire : 2 créneaux, pas plus", () => {
    const groups = planJobBookings(rule(), "2026-12-15", { "18H45": [TIN], "19H30": [] }, [SEB], allCourtsFree(), null, PREFS);
    expect(namedLines(groups)).toEqual(["18H45 C4 tin+seb", "19H30 C4 tin+seb"]);
    expect(groups.flatMap((g) => g.plan.warnings).join("\n")).not.toMatch(/min effectif non atteint/);
  });

  it("seul votant de la journée sans prête-nom : aucun court, même avec un joker", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-12-15", { "18H45": [TIN], "19H30": [] }, [], allCourtsFree(), null, PREFS);
    expect(lines(groups)).toEqual([]);
    expect(groups.flatMap((g) => g.plan.warnings).join("\n")).toMatch(/joueur seul/i);
  });

  it("heures éloignées : au plus 2 créneaux seul (son minimum), rien entre-temps", () => {
    const far = rule({ candidateStartTimes: ["18H45", "21H00"] });
    const groups = planJobBookings(far, "2026-12-15", { "18H45": [TIN], "21H00": [VINZ, MOUSS] }, [SEB], allCourtsFree(), null, PREFS);
    expect(at(groups, "18H45")).toHaveLength(1);
    expect(at(groups, "19H30")).toHaveLength(1);
    expect(at(groups, "20H15")).toHaveLength(0);
    expect(at(groups, "21H00").length).toBeGreaterThanOrEqual(1);
  });

  it("aucun court libre à 18H45 : créneau sauté, le groupe joue normalement ensuite", () => {
    const slots = allCourtsFree().filter((s) => s.beginTime !== "18H45");
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], slots, null, PREFS);
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 19H30", "C4 20H15"]);
  });

  it("trois heures, un votant chacune : seul le premier créneau est solo", () => {
    const three = rule({ candidateStartTimes: ["18H45", "19H30", "20H15"] });
    const groups = planJobBookings(three, "2026-12-15", { "18H45": [TIN], "19H30": [VINZ], "20H15": [MOUSS] }, [SEB], allCourtsFree(), null, PREFS);
    expect(at(groups, "18H45").flatMap(names).sort()).toEqual([SEB, TIN].sort());
    expect(at(groups, "19H30")).toHaveLength(1);
    expect(at(groups, "19H30").flatMap(names).sort()).toEqual([TIN, VINZ].sort());
  });

  it("la ligne du joueur seul est marquée solo, les autres non", () => {
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(lines(groups).filter((b) => b.solo).map((b) => b.slotTime)).toEqual(["18H45"]);
    expect(lines(groups).filter((b) => !b.solo).every((b) => !("solo" in b))).toBe(true);
  });

  it("remarque d'une ligne solo : prête-nom, ou joueur d'une autre heure", () => {
    const withSeb = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(withSeb.flatMap((g) => g.plan.warnings)).toContain("Court 4 (18H45) : joueur seul — réservation au nom du prête-nom seb.");
    const without = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    expect(without.flatMap((g) => g.plan.warnings).join("\n")).toMatch(/Court 4 \(18H45\) : joueur seul — réservation au nom de (vinz|mouss|ter), qui a voté une autre heure\./);
  });

  it("joueur seul sans court : remarque dédiée, plus de « 1/2 requis »", () => {
    const groups = planJobBookings(rule(), "2026-12-15", { "18H45": [TIN], "19H30": [] }, [], allCourtsFree(), null, PREFS);
    const warnings = groups.find((g) => g.startTime === "18H45")!.plan.warnings;
    expect(warnings).toContain("Joueur seul à 18H45 : aucun court réservé.");
    expect(warnings.join("\n")).not.toMatch(/requis\)/);
  });

  it("joueur de marge à l'heure du votant unique : ligne normale, pas solo", () => {
    const margin = rule({ unexpectedPlayersMargin: 1, substituteBookers: [SEB] });
    const groups = planJobBookings(margin, "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    expect(lines(groups).some((b) => b.solo)).toBe(false);
    expect(lines(groups).filter((b) => b.slotTime === "18H45")).toHaveLength(1);
  });

  it("1 + 1 sans prête-nom ni joker : le court d'entraînement coûte un créneau commun", () => {
    const groups = planJobBookings(rule(), "2026-12-15", { "18H45": [TIN], "19H30": [VINZ] }, [], allCourtsFree(), null, PREFS);
    expect(namedLines(groups)).toEqual(["18H45 C4 tin+vinz", "19H30 C4 vinz+tin"]);
    expect(at(groups, "20H15")).toHaveLength(0);
    const warnings = groups.flatMap((g) => g.plan.warnings);
    expect(warnings).toContain("tin : 45 min de jeu effectif sur 90 visées (min effectif non atteint, faute de courts ou de noms pour réserver).");
    expect(warnings).toContain("vinz : 45 min de jeu effectif sur 90 visées (min effectif non atteint, faute de courts ou de noms pour réserver).");
  });

  it("heures à 90 min d'écart avec un volontaire : le groupe perd un court", () => {
    const far = rule({ candidateStartTimes: ["18H45", "20H15"] });
    const groups = planJobBookings(far, "2026-12-15", { "18H45": [TIN], "20H15": [VINZ, MOUSS, TER] }, [SEB], allCourtsFree(), null, PREFS);
    expect(namedLines(groups)).toEqual([
      "18H45 C4 tin+seb",
      "19H30 C4 tin+vinz",
      "20H15 C3 ter+seb",
      "20H15 C4 vinz+mouss",
      "21H00 C4 mouss+ter",
    ]);
    expect(lines(groups).filter((b) => b.solo).map((b) => b.slotTime)).toEqual(["18H45", "19H30"]);
    expect(Object.fromEntries(namesCount(groups))).toEqual({ tin: 2, vinz: 2, mouss: 2, ter: 2, seb: 2 });
  });

  it("prête-nom non réinscrit ignoré sur la ligne solo", () => {
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], allCourtsFree(), null, PREFS, new Set([SEB]));
    const [solo] = at(groups, "18H45");
    expect(solo!.userId).toBe(TIN);
    expect([VINZ, MOUSS, TER]).toContain(solo!.partnerId);
    expect(lines(groups).flatMap(names)).not.toContain(SEB);
  });
});

describe("planJobBookings — liste des tokens (2026-12-16)", () => {
  it("liste null : plan identique à sans option", () => {
    const withNull = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: null });
    const without = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(namedLines(withNull)).toEqual(namedLines(without));
  });

  const HOLDERS = new Set(["api-user", MOUSS]);
  const TOKEN_NOTE = "aucun joueur du court n'a de token TeamR";
  const allWarnings = (groups: BookingPlanGroup[]) => groups.flatMap((g) => g.plan.warnings);
  const d4Warnings = (groups: BookingPlanGroup[]) => allWarnings(groups).filter((w) => w.startsWith(HOLDER_TOKEN_WARNING_MARK));
  const lineNotes = (groups: BookingPlanGroup[]) => allWarnings(groups).filter((w) => !w.startsWith(HOLDER_TOKEN_WARNING_MARK));
  const D4_TAIL = " : il doit se connecter une fois sur resa-squash avant la réservation.";

  it("liste connue : mêmes courts que sans liste", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: HOLDERS });
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]);
  });

  it("orientation sur le plan validé", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: HOLDERS });
    // Contrainte infaisable à 19H30 (deux courts pour un seul porteur) : repli, puis noms d'ADR-039 orientés.
    expect(namedLines(groups)).toEqual([
      "18H45 C4 mouss+vinz",
      "19H30 C3 tin+seb",
      "19H30 C4 vinz+ter",
      "20H15 C3 tin+seb",
      "20H15 C4 mouss+ter",
    ]);
  });

  it("avertissements D4 calculés sur le plan final", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: HOLDERS });
    const warnings = d4Warnings(groups).sort();
    expect(warnings).toEqual([
      `${HOLDER_TOKEN_WARNING_MARK}tin n'a pas de token TeamR (lignes de 19H30, 20H15)${D4_TAIL}`,
      `${HOLDER_TOKEN_WARNING_MARK}vinz n'a pas de token TeamR (lignes de 19H30)${D4_TAIL}`,
    ]);
    for (const w of warnings) {
      const [, id, hours] = /^.*?TeamR : (\S+) n'a pas de token TeamR \(lignes de ([^)]*)\)/.exec(w)!;
      const own = lines(groups).filter((b) => b.userId === id).map((b) => b.slotTime);
      expect(hours!.split(", ")).toEqual(own);
    }
  });

  it("lignes D4 hors lot à risque", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: HOLDERS });
    const allowed = ["sessionId", "userId", "partnerId", "startDate", "court", "slotTime", "slotEndTime", "groupId"];
    for (const b of lines(groups)) expect(Object.keys(b).filter((k) => !allowed.includes(k))).toEqual([]);
  });

  it("prête-nom choisi pour son token : motif « pas de token », pas « plafond »", () => {
    const votes = { "18H45": [VINZ, MOUSS] };
    const constrained = planJobBookings(rule(), "2026-11-10", votes, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: new Set(["api-user", SEB]) });
    const sebLine = lines(constrained).find((b) => b.userId === SEB || b.partnerId === SEB)!;
    expect(sebLine.slotTime).toBe("18H45");
    const notes = lineNotes(constrained);
    expect(notes).toContain(`Court ${sebLine.court} (18H45) : ${TOKEN_NOTE} — réservation au nom du prête-nom seb.`);
    expect(notes.some((w) => w.includes("plafond"))).toBe(false);

    const unknown = planJobBookings(rule(), "2026-11-10", votes, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: null });
    expect(lines(unknown).some((b) => b.userId === SEB || b.partnerId === SEB)).toBe(false);
    expect(allWarnings(unknown).some((w) => w.includes("token"))).toBe(false);
  });

  it("scénario du 2026-11-10 : notes de prête-nom inchangées (plan terminé en repli)", () => {
    const withList = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: HOLDERS });
    const without = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(lineNotes(withList).filter((w) => w.includes("prête-nom"))).toEqual(lineNotes(without).filter((w) => w.includes("prête-nom")));
    expect(allWarnings(withList).some((w) => w.includes(TOKEN_NOTE))).toBe(false);
  });

  it("repli à budget fini (D9) : prête-nom choisi pour son token, motif « pas de token »", () => {
    // 2 courts par créneau, un seul porteur (seb) : D2 infaisable, repli au budget 1. Les joueurs du
    // court ont encore des crédits : seb est nommé pour son token, pas faute de crédits.
    const votes = { "18H45": [VINZ, MOUSS, TER, TIN] };
    const groups = planJobBookings(rule(), "2026-11-10", votes, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: new Set([SEB]) });
    const unknown = planJobBookings(rule(), "2026-11-10", votes, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: null });
    expect(lines(unknown).some((b) => b.userId === SEB || b.partnerId === SEB)).toBe(false);
    const sebNotes = lineNotes(groups).filter((w) => w.includes("réservation au nom du prête-nom seb"));
    expect(sebNotes.length).toBeGreaterThan(0);
    for (const w of sebNotes) {
      expect(w).toContain(TOKEN_NOTE);
      expect(w).not.toContain("plafond");
    }
  });

  it("votant exclu d'office au recalcul : aucun crédit libre, motif « plafond »", () => {
    // vinz exclu (quota TeamR épuisé, ADR-039 point 6) : 0 crédit au recalcul, même s'il n'a aucune ligne.
    const P3 = { defaults: { defaultMinPlaySlots: 3, defaultMaxPlaySlots: 3 }, overrides: new Map() };
    const votes = { "18H45": [VINZ, MOUSS] };
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", votes, [SEB], allCourtsFree(), null, {
      ...P3,
      excludedBookerIds: new Set([VINZ]),
      bookableHolderIds: new Set([SEB]),
    });
    expect(lines(groups).some((b) => b.userId === VINZ || b.partnerId === VINZ)).toBe(false);
    const sebNotes = lineNotes(groups).filter((w) => w.includes("réservation au nom du prête-nom seb"));
    expect(sebNotes.length).toBeGreaterThan(0);
    for (const w of sebNotes) {
      expect(w).toContain("plafond 2 résas/jour");
      expect(w).not.toContain(TOKEN_NOTE);
    }
  });

  describe("plafond atteint, plan non contraint de bout en bout (I-2)", () => {
    const P3 = { defaults: { defaultMinPlaySlots: 3, defaultMaxPlaySlots: 3 }, overrides: new Map() };
    const votes = { "18H45": [VINZ, MOUSS] };

    it("joker dans la liste, plafond atteint : motif « plafond », pas « token »", () => {
      const withList = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", votes, [], allCourtsFree(), null, { ...P3, bookableHolderIds: new Set(["api-user", JOKER]) });
      const unknown = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", votes, [], allCourtsFree(), null, { ...P3, bookableHolderIds: null });
      const notes = lineNotes(withList);
      expect(notes.some((w) => w.includes("réservation au nom du joker joshua") && w.includes("plafond 2 résas/jour"))).toBe(true);
      expect(notes.some((w) => w.includes(TOKEN_NOTE))).toBe(false);
      expect(notes).toEqual(lineNotes(unknown));
    });

    it("prête-nom avec token nommé après le repli : motif « plafond »", () => {
      const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", votes, [SEB], allCourtsFree(), null, { ...P3, bookableHolderIds: new Set(["api-user", SEB]) });
      expect(namedLines(groups)).toEqual(["18H45 C4 vinz+mouss", "19H30 C4 seb+vinz", "20H15 C4 seb+mouss"]);
      const sebNotes = lineNotes(groups).filter((w) => w.includes("réservation au nom du prête-nom seb"));
      expect(sebNotes.length).toBeGreaterThan(0);
      for (const w of sebNotes) {
        expect(w).toContain("plafond 2 résas/jour");
        expect(w).not.toContain(TOKEN_NOTE);
      }
    });
  });
});
