import type { Database } from "@squash-assistant/db/client";
import type { JobRun } from "@squash-assistant/db/schema";
import { sendQrCodesWithRetry, type QrBookingCandidate } from "../graph/bookingQr.js";
import { parseTeamrTime } from "../graph/capacityPlanning.js";
import { listJobRunsWithQrPending, takeJobRunQrPending } from "../jobRuns.js";
import type { McpConnection } from "../mcp/client.js";
import { sendTelegramMessage, type TelegramConfig } from "../telegram/telegram.js";
import { parisMinutesNow } from "./startReminder.js";
import { computeTargetDate } from "./weekKey.js";

export interface PendingQrDeps {
  db: Database;
  telegram: TelegramConfig;
  huddleBot: McpConnection;
  resaSquash: McpConnection;
}

/** Tick à la minute : redemande les QR manquants jusqu'au début de leur créneau, puis prévient sur Telegram. */
export async function retryPendingQrs(now: Date, deps: PendingQrDeps): Promise<void> {
  for (const job of await listJobRunsWithQrPending(deps.db)) {
    try {
      await retryJobQrs(job, now, deps);
    } catch (err) {
      console.error(`[qr] nouvel essai des QR du job ${job.id} échoué :`, err);
    }
  }
}

async function retryJobQrs(job: JobRun, now: Date, deps: PendingQrDeps): Promise<void> {
  // La liste du tick peut être périmée : seul compte ce qui est retiré ici, sous verrou.
  const pending = await takeJobRunQrPending(deps.db, job.id);
  const today = computeTargetDate(now, 0);
  const started = (b: QrBookingCandidate): boolean =>
    job.targetDate < today || (job.targetDate === today && (parseTeamrTime(b.slotTime) ?? 0) <= parisMinutesNow(now));

  const upcoming = pending.filter((b) => !started(b));
  for (const jid of new Set(upcoming.map((b) => b.jid))) {
    const bookings = upcoming.filter((b) => b.jid === jid).map(({ sessionId, court, slotTime }) => ({ sessionId, court, slotTime }));
    await sendQrCodesWithRetry(deps, job.id, jid, bookings);
  }

  const lost = pending.filter(started);
  if (lost.length === 0) return;
  const courts = lost.map((b) => `court ${b.court} (${b.slotTime})`).join(", ");
  await sendTelegramMessage(
    deps.telegram,
    `[${job.bookingRuleId}] QR d'accès jamais obtenu pour le ${job.targetDate} : ${courts} — à ouvrir dans l'application TeamR.`,
  );
}
