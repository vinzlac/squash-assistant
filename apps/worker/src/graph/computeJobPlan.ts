import { listAvailability, listBookableHolders, listMyReservationsOnDate, type AvailabilitySlot } from "../mcp/resaSquash.js";
import { loadPlaySlotsConfig } from "../planning/loadPlayerPlaySlots.js";
import { planJobBookings } from "../planning/planJob.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { AvailableSlot } from "../planning/courtAssignment.js";
import type { BookingRule } from "@squash-assistant/db/schema";
import type { GraphDependencies } from "./dependencies.js";
import type { BookingPlanGroup } from "./state.js";
import { resolveLiveJokerBookerId } from "./nodes/announce.js";
import { fetchUnregisteredPlayerIds } from "../mcp/accountMembers.js";

function toAvailableSlot(slot: AvailabilitySlot): AvailableSlot {
  return { sessionId: slot.id, court: slot.court, beginTime: slot.time, endTime: slot.endTime };
}

/**
 * Joueurs ayant un token TeamR actif, ou `null` si la liste est inconnue (outil absent, erreur,
 * forme invalide, titulaire de la clé absent : plan sans contrainte de token). Même principe
 * best-effort que `fetchUnregisteredPlayerIds` ; le rattrapage à la réservation (D5) reste le
 * filet. Jamais de token ni de liste dans les logs : seulement sa taille ou la raison du rejet.
 */
export async function fetchBookableHolderIds(
  client: Client,
  apiUserId: string,
): Promise<ReadonlySet<string> | null> {
  try {
    const ids = (await listBookableHolders(client))?.userIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      console.warn("[computeJobPlan] liste des joueurs avec token invalide : plan sans contrainte de token");
      return null;
    }
    if (!ids.includes(apiUserId)) {
      console.warn(
        `[computeJobPlan] liste des joueurs avec token sans le titulaire de la clé (${ids.length} ids) : plan sans contrainte de token`,
      );
      return null;
    }
    return new Set(ids);
  } catch (err) {
    console.warn(
      "[computeJobPlan] liste des joueurs avec token indisponible : plan sans contrainte de token",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

/**
 * Calcule le plan d'un job à partir de l'état courant du club : disponibilités, préférences de
 * temps de jeu, joueurs non réinscrits et joker live. Partagé entre l'étape 3 (bookSlots) et le
 * recalcul après refus d'un prête-nom ou du joker à la réservation (ADR-039 point 6), où
 * `excludedBookerIds` écarte les noms refusés par TeamR et `ownSlots` rend au plan les courts que
 * le job tient déjà.
 */
export async function computeJobPlan(
  deps: GraphDependencies,
  bookingRule: BookingRule,
  targetDate: string,
  confirmedPlayerIdsByTime: Record<string, string[]>,
  volunteerSubstituteIds: string[],
  excludedBookerIds: ReadonlySet<string> = new Set(),
  /** Courts déjà pris par ce job et réutilisables par le recalcul (TeamR les voit occupés). */
  ownSlots: readonly AvailableSlot[] = [],
): Promise<BookingPlanGroup[]> {
  const { availability } = await listAvailability(deps.resaSquash.client, targetDate, targetDate);
  const free = availability.flatMap((day) => day.slots.filter((s) => s.available).map(toAvailableSlot));
  const availableSlots = [...ownSlots.filter((o) => !free.some((f) => f.sessionId === o.sessionId)), ...free];
  const { userId: apiUserId } = await listMyReservationsOnDate(deps.resaSquash.client, targetDate);
  const bookableHolderIds = await fetchBookableHolderIds(deps.resaSquash.client, apiUserId);
  const playSlots = await loadPlaySlotsConfig(deps.db);
  // Statut de réinscription connu dès le plan : un joueur non réinscrit ne porte pas de nom TeamR
  // (ADR-024). Best-effort — si resa-squash est indisponible, la substitution de rattrapage à la
  // réservation reste le filet de sécurité.
  // Prête-noms fixes d'autres groupes compris (ADR-029 amendé) : un non réinscrit n'y porte aucun nom.
  const unregisteredPlayerIds = await fetchUnregisteredPlayerIds(deps.resaSquash.client, bookingRule.resaSquashGroupId);
  // Le joker est relu sur la règle live : l'état du graphe fige `bookingRule` au lancement du
  // sondage, et le configurer après coup doit prendre effet sur ce job (ADR-024).
  const ruleForPlan: BookingRule = { ...bookingRule, jokerBookerId: await resolveLiveJokerBookerId(deps, bookingRule) };

  return planJobBookings(
    ruleForPlan,
    targetDate,
    confirmedPlayerIdsByTime,
    volunteerSubstituteIds,
    availableSlots,
    apiUserId,
    { ...playSlots, excludedBookerIds, bookableHolderIds },
    unregisteredPlayerIds,
  );
}
