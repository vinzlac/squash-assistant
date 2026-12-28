import type { Database } from "@squash-assistant/db/client";
import { addJobRunQrPending, takeJobRunQrPending } from "../jobRuns.js";
import { getBookingQr } from "../mcp/resaSquash.js";
import { sendImage } from "../mcp/huddleBot.js";
import type { McpConnection } from "../mcp/client.js";
import { isWhatsappDisconnectedError } from "../mcp/whatsappDisconnected.js";
import { sendTelegramMessage, type TelegramConfig } from "../telegram/telegram.js";

/** Créneau réservé, réduit à ce qu'il faut pour choisir et retrouver son QR. */
export interface QrBookingCandidate {
  sessionId: string;
  court: number;
  slotTime: string;
}

/**
 * Un QR par court, celui du **premier créneau** (le plus tôt) sur ce court.
 * Une fois le court ouvert avec ce QR, les créneaux suivants sur le même court n'en ont pas
 * besoin — l'accès reste ouvert. Même règle que resa-squash (Q1 de son plan QR), pour que les
 * deux canaux envoient exactement les mêmes images.
 */
export function selectQrBookings(bookings: QrBookingCandidate[]): QrBookingCandidate[] {
  const earliestByCourt = new Map<number, QrBookingCandidate>();
  for (const booking of bookings) {
    const current = earliestByCourt.get(booking.court);
    if (!current || booking.slotTime < current.slotTime) {
      earliestByCourt.set(booking.court, booking);
    }
  }
  return [...earliestByCourt.values()].sort((a, b) => a.court - b.court);
}

/**
 * Envoie sur WhatsApp le QR d'accès de chaque court réservé (un par court).
 *
 * L'URL renvoyée par resa-squash expire en quelques minutes : elle est donc demandée **ici**,
 * juste avant l'envoi, et jamais stockée. À n'appeler que le jour du match : TeamR ne génère le QR
 * que peu avant (2026-12-28).
 *
 * Entièrement best-effort : le QR est un confort, pas la réservation. Un court dont le QR
 * échoue (aucun token TeamR côté resa-squash, TeamR indisponible, envoi WhatsApp refusé) est
 * simplement sauté, sans jamais faire échouer l'annonce ou le rappel déjà envoyés.
 *
 * `pending` : courts à redemander, rien n'étant parti (QR pas prêt, resa-squash/TeamR en panne, WhatsApp
 * déconnecté). `lost` : courts abandonnés avec leur motif, à signaler. Un échec d'envoi ambigu y figure :
 * l'image a pu partir, on ne la double pas.
 */
export async function sendBookingQrCodes(
  deps: { resaSquash: McpConnection; huddleBot: McpConnection },
  jid: string,
  bookings: QrBookingCandidate[],
): Promise<{ sent: number; pending: QrBookingCandidate[]; lost: string[] }> {
  let sent = 0;
  const pending: QrBookingCandidate[] = [];
  const lost: string[] = [];
  for (const booking of selectQrBookings(bookings)) {
    const candidate = { sessionId: booking.sessionId, court: booking.court, slotTime: booking.slotTime };
    const label = `court ${booking.court} (${booking.slotTime})`;
    let qr: Awaited<ReturnType<typeof getBookingQr>>;
    try {
      qr = await getBookingQr(deps.resaSquash.client, booking.sessionId);
    } catch (err) {
      console.error(`[qr] QR non obtenu pour le court ${booking.court} (session ${booking.sessionId}) :`, err);
      pending.push(candidate);
      continue;
    }
    try {
      if (!qr.url) {
        if (qr.reason === "QR_PENDING") pending.push(candidate);
        else lost.push(`${label} : aucun QR (pas de token TeamR actif ou réservation inconnue)`);
        console.warn(
          `[qr] Aucun QR disponible pour le court ${booking.court} (session ${booking.sessionId}) :`,
          { found: qr.found, qrAvailable: qr.qrAvailable, reason: qr.reason },
        );
        continue;
      }
      await sendImage(deps.huddleBot.client, jid, qr.url, qr.caption);
      sent += 1;
    } catch (err) {
      console.error(`[qr] Échec envoi QR court ${booking.court} (session ${booking.sessionId}) :`, err);
      if (isWhatsappDisconnectedError(err)) pending.push(candidate);
      else lost.push(`${label} : envoi WhatsApp en échec (image peut-être partie)`);
    }
  }
  return { sent, pending, lost };
}

/**
 * Envoie les QR des courts, mémorise ceux à redemander pour le tick (`retryPendingQrs`) et signale les
 * abandons sur Telegram. Best-effort : le message qu'ils accompagnent est déjà parti, rien ici ne lève.
 */
export async function sendQrCodesWithRetry(
  deps: { db: Database; telegram: TelegramConfig; resaSquash: McpConnection; huddleBot: McpConnection },
  jobId: string,
  jid: string,
  bookings: QrBookingCandidate[],
): Promise<void> {
  try {
    // Un reste d'une étape précédente pour ces mêmes courts serait renvoyé en double par le tick.
    const previous = await takeJobRunQrPending(deps.db, jobId).catch((err) => {
      console.error(`[qr] lecture des QR en attente du job ${jobId} échouée :`, err);
      return [];
    });
    const kept = previous.filter((p) => p.jid !== jid || !bookings.some((b) => b.sessionId === p.sessionId));
    const { pending, lost } = await sendBookingQrCodes(deps, jid, bookings);
    const toRetry = [...kept, ...pending.map((b) => ({ jid, ...b }))];
    if (toRetry.length > 0) {
      await addJobRunQrPending(deps.db, jobId, toRetry).catch((err) => {
        console.error(`[qr] mémorisation des QR à redemander du job ${jobId} échouée :`, err);
        lost.push(...toRetry.map((b) => `court ${b.court} (${b.slotTime}) : non mémorisé, ne sera pas redemandé`));
      });
    }
    if (lost.length > 0) {
      await sendTelegramMessage(deps.telegram, `QR d'accès non envoyé — ${lost.join(" ; ")}. À ouvrir dans l'application TeamR.`);
    }
  } catch (err) {
    console.error(`[qr] envoi des QR du job ${jobId} échoué :`, err);
  }
}
