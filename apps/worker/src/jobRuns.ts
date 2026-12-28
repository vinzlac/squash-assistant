import { and, desc, eq, gte, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { Database } from "@squash-assistant/db/client";
import type { PendingQr } from "@squash-assistant/db/rosterTypes";
import { jobRuns, type BookingRule, type JobRun } from "@squash-assistant/db/schema";
import { parisCalendarDayBoundsUtc } from "./scheduler/weekKey.js";

export function threadIdForJob(bookingRuleId: string, jobId: string): string {
  return `${bookingRuleId}:${jobId}`;
}

/**
 * Fige `rule` dans `ruleSnapshot` à la création du job — traçabilité si la règle est éditée après
 * coup (ADR-014). `auto` distingue un job créé par le scheduler (déclenchement automatique du
 * sondage) d'un job créé
 * manuellement depuis l'UI — affiché dans l'historique des jobs.
 */
export async function createJobRun(db: Database, rule: BookingRule, targetDate: string, auto: boolean): Promise<JobRun> {
  const [job] = await db
    .insert(jobRuns)
    .values({
      bookingRuleId: rule.id,
      targetDate,
      candidateStartTimes: rule.candidateStartTimes,
      ruleSnapshot: rule,
      auto,
    })
    .returning();
  return job;
}

export async function listJobRuns(db: Database, bookingRuleId: string): Promise<JobRun[]> {
  return db.select().from(jobRuns).where(eq(jobRuns.bookingRuleId, bookingRuleId)).orderBy(desc(jobRuns.createdAt));
}

export async function getJobRunById(db: Database, bookingRuleId: string, jobId: string): Promise<JobRun | undefined> {
  const [job] = await db
    .select()
    .from(jobRuns)
    .where(and(eq(jobRuns.bookingRuleId, bookingRuleId), eq(jobRuns.id, jobId)));
  return job;
}

/** Utilisé par le cron pour éviter de renvoyer un 2e sondage si le déclenchement automatique du sondage se produit deux fois pour la même date cible. */
export async function findActiveJobRunForDate(
  db: Database,
  bookingRuleId: string,
  targetDate: string,
): Promise<JobRun | undefined> {
  const [job] = await db
    .select()
    .from(jobRuns)
    .where(and(eq(jobRuns.bookingRuleId, bookingRuleId), eq(jobRuns.targetDate, targetDate), isNull(jobRuns.cancelledAt)))
    .orderBy(desc(jobRuns.createdAt));
  return job;
}

/**
 * Job actif de la règle dont le sondage a été lancé (`createdAt`, date calendaire Europe/Paris)
 * à `dateStr` — utilisé par le rappel J+1 (`triggerNextDayReminder`), ancré sur la date de
 * lancement du sondage/réservation, pas sur `targetDate` (la date du match, ~J+7).
 */
export async function findActiveJobRunCreatedOnDate(
  db: Database,
  bookingRuleId: string,
  dateStr: string,
): Promise<JobRun | undefined> {
  const { start, end } = parisCalendarDayBoundsUtc(dateStr);
  const [job] = await db
    .select()
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.bookingRuleId, bookingRuleId),
        gte(jobRuns.createdAt, start),
        lt(jobRuns.createdAt, end),
        isNull(jobRuns.cancelledAt),
      ),
    )
    .orderBy(desc(jobRuns.createdAt));
  return job;
}

export async function setJobRunPollInfo(
  db: Database,
  jobId: string,
  pollRequestId: string,
  pollMsgId: string | undefined,
): Promise<void> {
  await db.update(jobRuns).set({ pollRequestId, pollMsgId: pollMsgId ?? null }).where(eq(jobRuns.id, jobId));
}

export async function setJobRunAnnounceInfo(
  db: Database,
  jobId: string,
  announce: { msgId: string; jid: string } | null,
): Promise<void> {
  await db
    .update(jobRuns)
    .set({ announceMsgId: announce?.msgId ?? null, announceJid: announce?.jid ?? null })
    .where(eq(jobRuns.id, jobId));
}

/** Dernière annonce encore épinglée de la règle (hors job courant) — à désépingler au sondage suivant. */
export async function findPreviousPinnedAnnounce(
  db: Database,
  bookingRuleId: string,
  excludeJobId: string,
): Promise<{ jobId: string; msgId: string; jid: string } | undefined> {
  const [job] = await db
    .select({ jobId: jobRuns.id, msgId: jobRuns.announceMsgId, jid: jobRuns.announceJid })
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.bookingRuleId, bookingRuleId),
        ne(jobRuns.id, excludeJobId),
        isNotNull(jobRuns.announceMsgId),
        isNotNull(jobRuns.announceJid),
      ),
    )
    .orderBy(desc(jobRuns.createdAt))
    .limit(1);
  return job?.msgId && job.jid ? { jobId: job.jobId, msgId: job.msgId, jid: job.jid } : undefined;
}

/**
 * Clôture du sondage (spec 2026-10-09), écrite AVANT `delete_message` et remise à null si la
 * suppression échoue. L'appelant passe `new Date()` (côté Drizzle, jamais `now()` SQL).
 */
export async function setJobRunPollClosedAt(db: Database, jobId: string, closedAt: Date | null): Promise<void> {
  await db.update(jobRuns).set({ pollClosedAt: closedAt }).where(eq(jobRuns.id, jobId));
}

export async function setJobRunRecapInfo(
  db: Database,
  jobId: string,
  recap: { msgId: string; jid: string } | null,
): Promise<void> {
  await db
    .update(jobRuns)
    .set({ recapMsgId: recap?.msgId ?? null, recapJid: recap?.jid ?? null })
    .where(eq(jobRuns.id, jobId));
}

/** Dernier récap encore épinglé de la règle (hors job courant) — à désépingler au sondage suivant. */
export async function findPreviousPinnedRecap(
  db: Database,
  bookingRuleId: string,
  excludeJobId: string,
): Promise<{ jobId: string; msgId: string; jid: string } | undefined> {
  const [job] = await db
    .select({ jobId: jobRuns.id, msgId: jobRuns.recapMsgId, jid: jobRuns.recapJid })
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.bookingRuleId, bookingRuleId),
        ne(jobRuns.id, excludeJobId),
        isNotNull(jobRuns.recapMsgId),
        isNotNull(jobRuns.recapJid),
      ),
    )
    .orderBy(desc(jobRuns.createdAt))
    .limit(1);
  return job?.msgId && job.jid ? { jobId: job.jobId, msgId: job.msgId, jid: job.jid } : undefined;
}

/**
 * Dernier job de la règle (hors job courant) dont il reste quelque chose à nettoyer au sondage
 * suivant : roster publié, orphelin à désépingler, ou sondage conservé encore épinglé (mode roster).
 */
export async function findPreviousJobWithRoster(
  db: Database,
  bookingRuleId: string,
  excludeJobId: string,
): Promise<JobRun | undefined> {
  const [job] = await db
    .select()
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.bookingRuleId, bookingRuleId),
        ne(jobRuns.id, excludeJobId),
        or(
          isNotNull(jobRuns.rosterMsgId),
          isNotNull(jobRuns.rosterOrphan),
          and(isNotNull(jobRuns.pollMsgId), isNull(jobRuns.pollUnpinnedAt), isNotNull(jobRuns.rosterPhoto)),
        ),
      ),
    )
    .orderBy(desc(jobRuns.createdAt))
    .limit(1);
  return job;
}

/**
 * Récaps épinglés à examiner par le tick à la minute : match aujourd'hui ou passé (rattrapage),
 * ou job annulé dont le désépinglage immédiat a échoué. Aucun filtre sur la règle (désactivée,
 * rappel désactivé) : un récap épinglé doit toujours finir désépinglé.
 */
export async function listJobRunsWithPinnedRecap(db: Database, upToDate: string): Promise<JobRun[]> {
  return db
    .select()
    .from(jobRuns)
    .where(
      and(
        isNotNull(jobRuns.recapMsgId),
        isNotNull(jobRuns.recapJid),
        or(lte(jobRuns.targetDate, upToDate), isNotNull(jobRuns.cancelledAt)),
      ),
    );
}

/**
 * Annule un job. `opts` renseigné par la cascade « PUC fermé » (cause lisible + fermeture
 * d'origine) ; absent pour l'annulation manuelle du sondage depuis l'UI.
 */
export async function cancelJobRun(
  db: Database,
  jobId: string,
  opts?: { reason: string; clubClosureId: string },
): Promise<JobRun | undefined> {
  const [job] = await db
    .update(jobRuns)
    .set({
      cancelledAt: new Date(),
      cancelReason: opts?.reason ?? null,
      clubClosureId: opts?.clubClosureId ?? null,
    })
    .where(eq(jobRuns.id, jobId))
    .returning();
  return job;
}

/** Marque le rappel J+1 comme envoyé pour ce job — anti-doublon si le cron retick avant redémarrage propre. */
export async function markNextDayReminderSent(db: Database, jobId: string): Promise<void> {
  await db.update(jobRuns).set({ nextDayReminderSentAt: new Date() }).where(eq(jobRuns.id, jobId));
}

/**
 * Réserve l'envoi du rappel avant le match (ADR-036) : seul l'appelant qui obtient la ligne
 * envoie — anti-doublon entre ticks qui se chevauchent et entre pods (déploiement progressif).
 */
export async function claimStartReminder(db: Database, jobId: string): Promise<boolean> {
  const rows = await db
    .update(jobRuns)
    .set({ startReminderSentAt: new Date() })
    .where(and(eq(jobRuns.id, jobId), isNull(jobRuns.startReminderSentAt)))
    .returning({ id: jobRuns.id });
  return rows.length > 0;
}

/** Annule la réservation après un échec de `sendMessage` — le tick suivant réessaiera. */
export async function releaseStartReminder(db: Database, jobId: string): Promise<void> {
  await db.update(jobRuns).set({ startReminderSentAt: null }).where(eq(jobRuns.id, jobId));
}

/** Ajoute des QR à redemander, sans écraser ceux qu'une autre étape aurait mémorisés entre-temps. */
export async function addJobRunQrPending(db: Database, jobId: string, items: PendingQr[]): Promise<void> {
  await db
    .update(jobRuns)
    .set({ qrPending: sql`coalesce(${jobRuns.qrPending}, '[]'::jsonb) || ${JSON.stringify(items)}::jsonb` })
    .where(eq(jobRuns.id, jobId));
}

/** Jobs non annulés ayant des QR à redemander. */
export async function listJobRunsWithQrPending(db: Database): Promise<JobRun[]> {
  return db.select().from(jobRuns).where(and(isNotNull(jobRuns.qrPending), isNull(jobRuns.cancelledAt)));
}

/**
 * Retire et renvoie les QR à redemander (verrou de ligne : un seul tick ou pod les obtient, jamais deux
 * images). Vide si un autre les a déjà pris ou si le job est annulé.
 */
export async function takeJobRunQrPending(db: Database, jobId: string): Promise<PendingQr[]> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ qrPending: jobRuns.qrPending })
      .from(jobRuns)
      .where(and(eq(jobRuns.id, jobId), isNotNull(jobRuns.qrPending), isNull(jobRuns.cancelledAt)))
      .for("update");
    if (!row?.qrPending) return [];
    await tx.update(jobRuns).set({ qrPending: null }).where(eq(jobRuns.id, jobId));
    return row.qrPending;
  });
}

/**
 * Modifie la date cible / les heures candidates d'un job pas encore démarré
 * (mode manuel — avant l'envoi du sondage). Ne touche jamais la règle elle-même.
 */
export async function updateJobRunSchedule(
  db: Database,
  jobId: string,
  targetDate: string,
  candidateStartTimes: string[],
): Promise<JobRun | undefined> {
  const [job] = await db
    .update(jobRuns)
    .set({ targetDate, candidateStartTimes })
    .where(eq(jobRuns.id, jobId))
    .returning();
  return job;
}
