/**
 * Attribution des noms TeamR aux lignes d'un plan créneau par créneau (ADR-039, point 4).
 *
 * Une ligne = une réservation de 45 min sur un court, au nom de 2 personnes distinctes. Les noms
 * sont administratifs (les joueurs se répartissent physiquement comme ils veulent) mais TeamR
 * impose : 2 noms distincts, une personne au plus une fois par créneau, et un nombre de lignes
 * par personne et par jour borné (`maxDailyReservationsPerPlayer`). Ordre de préférence : les
 * joueurs du court, puis les autres joueurs présents à ce créneau, puis les prête-noms, puis le
 * joker (partenaire uniquement, sans plafond — ADR-024). Recherche exhaustive bornée : les
 * effectifs (≤ ~12 lignes, ~10 noms) restent petits.
 *
 * Ligne d'un joueur seul (un seul présent au club à ce créneau) : le joueur du court, puis les
 * prête-noms dans l'ordre, puis les autres votants de la journée. Jamais le joker : un joueur seul
 * ne doit pas voir sa ligne portée par le nom fourre-tout.
 *
 * Joueur principal avec token (2026-12-16) : TeamR n'accepte une réservation qu'au nom d'un joueur
 * principal qui a un token (`bookableHolderIds`). Budget `maxUncoveredLines` (D9) : une paire dont
 * aucun des deux noms, hors joker, ne porte de token consomme une unité du budget ; 0 = mode
 * contraint (chaque ligne a un porteur), `Infinity` = mode libre. Dans tous les modes, une
 * fois la recherche terminée, une ligne dont le joueur principal n'a pas de token et dont le
 * partenaire en a un est inversée : l'orientation l'emporte sur l'ordre des `priorityBookers`
 * (appliqué pendant la recherche, donc avant elle). Le joker reste toujours partenaire, même avec
 * un token. Liste `null` : comportement inchangé.
 */

export interface LineToName {
  slotTime: string;
  /** Joueurs physiquement sur ce court à ce créneau. */
  onCourt: readonly string[];
  /**
   * Joueurs présents au club à ce créneau (arrivés), tous courts confondus. Un seul présent =
   * ligne d'un joueur seul (ordre des noms propre, sans joker).
   */
  present: readonly string[];
}

export interface NamePool {
  /** Crédits restants par joueur réel (0 pour un joueur non réinscrit ou exclu). */
  playerCredits: ReadonlyMap<string, number>;
  /** Prête-noms dans l'ordre de priorité, avec leurs crédits. */
  lenders: ReadonlyArray<{ id: string; credits: number }>;
  /** Joker utilisable sur ces lignes (null = non autorisé). */
  jokerId: string | null;
  /** Ordre de priorité des titulaires (réservataires prioritaires de la règle). */
  priorityBookers: readonly string[];
  /**
   * Joueurs ayant un token TeamR (joueur principal possible). `null` = liste inconnue : ni
   * contrainte ni orientation. Le joker n'est jamais joueur principal, même s'il y figure.
   */
  bookableHolderIds: ReadonlySet<string> | null;
  /**
   * Nombre maximal de lignes sans porteur de token (D9) : 0 = contraint, `Number.POSITIVE_INFINITY` =
   * libre. Ignoré si la liste est `null`.
   */
  maxUncoveredLines: number;
}

export interface NamedLine {
  userId: string;
  partnerId: string;
}

/** Garde-fou contre l'explosion combinatoire : au-delà, la recherche est déclarée infructueuse. */
const MAX_SEARCH_STEPS = 200_000;

const TIER_ON_COURT = 0;
const TIER_PRESENT = 1;
const TIER_LENDER = 2;
const TIER_JOKER = 3;

// Rangs d'une ligne de joueur seul (le joker n'y figure pas).
const SOLO_TIER_ON_COURT = 0;
const SOLO_TIER_LENDER = 1;
const SOLO_TIER_OTHER_VOTER = 2;

interface Candidate {
  id: string;
  tier: number;
}

/** Crédits de départ par nom : joueurs réels et prête-noms (un même id cumule les deux). */
function initialCredits(pool: NamePool): Map<string, number> {
  const credits = new Map<string, number>(pool.playerCredits);
  for (const lender of pool.lenders) credits.set(lender.id, (credits.get(lender.id) ?? 0) + lender.credits);
  return credits;
}

/** Lignes que les porteurs de token peuvent encore couvrir : chacun au plus min(crédits, lignes). */
function holderCapacity(credits: ReadonlyMap<string, number>, carriesToken: (id: string) => boolean, remaining: number): number {
  let capacity = 0;
  for (const [id, c] of credits) if (carriesToken(id)) capacity += Math.min(c, remaining);
  return capacity;
}

/**
 * Borne basse du nombre de lignes sans porteur de token (D9) : lignes au-delà de la capacité des
 * porteurs. 0 si la liste est `null`. C'est l'élagage de `assignNames` à l'index 0 : un budget
 * inférieur échoue dès le premier pas, donc la borne n'écarte que des budgets infaisables. Elle ne
 * fait pas gagner de temps de recherche ; elle évite surtout des sondes triviales à la dichotomie
 * du planificateur (et garde court son journal d'appels).
 */
export function uncoveredLinesLowerBound(lines: readonly LineToName[], pool: NamePool): number {
  const holders = pool.bookableHolderIds;
  if (holders === null) return 0;
  const carriesToken = (id: string) => id !== pool.jokerId && holders.has(id);
  return Math.max(0, lines.length - holderCapacity(initialCredits(pool), carriesToken, lines.length));
}

export function assignNames(lines: readonly LineToName[], pool: NamePool): NamedLine[] | null {
  const credits = initialCredits(pool);
  const lenderOrder = new Map(pool.lenders.map((l, i) => [l.id, i]));
  const isLender = (id: string) => lenderOrder.has(id) && !pool.playerCredits.has(id);
  const usedAtSlot = new Map<string, Set<string>>();
  const result: NamedLine[] = [];
  let steps = 0;

  const remainingCredit = (id: string) => (id === pool.jokerId ? Number.POSITIVE_INFINITY : credits.get(id) ?? 0);

  const enoughCapacity = (from: number): boolean => {
    const remainingLines = lines.length - from;
    if (remainingLines === 0) return true;
    if (pool.jokerId) return true;
    let capacity = 0;
    for (const [, c] of credits) capacity += Math.min(c, remainingLines);
    return capacity >= 2 * remainingLines;
  };

  const holders = pool.bookableHolderIds;
  const budget = holders === null ? Number.POSITIVE_INFINITY : pool.maxUncoveredLines;
  let uncovered = 0;
  const carriesToken = (id: string) => holders !== null && id !== pool.jokerId && holders.has(id);
  // Élagage : chaque ligne restante, hors budget restant, a besoin d'un porteur ; un porteur sert au
  // plus min(crédits, lignes). Borne nécessaire : ne coupe jamais une branche faisable, donc ne change
  // pas le résultat (hors plafond de pas, qu'elle fait atteindre moins souvent). On parcourt le pool
  // (`credits`, une dizaine de noms), pas la liste des porteurs du club, à chacun des pas de la recherche.
  const enoughHolderCapacity = (from: number): boolean => {
    if (budget === Number.POSITIVE_INFINITY) return true;
    const remaining = lines.length - from;
    const needed = remaining - (budget - uncovered);
    return needed <= 0 || holderCapacity(credits, carriesToken, remaining) >= needed;
  };

  const priorityRank = (id: string) => {
    const i = pool.priorityBookers.indexOf(id);
    return i < 0 ? pool.priorityBookers.length : i;
  };

  const candidatesFor = (line: LineToName): Candidate[] => {
    const used = usedAtSlot.get(line.slotTime) ?? new Set<string>();
    const out: Candidate[] = [];
    const seen = new Set<string>();
    const push = (id: string, tier: number) => {
      // Le joker peut porter plusieurs courts au même horaire (règle : sans limite, ADR-024).
      if (seen.has(id) || (used.has(id) && id !== pool.jokerId) || remainingCredit(id) <= 0) return;
      seen.add(id);
      out.push({ id, tier });
    };
    const byPreference = (ids: readonly string[]) =>
      [...ids].sort((a, b) => priorityRank(a) - priorityRank(b) || remainingCredit(b) - remainingCredit(a));
    if (line.present.length === 1) {
      for (const id of byPreference(line.onCourt)) if (!isLender(id)) push(id, SOLO_TIER_ON_COURT);
      for (const lender of pool.lenders) push(lender.id, SOLO_TIER_LENDER);
      const otherVoters = [...pool.playerCredits.keys()].filter((id) => !line.onCourt.includes(id));
      for (const id of byPreference(otherVoters)) push(id, SOLO_TIER_OTHER_VOTER);
      return out;
    }
    for (const id of byPreference(line.onCourt)) if (!isLender(id)) push(id, TIER_ON_COURT);
    for (const id of byPreference(line.present)) if (!isLender(id)) push(id, TIER_PRESENT);
    for (const lender of pool.lenders) push(lender.id, TIER_LENDER);
    if (pool.jokerId) push(pool.jokerId, TIER_JOKER);
    return out;
  };

  const pairsFor = (line: LineToName): Array<[Candidate, Candidate]> => {
    const cands = candidatesFor(line);
    const pairs: Array<[Candidate, Candidate, number]> = [];
    for (let i = 0; i < cands.length; i += 1) {
      for (let j = i + 1; j < cands.length; j += 1) {
        const a = cands[i]!;
        const b = cands[j]!;
        if (a.id === pool.jokerId && b.id === pool.jokerId) continue;
        pairs.push([a, b, i * cands.length + j]);
      }
    }
    pairs.sort(
      ([a1, b1, o1], [a2, b2, o2]) =>
        Math.max(a1.tier, b1.tier) - Math.max(a2.tier, b2.tier) || a1.tier + b1.tier - (a2.tier + b2.tier) || o1 - o2,
    );
    return pairs.map(([a, b]) => [a, b]);
  };

  const take = (id: string, slotTime: string, delta: number) => {
    if (id !== pool.jokerId) credits.set(id, (credits.get(id) ?? 0) - delta);
    const used = usedAtSlot.get(slotTime) ?? new Set<string>();
    if (delta > 0) used.add(id);
    else used.delete(id);
    usedAtSlot.set(slotTime, used);
  };

  const search = (index: number): boolean => {
    if (index === lines.length) return true;
    steps += 1;
    if (steps > MAX_SEARCH_STEPS || !enoughCapacity(index) || !enoughHolderCapacity(index)) return false;
    const line = lines[index]!;
    for (const [a, b] of pairsFor(line)) {
      const withoutHolder = !carriesToken(a.id) && !carriesToken(b.id);
      if (withoutHolder && uncovered >= budget) continue;
      if (withoutHolder) uncovered += 1;
      take(a.id, line.slotTime, 1);
      take(b.id, line.slotTime, 1);
      // Le joker reste partenaire : l'autre nom devient titulaire.
      const userId = b.id === pool.jokerId ? a.id : a.id === pool.jokerId ? b.id : a.id;
      const partnerId = userId === a.id ? b.id : a.id;
      result.push({ userId, partnerId });
      if (search(index + 1)) return true;
      result.pop();
      take(a.id, line.slotTime, -1);
      take(b.id, line.slotTime, -1);
      if (withoutHolder) uncovered -= 1;
    }
    return false;
  };

  // Le porteur de token devient joueur principal ; le joker reste partenaire.
  const orient = (line: NamedLine): NamedLine =>
    !carriesToken(line.userId) && carriesToken(line.partnerId)
      ? { userId: line.partnerId, partnerId: line.userId }
      : line;
  return search(0) ? result.map(orient) : null;
}
