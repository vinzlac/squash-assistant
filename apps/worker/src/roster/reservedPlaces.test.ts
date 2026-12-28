import { describe, expect, it } from "vitest";
import { placesByHour } from "./reservedPlaces.js";

/** `lines` : heures de début des lignes réservées, par heure votée ; « 11H15#b » = ligne b de 11H15. */
function places(
  voters: Array<[time: string, minSlots?: number]>,
  lines: string[] | Record<string, string[]>,
  over: { times?: string[]; max?: number } = {},
) {
  const byHour = Array.isArray(lines) ? Object.fromEntries(voters.map(([time]) => [time, lines])) : lines;
  const result = placesByHour({
    voters: voters.map(([time, minSlots = 2]) => ({ time, minSlots })),
    linesByHour: new Map(Object.entries(byHour).map(([hour, ids]) => [hour, ids.map((id) => ({ id, time: id.split("#")[0]! }))])),
    candidateStartTimes: over.times ?? ["9H00", "9H45", "10H30"],
    defaultMinSlots: 2,
    maxPlayersPerCourt: over.max ?? 3,
  });
  return Object.fromEntries(result);
}

const twoCourts = ["10H30#a", "10H30#b", "11H15#a", "11H15#b"];

describe("placesByHour (places selon le temps réservé, 2026-12-28)", () => {
  it("samedi 2027-01-02 : 3 inscrits, 2 courts de 90 min → 4 places", () => {
    expect(places([["10H30"], ["10H30"], ["10H30"]], twoCourts)).toEqual({ "10H30": 4 });
  });

  it("4 inscrits sur 2 courts de 90 min : complet, un 5e ferait passer sous 90 min", () => {
    expect(places([["10H30"], ["10H30"], ["10H30"], ["10H30"]], twoCourts)).toEqual({ "10H30": 4 });
  });

  it("2 courts de 3 créneaux : 6 places, 3 par court", () => {
    expect(places([["10H30"], ["10H30"], ["10H30"]], [...twoCourts, "12H00#a", "12H00#b"])).toEqual({ "10H30": 6 });
  });

  it("jamais plus de 3 joueurs par court, même si le temps réservé suffirait", () => {
    expect(places([["10H30"], ["10H30"]], ["10H30", "11H15", "12H00", "12H45"])).toEqual({ "10H30": 3 });
  });

  it("maxPlayersPerCourt = 2 sur la règle : pas de 3e joueur", () => {
    expect(places([["10H30"], ["10H30"]], ["10H30", "11H15", "12H00"], { max: 2 })).toEqual({ "10H30": 2 });
  });

  it("jamais moins de places que d'inscrits, même si le temps réservé ne suffit pas", () => {
    expect(places([["10H30"], ["10H30"], ["10H30"]], ["10H30"])).toEqual({ "10H30": 3 });
  });

  it("place commune à deux heures : comptée une seule fois, sur la première", () => {
    // 1 court à 9H45, 2 courts à 10H30 et 11H15 = 10 places de jeu, 4 joueurs en prennent 8.
    const result = places([["9H45"], ["9H45"], ["10H30"], ["10H30"]], ["9H45", ...twoCourts]);
    expect(result).toEqual({ "9H45": 3, "10H30": 2 });
  });

  it("session ouverte avant l'heure votée : ses premiers créneaux n'ouvrent pas de place", () => {
    expect(places([["10H30"], ["10H30"]], ["9H00", "9H45", "10H30", "11H15"])).toEqual({ "10H30": 2 });
  });

  it("préférence de temps de jeu d'un inscrit respectée (3 créneaux)", () => {
    expect(places([["10H30", 3], ["10H30", 3]], ["10H30", "11H15", "12H00"])).toEqual({ "10H30": 2 });
  });

  it("deux groupes qui se suivent : 9H00 ne prend pas les courts de 10H30", () => {
    const result = places([["9H00"], ["9H00"], ["10H30"], ["10H30"]], {
      "9H00": ["9H00#a", "9H00#b", "9H45#a", "9H45#b"],
      "10H30": twoCourts,
    });
    expect(result).toEqual({ "9H00": 4, "10H30": 4 });
  });

  it("court qui ne commence qu'après l'heure votée : toujours 3 par court au plus", () => {
    expect(places([["9H00"], ["9H00"]], ["10H30", "11H15", "12H00", "12H45"])).toEqual({ "9H00": 3 });
  });

  it("une heure en manque de courts ne supprime pas les places d'une autre", () => {
    const result = places([["9H00"], ["9H00"], ["9H00"], ["9H00"], ["10H30"], ["10H30"]], {
      "9H00": ["9H00", "9H45"],
      "10H30": twoCourts,
    });
    expect(result).toEqual({ "9H00": 4, "10H30": 4 });
  });

  describe("ligne commune à 9H00 (4 inscrits) et 10H30", () => {
    const lines = { "9H00": ["9H00", "9H45", "10H30#a"], "10H30": twoCourts };
    const voters = (min: number): Array<[string, number]> => [
      ["9H00", min], ["9H00", min], ["9H00", min], ["9H00", min], ["10H30", 2], ["10H30", 2],
    ];

    it("les inscrits de 9H00 n'ont pas leur minimum : leurs sièges de 10H30 ne sont pas offerts", () => {
      expect(places(voters(2), lines)).toEqual({ "9H00": 4, "10H30": 2 });
    });

    it("les inscrits de 9H00 ont leur minimum : leur nombre ne bloque pas 10H30", () => {
      expect(places(voters(1), lines)).toEqual({ "9H00": 4, "10H30": 4 });
    });
  });

  it("groupes qui se succèdent sur le même court : le plafond de 3 ne les additionne pas", () => {
    const court = ["9H00", "9H45", "10H30", "11H15"];
    expect(places([["9H00"], ["9H00"], ["10H30"]], court)).toEqual({ "9H00": 3, "10H30": 1 });
  });

  it("présences qui se chevauchent sur un seul court : 3 joueurs au plus ensemble", () => {
    const court = ["18H45", "19H30", "20H15", "21H00", "21H45"];
    const times = ["18H45", "19H30"];
    expect(places([["18H45"], ["18H45"], ["19H30"]], court, { times })).toEqual({ "18H45": 2, "19H30": 1 });
  });

  it("un inscrit impossible à satisfaire (3 créneaux sur 2) n'empêche pas les places libres", () => {
    expect(places([["10H30", 3], ["10H30"]], twoCourts)).toEqual({ "10H30": 4 });
  });

  it("aucun inscrit ou aucune ligne : rien à ouvrir", () => {
    expect(places([], twoCourts)).toEqual({});
    expect(places([["10H30"]], [])).toEqual({ "10H30": 1 });
  });
});
