import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { callTool, connectMcpClient, type McpConnection } from "./client.js";

export interface ServerInfo {
  version: string;
  environment: string;
  time: { utcIso: string; displayIso: string; displayCalendarYmd: string };
}

export interface AvailabilityUser {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  yes: boolean;
}

/** Reflète le payload réel de list_availability côté resa-squash (app/types/reservation.ts) — pas de transformation de champs. */
export interface AvailabilitySlot {
  id: string;
  court: number;
  time: string;
  endTime: string;
  date: string;
  participants: number;
  available: boolean;
  users: AvailabilityUser[];
}

export interface Favorite {
  userId: string;
  /** Pseudo du joueur (resa-squash ADR-018) — absent d'un serveur MCP antérieur au pseudo. */
  nickname?: string | null;
  /** null si le licencié n'est pas (ou plus) connu localement côté resa-squash. */
  firstName: string | null;
  lastName: string | null;
  /** false = pas réinscrit pour la saison, donc non réservable (resa-squash ADR-011). */
  isRegistered?: boolean;
  deletedAt?: string | null;
}

export interface GroupSummary {
  groupId: string;
  label: string;
  myRole: string;
  memberCount: number;
  isOwner: boolean;
  recurringWeekday: number | null;
  recurringStartTime: string | null;
  bookingMinSlotsPerPlayer: number;
  bookingMaxSlotsPerPlayer: number;
}

export interface GroupMember {
  group_id: string;
  user_id: string;
  licensee_id: string;
  added_at: string;
  role: string;
  first_name: string;
  last_name: string;
  /** Pseudo du joueur (resa-squash ADR-018) — absent d'un serveur MCP antérieur au pseudo. */
  nickname?: string | null;
  phone?: string;
  /** false = licencié non réinscrit pour la saison, donc non réservable (resa-squash ADR-011). */
  isRegistered?: boolean;
  deleted_at?: string | null;
}

export interface PlayerLookup {
  found: boolean;
  userId?: string;
  firstName?: string;
  lastName?: string;
  /** Pseudo du joueur (resa-squash ADR-018) — absent d'un serveur MCP antérieur au pseudo. */
  nickname?: string | null;
}

export interface Reservation {
  sessionId: string;
  userId: string;
  partnerId?: string;
  court: number;
  beginTime: string;
  endTime: string;
  date: string;
  groupId?: string | null;
}

/** Joueurs réels d'un même court (rotateurs compris) et les sessions réservées pour eux — compteur de l'annonce (spec 2026-10-09 §4.2). */
export interface CourtGroup {
  members: string[];
  sessionIds: string[];
}

export interface GroupBookingPlan {
  dryRun: boolean;
  proposedBookings: Array<{
    sessionId: string;
    court: number;
    userId: string;
    partnerId?: string;
    groupId?: string | null;
    slotTime: string;
    slotEndTime: string;
    startDate?: string;
    /** Ligne d'un joueur seul au club : jamais de joker à la réservation. */
    solo?: boolean;
  }>;
  warnings: string[];
  meta: {
    courtsNeeded: number;
    roundsPlanned: number;
    dryRun: boolean;
    groupLabel: string;
    recurringWeekday: number;
    recurringStartTime: string;
    slotsPerPlayer: number;
    groupMinSlotsPerPlayer: number;
    groupMaxSlotsPerPlayer: number;
    pairCount: number;
    rotatingPlayerIds?: string[];
    /** Absent des checkpoints antérieurs au 2026-10-09 ; `[]` pour un plan sans court. */
    courtGroups?: CourtGroup[];
  };
}

export function connectResaSquash(url: string, apiKey: string): Promise<McpConnection> {
  return connectMcpClient("resa-squash", url, apiKey);
}

export function serverInfo(client: Client, timeZone?: string): Promise<ServerInfo> {
  return callTool(client, "server_info", { timeZone });
}

export function listAvailability(
  client: Client,
  dateFrom: string,
  dateTo: string,
  courts?: number[],
): Promise<{ dateFrom: string; dateTo: string; availability: Array<{ date: string; slots: AvailabilitySlot[] }> }> {
  return callTool(client, "list_availability", { dateFrom, dateTo, courts });
}

/**
 * Favoris du compte de la clé API. resa-squash masque par défaut les joueurs non réinscrits
 * (non réservables) — `includeUnregistered` pour les voir quand même. Voir resa-squash ADR-011.
 */
export function listMyFavorites(
  client: Client,
  includeUnregistered = false,
): Promise<{ favorites: Favorite[]; unregisteredCount?: number }> {
  return callTool(client, "list_my_favorites", { includeUnregistered });
}

export function listMyGroups(client: Client): Promise<{ groups: GroupSummary[] }> {
  return callTool(client, "list_my_groups");
}

export function listGroupMembers(
  client: Client,
  groupId: string,
  includePhones = false,
): Promise<{ members: GroupMember[] }> {
  return callTool(client, "list_group_members", { groupId, includePhones });
}

export function lookupPlayerByPhone(client: Client, phone: string): Promise<PlayerLookup> {
  return callTool(client, "lookup_player_by_phone", { phone });
}

export function listMyReservations(
  client: Client,
  fromDate?: string,
): Promise<{ reservations: Reservation[] }> {
  return callTool(client, "list_my_reservations", { fromDate });
}

export function listMyReservationsOnDate(
  client: Client,
  onDate: string,
  timeZone = "Europe/Paris",
): Promise<{ userId: string; onDate: string; timeZone: string; reservations: Reservation[] }> {
  return callTool(client, "list_my_reservations_on_date", { onDate, timeZone });
}

export function listReservationsForGroupOnDate(
  client: Client,
  groupId: string,
  onDate: string,
  timeZone = "Europe/Paris",
): Promise<{ reservations: Reservation[] }> {
  return callTool(client, "list_reservations_for_group_on_date", { groupId, onDate, timeZone });
}

export function listAllReservationsOnDate(
  client: Client,
  onDate: string,
  courts?: number[],
): Promise<{ reservations: Reservation[] }> {
  return callTool(client, "list_all_reservations_on_date", { onDate, courts });
}

/**
 * Ids des joueurs ayant un token TeamR actif sur resa-squash. Ids seulement, jamais de token ;
 * la validation de la forme de la réponse (D3) est faite par l'appelant.
 */
export function listBookableHolders(client: Client): Promise<{ userIds: string[] }> {
  return callTool(client, "list_bookable_holders");
}


export interface ReserveSlotParams {
  sessionId: string;
  userId: string;
  partnerId: string;
  startDate: string;
  groupId?: string | null;
}

/**
 * Passe-droit resa-squash (ADR-013 côté resa-squash) : sans `force`, un ADMIN/POWER_USER qui
 * réserve au-delà de `J + lead_days` obtient une *planification* (prise différée à H) au lieu
 * d'une réservation. squash-assistant porte lui-même la logique métier du « quand réserver »
 * (décision M jours avant la cible, ADR-030) : il réserve donc TOUJOURS en direct — voir ADR-031.
 */
const FORCE_DIRECT_BOOKING = true;

export function reserveSlot(client: Client, params: ReserveSlotParams): Promise<Reservation> {
  return callTool(client, "reserve_slot", { ...params, force: FORCE_DIRECT_BOOKING });
}

/**
 * URL **éphémère** (quelques minutes, cf. `expiresAt`) servant l'image PNG du QR d'accès au
 * club pour une réservation existante. À consommer immédiatement (send_image) et jamais à
 * stocker : rappeler ce tool produit un lien neuf. `qrAvailable: false` = aucun joueur de la
 * paire n'a de token TeamR actif côté resa-squash, ou, avec `reason: "QR_PENDING"`, TeamR n'a pas
 * encore généré le QR (il ne le fait que peu avant le match) — cas normaux, pas des erreurs.
 */
export function getBookingQr(
  client: Client,
  sessionId: string,
): Promise<{
  found: boolean;
  qrAvailable?: boolean;
  reason?: string;
  caption?: string;
  url?: string;
  expiresAt?: string;
  ttlSeconds?: number;
}> {
  return callTool(client, "get_booking_qr", { sessionId });
}

export function cancelReservation(
  client: Client,
  params: { sessionId: string; userId: string; partnerId: string },
): Promise<void> {
  return callTool(client, "cancel_reservation", { ...params });
}
