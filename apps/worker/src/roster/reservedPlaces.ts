import { MAX_PLAYERS_PER_COURT_GROUP, PLAYERS_PER_BOOKING, SQUASH_SLOT_MINUTES } from "../planning/constants.js";
import { parseTeamrTime } from "../planning/teamrTime.js";

// Places par heure du roster définitif (règle du 2026-12-28) : le temps de court réservé ouvre des
// places aux votants tardifs tant que chacun garde son minimum de temps de jeu, à 3 par court au plus.
// Aucune réservation n'est ajoutée : seules comptent les lignes réellement prises.

/** Ligne réellement réservée : un court pendant un créneau. */
export interface ReservedLine {
  id: string;
  time: string;
}

interface Player {
  hour: string;
  /** Minimum de créneaux effectifs. */
  need: number;
}

const minutesOf = (time: string): number => parseTeamrTime(time) ?? 0;

/**
 * Nombre total de créneaux jouables (flot maximal) : 2 joueurs par ligne, un joueur une seule fois par
 * créneau et au plus son minimum, sur les lignes de son heure seulement.
 */
function playableSlots(players: readonly Player[], linesOf: (hour: string) => readonly ReservedLine[]): number {
  const residual = new Map<string, Map<string, number>>();
  const edge = (from: string, to: string, capacity: number): void => {
    if (!residual.has(from)) residual.set(from, new Map());
    if (!residual.has(to)) residual.set(to, new Map());
    residual.get(from)!.set(to, capacity);
    if (!residual.get(to)!.has(from)) residual.get(to)!.set(from, 0);
  };
  players.forEach((player, i) => {
    edge("source", `p${i}`, player.need);
    for (const line of linesOf(player.hour)) {
      edge(`p${i}`, `p${i}@${line.time}`, 1);
      edge(`p${i}@${line.time}`, `line:${line.id}`, 1);
      edge(`line:${line.id}`, "sink", PLAYERS_PER_BOOKING);
    }
  });
  const push = (node: string, visited: Set<string>): boolean => {
    if (node === "sink") return true;
    visited.add(node);
    for (const [next, capacity] of residual.get(node) ?? []) {
      if (capacity <= 0 || visited.has(next) || !push(next, visited)) continue;
      residual.get(node)!.set(next, capacity - 1);
      residual.get(next)!.set(node, residual.get(next)!.get(node)! + 1);
      return true;
    }
    return false;
  };
  let total = 0;
  while (push("source", new Set())) total += 1;
  return total;
}

/**
 * Vrai si `late` tient à `perCourt` joueurs par court : au total de son heure, et à chaque créneau de sa
 * présence avec les joueurs des autres heures qui partagent ses courts. Des groupes qui se succèdent sur
 * un court ne s'additionnent pas : un joueur est supposé présent le temps de son minimum. Limite assumée :
 * en rotation il peut rester plus tard, d'où un 4e présent possible sur des courts très irréguliers
 * (jamais vu sur les plans du planificateur).
 */
function fitsOnCourts(
  players: readonly Player[],
  late: Player,
  linesOf: (hour: string) => readonly ReservedLine[],
  perCourt: number,
): boolean {
  const linesAt = (hour: string, time: number) => linesOf(hour).filter((l) => minutesOf(l.time) === time);
  const present = (p: Player, time: number): boolean => {
    const first = Math.min(...linesOf(p.hour).map((l) => minutesOf(l.time)));
    return first <= time && time < first + p.need * SQUASH_SLOT_MINUTES;
  };
  const all = [...players, late];
  const times = [...new Set(linesOf(late.hour).map((l) => minutesOf(l.time)))];
  const mostCourts = Math.max(0, ...times.map((t) => linesAt(late.hour, t).length));
  if (all.filter((p) => p.hour === late.hour).length > perCourt * mostCourts) return false;
  return times
    .filter((t) => present(late, t))
    .every((t) => {
      const own = new Set(linesAt(late.hour, t).map((l) => l.id));
      const together = all.filter((p) => present(p, t) && linesAt(p.hour, t).some((l) => own.has(l.id)));
      const courts = new Set(together.flatMap((p) => linesAt(p.hour, t).map((l) => l.id))).size;
      return together.length <= perCourt * courts;
    });
}

/**
 * Places de chaque heure votée : ses inscrits, plus les votants tardifs qui auraient leur minimum sans
 * en retirer à personne. Une place commune à plusieurs heures n'est comptée qu'une fois, à la première.
 */
export function placesByHour(input: {
  voters: ReadonlyArray<{ time: string; minSlots: number }>;
  /** Par heure votée : lignes réellement prises des sessions où jouent ses inscrits. */
  linesByHour: ReadonlyMap<string, readonly ReservedLine[]>;
  candidateStartTimes: readonly string[];
  /** Minimum supposé d'un votant tardif, inconnu à l'annonce. */
  defaultMinSlots: number;
  maxPlayersPerCourt: number;
}): Map<string, number> {
  const { voters, candidateStartTimes } = input;
  const perCourt = Math.min(input.maxPlayersPerCourt, MAX_PLAYERS_PER_COURT_GROUP);
  // Jamais de jeu avant l'heure votée, même sur une session ouverte plus tôt.
  const usable = new Map(
    [...input.linesByHour].map(([hour, lines]) => [hour, lines.filter((l) => minutesOf(l.time) >= minutesOf(hour))]),
  );
  const linesOf = (hour: string): readonly ReservedLine[] => usable.get(hour) ?? [];

  const players: Player[] = voters.map((v) => ({ hour: v.time, need: v.minSlots }));
  const places = new Map<string, number>();
  for (const hour of candidateStartTimes) {
    const count = voters.filter((v) => v.time === hour).length;
    if (count === 0) continue;
    places.set(hour, count);
    const late: Player = { hour, need: Math.max(1, input.defaultMinSlots) };
    while (
      fitsOnCourts(players, late, linesOf, perCourt) &&
      playableSlots([...players, late], linesOf) === playableSlots(players, linesOf) + late.need
    ) {
      players.push(late);
      places.set(hour, places.get(hour)! + 1);
    }
  }
  return places;
}
