import { MAX_PLAYERS_PER_COURT_GROUP, MIN_PLAYERS_PER_COURT_GROUP, SQUASH_COURT_COUNT, SQUASH_SLOT_MINUTES } from "./constants.js";
import type { AvailableSlot } from "./courtAssignment.js";
import { effectiveMinutesPerSlot } from "./effectivePlayTime.js";
import type { PlayerPlaySlotsMap } from "./playerPlaySlots.js";
import { assignNames, uncoveredLinesLowerBound, type LineToName, type NamedLine, type NamePool } from "./slotNames.js";
import { formatTeamrTimeFromMinutes, parseTeamrTime } from "./teamrTime.js";

/**
 * Moteur de plan créneau par créneau (ADR-039). Fonction pure : à chaque créneau de 45 min, les
 * joueurs arrivés (heure votée ≤ créneau) sous leur minimum de temps de jeu effectif décident du
 * nombre de courts (2 joueurs par court visés, 3 en rotation de dépannage) ; les noms TeamR sont
 * attribués sur l'ensemble des lignes à chaque ajout (slotNames.ts), si bien qu'un manque de
 * crédits retombe toujours sur les derniers créneaux.
 *
 * Token du joueur principal (D2/D4, 2026-12-16) : TeamR n'accepte une réservation qu'au nom d'un
 * joueur principal qui a un token. À nombre de courts égal, on tente d'abord les noms contraints
 * (un porteur de token par ligne, sans puis avec joker), puis sans contrainte (sans puis avec
 * joker) : jamais un court de moins à cause de la contrainte. Le repli est collant : une fois
 * accepté sans contrainte, plus aucune recherche contrainte. En repli (D9), le plan cherche la
 * répartition qui laisse le moins de lignes sans porteur (`cheapestFallback`), et ce minimum est
 * collant lui aussi. À pool constant, il ne peut que croître quand des lignes s'ajoutent ; après le
 * passage au joker ou une sonde plafonnée, le vrai minimum peut être plus bas : le plancher fait
 * alors seulement renoncer à une meilleure couverture, sans perdre de court. Les joueurs principaux
 * restés sans token sur le plan final donnent un avertissement chacun (`HOLDER_TOKEN_WARNING_MARK`).
 *
 * Joueur seul (un seul joueur réel présent au créneau, 2026-12-08) : il garde son heure et obtient
 * un court à lui, porté par un prête-nom ou un autre votant (jamais le joker). Ce temps seul n'entre
 * pas dans son temps de jeu effectif ; il est compté à part et plafonné à son minimum de créneaux.
 */

export interface SlotPlannerInput {
  /** Heure votée de chaque joueur réel, dans l'ordre d'arrivée (heure puis ordre des votes). */
  arrivals: ReadonlyArray<{ playerId: string; voteTime: string }>;
  availableSlots: readonly AvailableSlot[];
  playerPlaySlots: PlayerPlaySlotsMap;
  maxCourtsPerSlot: number;
  maxPlayersPerCourt: number;
  preferMinPlayersPerCourt: boolean;
  courtPriority: readonly number[];
  availabilityWindowHours: number;
  maxDailyReservationsPerPlayer: number;
  priorityBookers: readonly string[];
  /** Prête-noms, dans l'ordre (volontaires du sondage puis prête-noms de la règle). */
  lenderIds: readonly string[];
  jokerBookerId: string | null;
  /** Joueurs qui jouent mais ne peuvent pas porter de nom (non réinscrits, refusés à la réservation). */
  nameBlockedIds: ReadonlySet<string>;
  /** Noms exclus d'office (prête-nom ou joker refusé par TeamR, ADR-039 point 6). */
  excludedBookerIds: ReadonlySet<string>;
  /**
   * Joueurs ayant un token TeamR actif. `null` ou absent = liste inconnue (simulateur compris) :
   * plan sans contrainte de token. Un ensemble vide voudrait dire que personne n'a de token.
   */
  bookableHolderIds: ReadonlySet<string> | null;
}

export interface PlannedCourt {
  court: number;
  slot: AvailableSlot;
  players: string[];
  userId: string;
  partnerId: string;
}

export interface PlannedSlot {
  time: string;
  courts: PlannedCourt[];
  sittingOut: string[];
}

export interface SlotPlan {
  slots: PlannedSlot[];
  effectiveMinutes: Map<string, number>;
  warnings: string[];
  /**
   * Vrai seulement si la liste des tokens est connue et qu'aucun repli n'a été pris : tous les noms
   * finaux viennent alors d'une recherche contrainte. Faux pour une liste `null`, après un repli et
   * pour un plan sans joueur. Lu par `lineWarnings` (slotPlanGroups.ts) pour choisir le motif d'une note.
   */
  holderTokenEnforced: boolean;
  /**
   * Vrai si la liste est connue et que les noms finaux viennent d'une recherche à budget fini de
   * lignes sans porteur (D9) : contrainte (budget 0, donc vrai aussi quand `holderTokenEnforced`)
   * ou repli économe. Faux pour une liste `null`, un repli à `Infinity` et un plan sans joueur. Lu
   * par `lineWarnings` : un porteur a alors pu être nommé pour son token, pas faute de crédits.
   */
  holderTokenBudgeted: boolean;
}

/** Début des avertissements D4 : `toBookingPlanGroups` les classe en notes générales, `announce` les écarte de la synthèse. */
export const HOLDER_TOKEN_WARNING_MARK = "⚠️ Token TeamR : ";

interface NamingMode {
  enforceHolderToken: boolean;
  withJoker: boolean;
}

/** D4 : à nombre de courts égal, la contrainte du token passe avant le joker, le joker avant le repli. */
const NAMING_MODES: readonly NamingMode[] = [
  { enforceHolderToken: true, withJoker: false },
  { enforceHolderToken: true, withJoker: true },
  { enforceHolderToken: false, withJoker: false },
  { enforceHolderToken: false, withJoker: true },
];

function minutesOf(time: string): number {
  return parseTeamrTime(time) ?? 0;
}

function slotsByTime(slots: readonly AvailableSlot[]): Map<number, AvailableSlot[]> {
  const byTime = new Map<number, AvailableSlot[]>();
  for (const s of slots) {
    const m = parseTeamrTime(s.beginTime);
    if (m == null) continue;
    const list = byTime.get(m) ?? [];
    if (!list.some((x) => x.court === s.court)) list.push(s);
    byTime.set(m, list);
  }
  return byTime;
}

function wantedCourts(needyCount: number, input: SlotPlannerInput): number {
  if (needyCount <= 0) return 0;
  const perCourt = Math.min(input.maxPlayersPerCourt, MAX_PLAYERS_PER_COURT_GROUP);
  const raw = input.preferMinPlayersPerCourt
    ? Math.floor(needyCount / MIN_PLAYERS_PER_COURT_GROUP)
    : Math.ceil(needyCount / perCourt);
  return Math.max(1, Math.min(raw, input.maxCourtsPerSlot, SQUASH_COURT_COUNT));
}

/** Courts du créneau : ceux où jouaient le plus de joueurs retenus (un groupe garde son court), puis l'ordre de priorité. */
function pickCourts(
  free: readonly AvailableSlot[],
  previousCourtOf: ReadonlyMap<string, number>,
  playing: readonly string[],
  priority: readonly number[],
  count: number,
): AvailableSlot[] {
  const stayers = (court: number) => playing.filter((id) => previousCourtOf.get(id) === court).length;
  const rank = (court: number) => {
    const i = priority.indexOf(court);
    return i < 0 ? priority.length + court : i;
  };
  return [...free].sort((a, b) => stayers(b.court) - stayers(a.court) || rank(a.court) - rank(b.court)).slice(0, count);
}

/** Répartit les joueurs retenus sur les courts (2 chacun, le surplus en 3e), en gardant chacun sur son court précédent si possible. */
function seatPlayers(
  playing: readonly string[],
  courts: readonly AvailableSlot[],
  previousCourtOf: ReadonlyMap<string, number>,
): Map<number, string[]> {
  const sizes = courts.map(() => MIN_PLAYERS_PER_COURT_GROUP);
  for (let extra = playing.length - sizes.length * MIN_PLAYERS_PER_COURT_GROUP, i = 0; extra > 0; extra -= 1, i = (i + 1) % sizes.length) {
    sizes[i]! += 1;
  }
  const seats = new Map<number, string[]>(courts.map((c) => [c.court, []]));
  const capacity = new Map<number, number>(courts.map((c, i) => [c.court, sizes[i]!]));
  const rest: string[] = [];
  for (const id of playing) {
    const prev = previousCourtOf.get(id);
    const list = prev == null ? undefined : seats.get(prev);
    if (list && list.length < capacity.get(prev!)!) list.push(id);
    else rest.push(id);
  }
  for (const id of rest) {
    const court = courts.find((c) => seats.get(c.court)!.length < capacity.get(c.court)!)!;
    seats.get(court.court)!.push(id);
  }
  return seats;
}

export function planSlots(input: SlotPlannerInput): SlotPlan {
  const warnings: string[] = [];
  const effective = new Map<string, number>(input.arrivals.map((a) => [a.playerId, 0]));
  const arrivalMinutes = new Map(input.arrivals.map((a) => [a.playerId, minutesOf(a.voteTime)]));
  const minSlots = (id: string) => input.playerPlaySlots.get(id)?.minSlots ?? 2;
  const minMinutes = (id: string) => minSlots(id) * SQUASH_SLOT_MINUTES;
  // Créneaux joués seul : hors temps effectif, plafonnés au minimum du joueur.
  const soloSlots = new Map<string, number>();
  const arrivalOrder = new Map(input.arrivals.map((a, i) => [a.playerId, i]));
  const players = input.arrivals.map((a) => a.playerId);
  const playerSet = new Set(players);
  // Un prête-nom non réinscrit ne porte jamais de nom TeamR (2026-11-27), qu'il vienne du groupe ou non.
  const lenders = input.lenderIds.filter(
    (id) =>
      !playerSet.has(id) && !input.excludedBookerIds.has(id) && !input.nameBlockedIds.has(id) && id !== input.jokerBookerId,
  );
  // Un joker qui vote comme joueur est un joueur comme les autres (plafonné), pas un recours.
  const jokerId =
    input.jokerBookerId && !input.excludedBookerIds.has(input.jokerBookerId) && !playerSet.has(input.jokerBookerId)
      ? input.jokerBookerId
      : null;
  const playerCredits = new Map(
    players.map((id) => [id, input.nameBlockedIds.has(id) || input.excludedBookerIds.has(id) ? 0 : input.maxDailyReservationsPerPlayer]),
  );
  const pool = (withJoker: boolean, maxUncoveredLines: number): NamePool => ({
    playerCredits,
    lenders: lenders.map((id) => ({ id, credits: input.maxDailyReservationsPerPlayer })),
    jokerId: withJoker ? jokerId : null,
    priorityBookers: input.priorityBookers,
    bookableHolderIds: input.bookableHolderIds,
    maxUncoveredLines,
  });

  if (players.length === 0) {
    return { slots: [], effectiveMinutes: effective, warnings, holderTokenEnforced: false, holderTokenBudgeted: false };
  }

  const byTime = slotsByTime(input.availableSlots);
  const firstArrival = Math.min(...arrivalMinutes.values());
  const lastArrival = Math.max(...arrivalMinutes.values());
  // Fenêtre acceptée (ADR-014) : un joueur n'est servi que jusqu'à son heure votée + availabilityWindowHours.
  const windowMinutes = input.availabilityWindowHours * 60;
  const horizon = lastArrival + windowMinutes;
  const planned: PlannedSlot[] = [];
  const lines: LineToName[] = [];
  let usesJoker = false;
  // Collant : vrai tant que tous les noms acceptés viennent d'une recherche contrainte.
  let holderTokenEnforced = input.bookableHolderIds !== null;
  // Collant (D9) : plus petit budget de lignes sans porteur accepté en repli ; jamais redescendu.
  let minUncovered = 0;
  // Budget de la dernière solution acceptée : seuls les noms finaux comptent (tous recalculés à chaque créneau).
  let lastBudget = Number.POSITIVE_INFINITY;
  let namesWarned = false;
  let previousCourtOf = new Map<string, number>();

  for (let t = firstArrival; t <= horizon; t += SQUASH_SLOT_MINUTES) {
    const time = formatTeamrTimeFromMinutes(t);
    const present = players.filter((id) => arrivalMinutes.get(id)! <= t);
    const inWindow = (id: string) => t <= arrivalMinutes.get(id)! + windowMinutes;
    const solo = present.length === 1;
    const needy = solo
      ? present.filter((id) => (soloSlots.get(id) ?? 0) < minSlots(id) && inWindow(id))
      : present.filter((id) => effective.get(id)! < minMinutes(id) && inWindow(id));
    if (needy.length === 0) {
      if (t >= lastArrival) break;
      continue;
    }

    const free = byTime.get(t) ?? [];
    const courtsForPresent = solo ? 1 : Math.floor(present.length / MIN_PLAYERS_PER_COURT_GROUP);
    const maxK = Math.min(wantedCourts(needy.length, input), free.length, courtsForPresent);
    let accepted: { courts: AvailableSlot[]; seats: Map<number, string[]>; names: ReturnType<typeof assignNames> } | null = null;

    for (let k = maxK; k >= 1 && !accepted; k -= 1) {
      const playing = choosePlaying(needy, present, k, input, effective, arrivalOrder);
      const courts = pickCourts(free, previousCourtOf, playing, input.courtPriority, k);
      const seats = seatPlayers(playing, courts, previousCourtOf);
      const candidate = [
        ...lines,
        ...courts.map((c) => ({ slotTime: time, onCourt: seats.get(c.court)!, present })),
      ];
      const modes = NAMING_MODES.filter(
        (m) => (!m.enforceHolderToken || holderTokenEnforced) && (m.withJoker ? jokerId !== null : !usesJoker),
      );
      for (const mode of modes) {
        const found = mode.enforceHolderToken
          ? { names: assignNames(candidate, pool(mode.withJoker, 0)), budget: 0 }
          : cheapestFallback(candidate, (budget) => pool(mode.withJoker, budget), minUncovered);
        if (found?.names) {
          accepted = { courts, seats, names: found.names };
          usesJoker = mode.withJoker;
          // Seule une solution acceptée sans contrainte fait passer en repli.
          holderTokenEnforced = mode.enforceHolderToken;
          if (Number.isFinite(found.budget)) minUncovered = found.budget;
          lastBudget = found.budget;
          break;
        }
      }
    }

    if (!accepted) {
      if (maxK >= 1 && !namesWarned) {
        namesWarned = true;
        warnings.push(solo ? soloNamesWarning(time, present[0]!) : namesWarning(time, jokerId));
      }
      // Faute de noms, rien ne s'améliorera plus tard (les crédits ne reviennent pas) ; faute de
      // court libre ou de partenaire, un créneau suivant peut encore servir.
      if (maxK >= 1 && t >= lastArrival) break;
      continue;
    }

    for (const c of accepted.courts) lines.push({ slotTime: time, onCourt: accepted.seats.get(c.court)!, present });
    const playingNow = new Set<string>();
    const courts: PlannedCourt[] = accepted.courts.map((slot) => {
      const seated = accepted!.seats.get(slot.court)!;
      for (const id of seated) {
        playingNow.add(id);
        if (solo) soloSlots.set(id, (soloSlots.get(id) ?? 0) + 1);
        else effective.set(id, effective.get(id)! + effectiveMinutesPerSlot(seated.length));
      }
      return { court: slot.court, slot, players: seated, userId: "", partnerId: "" };
    });
    // Seuls les joueurs encore sous leur minimum « restent sur le banc » : les autres ont fini.
    planned.push({ time, courts, sittingOut: needy.filter((id) => !playingNow.has(id)) });
    previousCourtOf = new Map(courts.flatMap((c) => c.players.map((id) => [id, c.court] as const)));

    // Les noms de toutes les lignes sont recalculés à chaque ajout : on recopie la dernière solution.
    let i = 0;
    for (const s of planned) for (const c of s.courts) Object.assign(c, accepted.names![i++]!);
  }

  for (const id of players) {
    // Personne d'autre n'est venu : son temps seul est tout son temps de jeu.
    const got = players.length === 1 ? (soloSlots.get(id) ?? 0) * SQUASH_SLOT_MINUTES : effective.get(id)!;
    if (got < minMinutes(id)) {
      warnings.push(`${id} : ${Math.round(got)} min de jeu effectif sur ${minMinutes(id)} visées (min effectif non atteint, faute de courts ou de noms pour réserver).`);
    }
  }
  warnings.push(...holderTokenWarnings(planned, input.bookableHolderIds));
  const holderTokenBudgeted = input.bookableHolderIds !== null && Number.isFinite(lastBudget);
  return { slots: planned, effectiveMinutes: effective, warnings, holderTokenEnforced, holderTokenBudgeted };
}

/**
 * Repli (D9) : plus petit budget de lignes sans porteur pour lequel des noms existent, par
 * dichotomie (la faisabilité croît avec le budget ; un échec par plafond de pas compte comme
 * infaisable), puis `Infinity` en dernier recours. Bornes : le budget 0 est le mode contraint, déjà
 * tenté ; le minimum déjà acquis est collant ; un budget égal au nombre de lignes équivaut à
 * `Infinity`, qui le remplace. Liste `null` : un seul appel à `Infinity`, comme avant.
 */
function cheapestFallback(
  lines: readonly LineToName[],
  poolWith: (maxUncoveredLines: number) => NamePool,
  minUncovered: number,
): { names: NamedLine[]; budget: number } | null {
  const free = poolWith(Number.POSITIVE_INFINITY);
  if (free.bookableHolderIds !== null) {
    let low = Math.max(minUncovered, 1, uncoveredLinesLowerBound(lines, free));
    let high = lines.length - 1;
    let best: { names: NamedLine[]; budget: number } | null = null;
    while (low <= high) {
      const budget = Math.floor((low + high) / 2);
      const names = assignNames(lines, poolWith(budget));
      if (names) {
        best = { names, budget };
        high = budget - 1;
      } else {
        low = budget + 1;
      }
    }
    if (best) return best;
  }
  const names = assignNames(lines, free);
  return names ? { names, budget: Number.POSITIVE_INFINITY } : null;
}

/** Un avertissement par joueur principal sans token, avec les heures de ses lignes ; `[]` si la liste est inconnue. */
function holderTokenWarnings(planned: readonly PlannedSlot[], holders: ReadonlySet<string> | null): string[] {
  if (holders === null) return [];
  const hoursByUser = new Map<string, string[]>();
  for (const slot of planned) {
    for (const c of slot.courts) {
      if (holders.has(c.userId)) continue;
      hoursByUser.set(c.userId, [...(hoursByUser.get(c.userId) ?? []), slot.time]);
    }
  }
  return [...hoursByUser].map(
    ([id, hours]) =>
      `${HOLDER_TOKEN_WARNING_MARK}${id} n'a pas de token TeamR (lignes de ${hours.join(", ")}) : il doit se connecter une fois sur resa-squash avant la réservation.`,
  );
}

function namesWarning(time: string, jokerId: string | null): string {
  const fallback = jokerId ? "joker compris" : "aucun prête-nom disponible et aucun joker configuré sur la règle";
  return `${time} : pas assez de noms TeamR pour réserver un court (plafond de résas/jour atteint ou joueurs non réinscrits, ${fallback}).`;
}

function soloNamesWarning(time: string, id: string): string {
  return `${time} : joueur seul ${id}, aucun nom disponible pour porter la réservation (ni prête-nom, ni autre joueur avec un crédit ; le joker ne porte jamais la ligne d'un joueur seul).`;
}

/** Joueurs retenus sur k courts : les plus en retard sur leur minimum d'abord, complétés au besoin par des joueurs déjà servis. */
function choosePlaying(
  needy: readonly string[],
  present: readonly string[],
  k: number,
  input: SlotPlannerInput,
  effective: ReadonlyMap<string, number>,
  arrivalOrder: ReadonlyMap<string, number>,
): string[] {
  const byNeed = (a: string, b: string) => effective.get(a)! - effective.get(b)! || arrivalOrder.get(a)! - arrivalOrder.get(b)!;
  const capacity = k * Math.min(input.maxPlayersPerCourt, MAX_PLAYERS_PER_COURT_GROUP);
  const playing = [...needy].sort(byNeed).slice(0, capacity);
  const fillers = present.filter((id) => !needy.includes(id)).sort(byNeed);
  while (playing.length < k * MIN_PLAYERS_PER_COURT_GROUP && fillers.length > 0) playing.push(fillers.shift()!);
  return playing;
}
