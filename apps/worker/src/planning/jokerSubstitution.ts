/**
 * Joker de réservation (ADR-024).
 *
 * resa-squash refuse un `reserve_slot` avec un `reason` stable quand un joueur ne peut pas
 * réserver : pas réinscrit pour la saison (`PLAYER_NOT_REGISTERED`, resa-squash ADR-011) ou
 * quota / crédits TeamR épuisés (`PLAYER_BOOKING_LIMIT_REACHED`). Plutôt que de faire échouer
 * tout le lot — et donc de rouler en arrière des réservations déjà faites — on remplace le
 * joueur fautif par le **joker** de la règle : le gérant du club, sans plafond et toujours
 * réinscrit. Le joueur réel joue quand même, seul le nom porté par TeamR change (même
 * sémantique qu'un prête-nom, `substituteBookers`).
 *
 * Le joker se met en **partenaire** (`partnerId`), autant de fois qu'on veut et sur autant de
 * créneaux qu'on veut — y compris plusieurs fois au même horaire — à la seule condition que le
 * **titulaire** (`userId`) soit, lui, bien inscrit. D'où la règle centrale ici : quand c'est le
 * titulaire qui est refusé, on ne le remplace pas par le joker (qui deviendrait titulaire), on
 * **promeut le partenaire en titulaire** et on met le joker en partenaire.
 *
 * Un troisième refus se rattrape aussi : `NO_TEAMR_TOKEN_FOR_USER` (le joueur principal n'a pas de
 * token TeamR, il doit se connecter une fois sur resa-squash). Le partenaire, lui, n'a pas besoin
 * de token : on **inverse la paire** (`kind: "swap"`, le partenaire devient joueur principal) avant
 * la cascade habituelle, sans recalcul du plan (ADR-041).
 *
 * Ce module ne fait aucun appel réseau : il décide *qui* remplacer et *par qui*.
 */

/** Le joueur principal n'a pas de token TeamR : refus de resa-squash, rattrapé par inversion de la paire. */
export const NO_TEAMR_TOKEN_FOR_USER = "NO_TEAMR_TOKEN_FOR_USER";

/** Refus qui manquent de prête-noms : un recalcul du plan sans le nom refusé peut aider. */
const REPLAN_REASONS = new Set(["PLAYER_NOT_REGISTERED", "PLAYER_BOOKING_LIMIT_REACHED"]);

/** Refus qui se traite par substitution — les autres (créneau déjà pris, refus inconnu) non. */
const SUBSTITUTABLE_REASONS = new Set([...REPLAN_REASONS, NO_TEAMR_TOKEN_FOR_USER]);

export function isSubstitutableReason(reason: string | null | undefined): boolean {
  return reason != null && SUBSTITUTABLE_REASONS.has(reason);
}

/**
 * Raisons de manque de prête-noms : un recalcul sans le nom refusé peut aider ; un joueur sans
 * token reste partenaire possible, l'exclure ferait perdre des courts (ADR-041).
 */
export function isReplanReason(reason: string | null | undefined): boolean {
  return reason != null && REPLAN_REASONS.has(reason);
}

/**
 * Joueurs explicitement désignés par resa-squash comme cause du refus
 * (`details.players[].userId`). Renseigné pour `PLAYER_NOT_REGISTERED` et, depuis resa-squash
 * (2026-10-30), pour un refus de quota quand le nom cité par TeamR est retrouvé ; sinon absent
 * (ancien resa-squash, nom non reconnu) et l'appelant retombe sur le rapprochement par nom.
 */
export function blamedPlayerIds(details: Record<string, unknown> | undefined): string[] {
  const players = details?.players;
  if (!Array.isArray(players)) return [];
  return players
    .map((p) => (p as { userId?: unknown })?.userId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

export interface SubstitutionCandidateInput {
  userId: string;
  partnerId: string;
  /** userId du joker configuré sur la règle, ou null si la règle n'en définit pas. */
  jokerBookerId: string | null;
  /** Joueurs désignés par resa-squash, s'il les connaît. */
  blamedIds: string[];
}

/**
 * Remplacements à tenter, dans l'ordre. Le joker occupe **toujours la place de partenaire** :
 * c'est la seule position où il est sans limite, et elle suppose un titulaire bien inscrit.
 *
 * - Le **partenaire** est refusé → le joker le remplace, le titulaire ne bouge pas.
 * - Le **titulaire** est refusé → le partenaire (lui, valide) est **promu titulaire** et le
 *   joker prend la place de partenaire. Remplacer le titulaire par le joker ferait de lui un
 *   titulaire, ce qui sort de son cas d'usage.
 * - **Les deux** sont refusés → aucun titulaire valide sous la main, rien à tenter.
 * - Refus de quota TeamR (aucun fautif désigné) → on tente les deux formes, partenaire d'abord ;
 *   `reserve_slot` étant atomique, un essai infructueux ne laisse rien derrière lui.
 */
export function substitutionCandidates(
  input: SubstitutionCandidateInput,
): Array<{ replaced: string; userId: string; partnerId: string }> {
  const { userId, partnerId, jokerBookerId, blamedIds } = input;
  if (!jokerBookerId) return [];
  // Le joker est déjà sur cette ligne : le remplacer par lui-même ne changerait rien.
  if (userId === jokerBookerId || partnerId === jokerBookerId) return [];

  const blamed = new Set(blamedIds);
  /** Joker en partenaire, titulaire inchangé — valable si le titulaire est inscrit. */
  const replacePartner = { replaced: partnerId, userId, partnerId: jokerBookerId };
  /** Partenaire promu titulaire, joker en partenaire — pour un titulaire refusé. */
  const promotePartner = { replaced: userId, userId: partnerId, partnerId: jokerBookerId };

  if (blamed.size === 0) return [replacePartner, promotePartner];
  if (blamed.has(userId) && blamed.has(partnerId)) return [];
  return blamed.has(partnerId) ? [replacePartner] : [promotePartner];
}

/** Candidat de remplacement à la réservation réelle : une tentative `reserve_slot` par candidat. */
export interface BookingSubstitutionCandidate {
  /** Pour un `swap` : l'ancien joueur principal ; `by` est alors le nouveau (l'ancien partenaire). */
  replaced: string;
  by: string;
  kind: "substitute" | "joker" | "swap";
  userId: string;
  partnerId: string;
}

/**
 * Cascade de remplacement **à la réservation réelle**, même ordre que l'attribution des noms au plan
 * (slotNames.ts) : les prête-noms disponibles d'abord, dans l'ordre, puis le joker.
 * Un prête-nom est un joueur ordinaire : il peut prendre la place refusée, titulaire ou
 * partenaire. Le joker reste partenaire uniquement (le partenaire valide est promu titulaire).
 *
 * Le joker peut lui-même être le joueur refusé (crédits TeamR épuisés — cas réel du
 * 2026-09-08) : il est alors remplacé par un prête-nom et n'est plus reproposé. Sans fautif
 * désigné (quota TeamR), chaque nom est tenté en partenaire puis en titulaire, `reserve_slot`
 * étant atomique.
 *
 * Refus `NO_TEAMR_TOKEN_FOR_USER` du joueur principal : l'**inversion de la paire** est tentée en
 * tête (le partenaire n'a pas besoin de token), sauf si le partenaire est le joker, qui ne peut
 * pas être joueur principal (ADR-024).
 */
export function bookingSubstitutionCandidates(
  input: SubstitutionCandidateInput & { substituteIds: readonly string[]; reason?: string | null },
): BookingSubstitutionCandidate[] {
  const { userId, partnerId, jokerBookerId, blamedIds } = input;
  const blamed = new Set(blamedIds);
  const subs = input.substituteIds.filter((sub) => sub !== userId && sub !== partnerId);
  if (blamed.has(userId) && blamed.has(partnerId)) {
    // Les deux places sont à pourvoir (même logique qu'au plan, un prête-nom par rôle) : deux
    // prête-noms distincts, puis un prête-nom titulaire avec le joker en partenaire. `replaced`
    // porte le titulaire : la ligne entière change de noms, c'est lui qu'on cite.
    const candidates: BookingSubstitutionCandidate[] = [];
    for (const first of subs) {
      for (const second of subs) {
        if (second !== first) candidates.push({ replaced: userId, by: first, kind: "substitute", userId: first, partnerId: second });
      }
    }
    if (jokerBookerId && userId !== jokerBookerId && partnerId !== jokerBookerId) {
      for (const sub of subs) candidates.push({ replaced: userId, by: sub, kind: "substitute", userId: sub, partnerId: jokerBookerId });
    }
    return candidates;
  }
  const roles: Array<"partnerId" | "userId"> =
    blamed.size === 0 ? ["partnerId", "userId"] : blamed.has(partnerId) ? ["partnerId"] : ["userId"];
  const withRole = (role: "partnerId" | "userId", by: string, kind: BookingSubstitutionCandidate["kind"]) =>
    role === "partnerId"
      ? { replaced: partnerId, by, kind, userId, partnerId: by }
      : { replaced: userId, by, kind, userId: by, partnerId };

  const candidates: BookingSubstitutionCandidate[] = [];
  for (const sub of subs) {
    for (const role of roles) candidates.push(withRole(role, sub, "substitute"));
  }
  for (const c of substitutionCandidates({ userId, partnerId, jokerBookerId, blamedIds })) {
    candidates.push({ ...c, by: jokerBookerId!, kind: "joker" });
  }
  // `jokerBookerId` est ici le joker utilisable (`usableJoker`, announce.ts), `null` s'il est connu à
  // sec : une ligne A + joker à sec refusée sans token proposerait donc joker + A (interdit,
  // ADR-024), d'où la garde sur le joker de la règle. Cas inatteignable aujourd'hui (un joker à sec
  // envoie la ligne dans le chemin `knownRefusal` : cascade lancée avec la raison de quota connue,
  // donc sans swap) ; si ce chemin change, passer le joker de la règle à cette garde
  // (`substituteIds` ne suffit pas).
  const swap: BookingSubstitutionCandidate[] =
    input.reason === NO_TEAMR_TOKEN_FOR_USER && blamed.has(userId) && !blamed.has(partnerId) && partnerId !== jokerBookerId
      ? [{ replaced: userId, by: partnerId, kind: "swap", userId: partnerId, partnerId: userId }]
      : [];
  return [...swap, ...candidates];
}

export interface JokerSubstitution {
  sessionId: string;
  slotTime: string;
  replacedUserId: string;
  /** Nom porté par TeamR à la place du joueur remplacé : le joker, ou un prête-nom (`kind`). */
  jokerBookerId: string;
  /** Absent sur les entrées historiques (toujours le joker). `swap` : paire inversée, `jokerBookerId` est le nouveau joueur principal. */
  kind?: "substitute" | "joker" | "swap";
  reason: string;
}

const REASON_LABELS: Record<string, string> = {
  PLAYER_NOT_REGISTERED: "pas réinscrit pour la saison",
  NO_TEAMR_TOKEN_FOR_USER: "pas de token TeamR",
};

/** Ligne lisible pour Telegram / la synthèse WhatsApp. */
export function formatSubstitution(
  substitution: JokerSubstitution,
  displayName: (userId: string) => string,
): string {
  if (substitution.kind === "swap") {
    return `${substitution.slotTime} : rôles inversés : ${displayName(substitution.jokerBookerId)} joueur principal (pas de token pour ${displayName(substitution.replacedUserId)})`;
  }
  const motif = REASON_LABELS[substitution.reason] ?? "quota de réservations atteint";
  const role = substitution.kind === "substitute" ? "prête-nom" : "joker";
  return `${substitution.slotTime} : ${displayName(substitution.replacedUserId)} (${motif}) → réservé au nom du ${role} ${displayName(substitution.jokerBookerId)}`;
}
