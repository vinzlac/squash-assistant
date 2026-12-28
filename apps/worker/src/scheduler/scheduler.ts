import { Command } from "@langchain/langgraph";
import type { Database } from "@squash-assistant/db/client";
import type { JobRun } from "@squash-assistant/db/schema";
import type { BookingRule } from "../config.js";
import type { PipelineGraph } from "../graph/buildGraph.js";
import type { PipelineStateType } from "../graph/state.js";
import { formatRelookupSummary, relookupUnresolvedVoters, type RelookupResult, type VotesSnapshot } from "../graph/unresolvedVoters.js";
import { resumeValueForTelegramGo } from "../graph/nodes/telegramGoResume.js";
import {
  buildBookingConfirmationMessage,
  fetchMemberNames,
  resolveConfirmationNotifyJid,
} from "../graph/nodes/announce.js";
import { countUnbookedConfirmedPlayersByTime, reservedBookings } from "../graph/unbookedPlayers.js";
import { sendQrCodesWithRetry } from "../graph/bookingQr.js";
import { getBookingRuleById, loadBookingRules } from "../bookingRules.js";
import { sendPollWithRetry } from "./pollRetry.js";
import {
  claimStartReminder,
  createJobRun,
  findActiveJobRunForDate,
  getJobRunById,
  listJobRuns,
  listJobRunsWithPinnedRecap,
  markNextDayReminderSent,
  releaseStartReminder,
  setJobRunRecapInfo,
  threadIdForJob,
} from "../jobRuns.js";
import type { McpConnection } from "../mcp/client.js";
import { computeLiveRosters } from "../roster/finalRoster.js";
import { rosterInscritsByTime } from "../roster/rosterMessage.js";
import { mergeRosterIdentities } from "../roster/rosterStore.js";
import { refreshVotesFromEvents } from "../roster/refreshVotes.js";
import { normalizePhone } from "../roster/voteLedger.js";
import type { Identities } from "@squash-assistant/db/rosterTypes";
import { sendMessage, unpinMessage } from "../mcp/huddleBot.js";
import { sendTelegramMessage, waitForGoConfirmation, type TelegramConfig } from "../telegram/telegram.js";
import { resolveCronDecisionPlan } from "./cronDecisionPlan.js";
import { retryPendingQrs } from "./pendingQr.js";
import { reloadScheduler, startCronRegistry } from "./cronRegistry.js";
import { isRecapUnpinDue, isRecapUnpinStale } from "./recapUnpin.js";
import { triggerRosterRefresh } from "./rosterTick.js";
import { START_REMINDER_REASONS, evaluateStartReminder, firstReservedSlotMinutes } from "./startReminder.js";
import { computeTargetDate } from "./weekKey.js";

export { reloadScheduler } from "./cronRegistry.js";
export { resolveCronDecisionPlan } from "./cronDecisionPlan.js";
export type { CronDecisionPlan } from "./cronDecisionPlan.js";

const GO_WAIT_TIMEOUT_MS = 4 * 60 * 60 * 1000; // 4h — large fenêtre pour répondre "go"
const TIMEZONE = "Europe/Paris";

interface RunnableGraphConfig {
  configurable: { thread_id: string };
}

export type PausedOn = "await-decision-window" | "await-plan-trigger" | "await-go" | "unknown";

/**
 * Étape courante du pipeline, dérivée de l'état LangGraph — sert à l'UI pour
 * afficher le pipeline visuel (4 étapes déclenchables : sondage, collecte des
 * votes, calcul du plan, confirmation+annonce) sans dupliquer la logique de
 * state machine côté UI. CollectVotes et BookSlots sont deux actions
 * déclenchables séparément (décision 2026-07-18) même si le cron
 * automatique continue de les enchaîner sans pause (cf. triggerCronDecision).
 */
export type PipelineStage =
  | "not-started"
  | "awaiting-decision"
  | "awaiting-plan"
  | "awaiting-go"
  | "error"
  | "finished-club-closed"
  | "finished-no-plan"
  | "finished-announced"
  | "finished-cancelled";

export interface RuleExecutionStatus {
  paused: boolean;
  pausedOn?: PausedOn;
  stage: PipelineStage;
  targetDate: string;
  values: Partial<PipelineStateType>;
  /**
   * Joueurs confirmés sans aucun créneau réservé, par heure votée (même compte que l'alerte de
   * l'étape 3 et l'annonce, unbookedPlayers.ts) — calculé ici pour que l'UI n'ait rien à recalculer.
   * Absent tant qu'il n'y a pas de plan, ou pour un ancien checkpoint sans `courtGroups`.
   */
  unbookedPlayersByTime?: Record<string, number>;
}

/**
 * `pausedOn === "unknown"` signifie qu'un nœud a été interrompu par une
 * exception (pas un `interrupt()` connu) et reste en attente de relance —
 * ne JAMAIS le confondre avec "finished-no-plan" (bookSlots a fini son
 * exécution et a légitimement décidé de ne rien proposer) : cette confusion
 * causait un job planté affiché comme terminé avec succès dans l'UI.
 */
export function computeStage(pausedOn: PausedOn | undefined, values: Partial<PipelineStateType>): PipelineStage {
  if (values.clubClosed) {
    return "finished-club-closed";
  }
  if (!values.pollRequestId) {
    return "not-started";
  }
  if (pausedOn === "await-decision-window") {
    return "awaiting-decision";
  }
  if (pausedOn === "await-plan-trigger") {
    return "awaiting-plan";
  }
  if (pausedOn === "await-go") {
    return "awaiting-go";
  }
  if (pausedOn === "unknown") {
    return "error";
  }
  const totalProposed = (values.bookingPlanGroups ?? []).reduce((n, g) => n + g.plan.proposedBookings.length, 0);
  if (totalProposed === 0) {
    return "finished-no-plan";
  }
  return values.goConfirmed ? "finished-announced" : "finished-cancelled";
}

function jobConfig(bookingRuleId: string, jobId: string): RunnableGraphConfig {
  return { configurable: { thread_id: threadIdForJob(bookingRuleId, jobId) } };
}

function isInterrupted(result: unknown): boolean {
  const interrupts = (result as { __interrupt__?: unknown[] } | undefined)?.__interrupt__;
  return Boolean(interrupts && interrupts.length > 0);
}

/**
 * Dérivé de `snapshot.next` (prochains nœuds à exécuter), pas de
 * `snapshot.tasks[].interrupts` : ce dernier ne reconstruit pas fiablement le
 * payload d'interrupt avec @langchain/langgraph-checkpoint-redis — les
 * données brutes existent bien dans Redis (vérifié manuellement), mais une
 * incohérence checkpoint_ns ("" vs "__empty__") entre le checkpoint et ses
 * checkpoint_write empêche leur jointure côté package. `next` reste fiable
 * et suffit à nos trois seuls points de pause (les nœuds barrière) — **plus**
 * `bookSlots` lui-même : `triggerRecomputePlan` utilise
 * `updateState(..., "waitForPlanTrigger")` avant de reprendre le graphe, ce qui fait pointer `next` directement sur
 * `["bookSlots"]` (le nœud réel, pas la barrière qui le précède) — vérifié
 * en confirmation, cf. checkpoint Redis. Sans ce cas, `bookSlots` retombait
 * sur "unknown" → stage "error" alors que rien n'avait planté.
 */
function pausedOnFromSnapshot(snapshot: Awaited<ReturnType<PipelineGraph["getState"]>>): PausedOn | undefined {
  const next = snapshot.next ?? [];
  if (next.includes("waitForDecisionWindow")) {
    return "await-decision-window";
  }
  if (next.includes("waitForPlanTrigger") || next.includes("bookSlots")) {
    return "await-plan-trigger";
  }
  if (next.includes("waitForGoConfirmation")) {
    return "await-go";
  }
  return next.length > 0 ? "unknown" : undefined;
}

/**
 * Un job = une exécution du pipeline pour une date cible donnée (cf.
 * packages/db/src/schema.ts, jobRuns). Une règle peut avoir plusieurs jobs en
 * parallèle (tests manuels multiples, ou un job cron + des jobs manuels côte
 * à côte) — le cron crée/retrouve son propre job par date cible pour rester
 * idempotent si les déclenchements auto (sondage / décision) tirent plusieurs fois le même jour.
 *
 * Les tâches cron sont tenues dans une registry (`cronRegistry`) pour pouvoir
 * être rechargées à chaud après édition d'une règle (sans redémarrer le pod).
 */
export function scheduleBookingRules(
  rules: BookingRule[],
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  huddleBot: McpConnection,
  resaSquash: McpConnection,
): void {
  startCronRegistry(rules, {
    graph,
    telegram,
    db,
    onPoll: (rule) => triggerCronSendPoll(rule, graph, telegram, db),
    onDecision: (rule) => triggerCronDecision(rule, graph, telegram, db),
    onConfirmation: (rule) => triggerBookingConfirmation(rule, graph, telegram, db, huddleBot, resaSquash),
    onStartReminderTick: (now) => runMinuteTick(now, graph, telegram, db, huddleBot, resaSquash),
  });
}

/**
 * Inscrits du roster courant par heure (spec §4.8) pour la confirmation et le rappel, avec la copie
 * de la règle prise par le job (P2-12). undefined si le job n'a pas de roster définitif (legacy) ou si
 * le calcul échoue : l'appelant garde alors le bloc « Oui au sondage » et le message part quand même.
 */
async function liveInscritsByTime(
  deps: { db: Database; resaSquash: McpConnection; telegram: TelegramConfig },
  job: JobRun,
  jobRule: BookingRule,
): Promise<Record<string, string[]> | undefined> {
  if (!job.rosterFinal) return undefined;
  try {
    const live = await computeLiveRosters(deps, job, jobRule, jobRule.name ?? jobRule.id);
    return live ? rosterInscritsByTime(live.rosters, live.identities) : undefined;
  } catch (err) {
    console.error(`[scheduler] inscrits du roster indisponibles pour le job ${job.id}, repli sur « Oui au sondage » :`, err);
    return undefined;
  }
}

/**
 * Confirmation WhatsApp des réservations, le jour de la décision (le jour où la
 * réservation est prise, `decisionDaysBefore`) à l'heure configurée
 * (`confirmationTime`). Destinataire : `confirmationNotifyWhatsappGroupJid`
 * (ADR-035, indépendant de l'annonce), sinon le groupe du sondage.
 * Idempotent via JobRun.nextDayReminderSentAt.
 */
export async function triggerBookingConfirmation(
  rule: BookingRule,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  huddleBot: McpConnection,
  resaSquash: McpConnection,
): Promise<void> {
  const targetDate = computeTargetDate(new Date(), rule.decisionDaysBefore);
  const job = await findActiveJobRunForDate(db, rule.id, targetDate);
  if (!job) return;
  if (job.nextDayReminderSentAt) return;

  const status = await getJobExecutionStatus(rule, job, graph);
  if (status.stage !== "finished-announced") {
    await sendTelegramMessage(
      telegram,
      `[${rule.id}] Confirmation non envoyée pour le ${targetDate} — le job n'est pas encore annoncé (étape 4).`,
    );
    return;
  }

  const memberNames = await fetchMemberNames(resaSquash, rule.resaSquashGroupId).catch(() => ({}));
  const inscritsByTime = await liveInscritsByTime({ db, resaSquash, telegram }, job, status.values.bookingRule ?? job.ruleSnapshot ?? rule);
  const message = buildBookingConfirmationMessage(
    rule,
    job.targetDate,
    status.values.bookingPlanGroups ?? [],
    status.values.confirmedPlayerIdsByTime ?? {},
    memberNames,
    status.values.dryRun === false,
    status.values.reservationFailures ?? [],
    "confirmation",
    inscritsByTime,
  );

  const notifyJid = resolveConfirmationNotifyJid(rule);
  await sendMessage(huddleBot.client, notifyJid, message);

  // TeamR ne génère le QR que peu avant le match : avant, c'est le rappel qui l'enverra.
  if (status.values.dryRun === false && job.targetDate === computeTargetDate(new Date(), 0)) {
    const bookings = reservedBookings(status.values.bookingPlanGroups ?? [], status.values.reservationFailures ?? []);
    await sendQrCodesWithRetry({ db, telegram, resaSquash, huddleBot }, job.id, notifyJid, bookings);
  }

  await markNextDayReminderSent(db, job.id);
  await sendTelegramMessage(
    telegram,
    `[${rule.id}] Confirmation des réservations envoyée pour le ${targetDate} (WhatsApp ${notifyJid}).`,
  );
}

/** Jobs déjà signalés sur Telegram (non annoncé / échec d'envoi) — un seul log par job, perdu au redémarrage. */
const startReminderLoggedJobIds = new Set<string>();

export function __resetStartReminderLogForTests(): void {
  startReminderLoggedJobIds.clear();
}

/** Stages d'un job resté bloqué avant l'annonce — seuls cas signalés sur Telegram le jour du match. */
const STUCK_STAGES: readonly PipelineStage[] = ["not-started", "awaiting-decision", "awaiting-plan", "awaiting-go", "error"];

async function logStartReminderOnce(telegram: TelegramConfig, jobId: string, text: string): Promise<void> {
  if (startReminderLoggedJobIds.has(jobId)) return;
  startReminderLoggedJobIds.add(jobId);
  await sendTelegramMessage(telegram, text);
}

/** Tick global à la minute (ADR-036) : rappel avant match, désépinglage du récap puis roster vivant, indépendants. */
async function runMinuteTick(
  now: Date,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  huddleBot: McpConnection,
  resaSquash: McpConnection,
): Promise<void> {
  await triggerStartReminders(now, graph, telegram, db, huddleBot, resaSquash).catch((err) => {
    console.error("[scheduler] tick rappel avant match échec :", err);
  });
  await triggerRecapUnpins(now, graph, telegram, db, huddleBot).catch((err) => {
    console.error("[scheduler] tick désépinglage du récap échec :", err);
  });
  await triggerRosterRefresh(now, graph, telegram, db, huddleBot, resaSquash).catch((err) => {
    console.error("[scheduler] tick du roster échec :", err);
  });
  await retryPendingQrs(now, { db, telegram, huddleBot, resaSquash }).catch((err) => {
    console.error("[scheduler] tick des QR manquants échec :", err);
  });
}

/** Jobs dont l'échec de désépinglage du récap a déjà été signalé — un seul Telegram par job (perdu au redémarrage). */
const recapUnpinLoggedJobIds = new Set<string>();

export function __resetRecapUnpinLogForTests(): void {
  recapUnpinLoggedJobIds.clear();
}

/**
 * Désépinglage du récap des inscrits (spec 2026-10-09 §2.3), à chaque tick : requête dédiée sur
 * `recap_msg_id`, sans filtre sur la règle (désactivée, rappel désactivé) ni sur l'annulation.
 * `recap_msg_id` n'est oublié que si le désépinglage a réussi.
 */
export async function triggerRecapUnpins(
  now: Date,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  huddleBot: McpConnection,
): Promise<void> {
  const today = computeTargetDate(now, 0);
  const jobs = await listJobRunsWithPinnedRecap(db, today);
  if (jobs.length === 0) return;
  const labels = new Map((await loadBookingRules(db)).map((r) => [r.id, r.name ?? r.id]));
  for (const job of jobs) {
    try {
      await unpinRecapIfDue(job, labels.get(job.bookingRuleId) ?? job.bookingRuleId, today, now, graph, telegram, db, huddleBot);
    } catch (err) {
      console.error(`[scheduler] désépinglage du récap « ${job.id} » échec :`, err);
    }
  }
}

async function unpinRecapIfDue(
  job: JobRun,
  ruleLabel: string,
  today: string,
  now: Date,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  huddleBot: McpConnection,
): Promise<void> {
  // Abandon : l'épinglage 7d a expiré, on oublie le récap sans appeler huddle-bot (spec 2026-10-09 §2.3).
  if (isRecapUnpinStale(job.targetDate, now)) {
    await setJobRunRecapInfo(db, job.id, null);
    return;
  }
  // L'état LangGraph n'est lu que le jour du match (seul cas où l'heure du premier créneau compte).
  const firstSlot = job.targetDate === today && !job.cancelledAt ? await firstReservedSlotOfJob(job, graph) : null;
  if (!isRecapUnpinDue({ targetDate: job.targetDate, firstReservedSlotMinutes: firstSlot, cancelled: Boolean(job.cancelledAt), now })) {
    return;
  }
  try {
    await unpinMessage(huddleBot.client, job.recapJid!, job.recapMsgId!);
  } catch (err) {
    if (recapUnpinLoggedJobIds.has(job.id)) return;
    recapUnpinLoggedJobIds.add(job.id);
    await sendTelegramMessage(
      telegram,
      `[${ruleLabel}] Désépinglage du récap échoué : ${(err as Error).message} — nouvel essai chaque minute.`,
    ).catch(() => {});
    return;
  }
  await setJobRunRecapInfo(db, job.id, null);
}

/** Premier créneau réservé (minutes Paris) d'un job annoncé, null sinon. */
async function firstReservedSlotOfJob(job: JobRun, graph: PipelineGraph): Promise<number | null> {
  const snapshot = await graph.getState(jobConfig(job.bookingRuleId, job.id));
  const values = (snapshot.values ?? {}) as Partial<PipelineStateType>;
  if (computeStage(pausedOnFromSnapshot(snapshot), values) !== "finished-announced") return null;
  return firstReservedSlotMinutes(values.bookingPlanGroups ?? [], values.reservationFailures ?? []);
}

/**
 * Rappel WhatsApp avant le match (ADR-036), appelé par le tick global chaque minute.
 * Réglages lus sur la règle live ; contenu du message construit avec la règle figée du job.
 * Réservation atomique de la ligne avant l'envoi : au plus un message par job.
 */
export async function triggerStartReminders(
  now: Date,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  huddleBot: McpConnection,
  resaSquash: McpConnection,
): Promise<void> {
  const today = computeTargetDate(now, 0);
  const rules = (await loadBookingRules(db)).filter((r) => r.enabled && r.startReminderEnabled);
  for (const rule of rules) {
    try {
      await sendStartReminderIfDue(rule, today, now, graph, telegram, db, huddleBot, resaSquash);
    } catch (err) {
      console.error(`[scheduler] rappel avant match « ${rule.id} » échec :`, err);
    }
  }
}

async function sendStartReminderIfDue(
  rule: BookingRule,
  today: string,
  now: Date,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  huddleBot: McpConnection,
  resaSquash: McpConnection,
): Promise<void> {
  const job = await findActiveJobRunForDate(db, rule.id, today);
  if (!job || job.startReminderSentAt) return;

  const status = await getJobExecutionStatus(rule, job, graph);
  const evaluation = evaluateStartReminder({ rule, job, isActiveJobForDate: true, status, now });
  if (evaluation.state === "skipped" && evaluation.reason === START_REMINDER_REASONS.notAnnounced) {
    // Log seulement si le job est resté bloqué — un job terminé sans annonce (rien à réserver,
    // pas de go, club fermé) est normal et ne doit pas faire de bruit chaque jour de match.
    if (!STUCK_STAGES.includes(status.stage)) return;
    await logStartReminderOnce(telegram, job.id, `[${rule.id}] Rappel avant match non envoyé pour le ${today} — job non annoncé (étape 4).`);
    return;
  }
  if (evaluation.state !== "due") return;
  const contentRule = status.values.bookingRule ?? job.ruleSnapshot ?? rule;
  const realBooking = status.values.dryRun === false;
  const memberNames = await fetchMemberNames(resaSquash, rule.resaSquashGroupId).catch(() => ({}));
  const inscritsByTime = await liveInscritsByTime({ db, resaSquash, telegram }, job, contentRule);
  const message = buildBookingConfirmationMessage(
    contentRule,
    job.targetDate,
    status.values.bookingPlanGroups ?? [],
    status.values.confirmedPlayerIdsByTime ?? {},
    memberNames,
    realBooking,
    status.values.reservationFailures ?? [],
    "start-reminder",
    inscritsByTime,
  );
  const notifyJid = resolveConfirmationNotifyJid(rule);

  // Tout ce qui peut échouer est construit avant la réservation : un échec ici laisse la ligne libre (nouvel essai au tick suivant).
  if (!(await claimStartReminder(db, job.id))) return;

  try {
    await sendMessage(huddleBot.client, notifyJid, message);
  } catch (err) {
    let releaseFailed = false;
    await releaseStartReminder(db, job.id).catch((releaseErr) => {
      releaseFailed = true;
      console.error(`[scheduler] rappel avant match « ${rule.id} » : libération de la réservation échouée :`, releaseErr);
    });
    const reason = (err as Error).message;
    const text = releaseFailed
      ? `[${rule.id}] Rappel avant match perdu pour le ${today} (${reason}) — réservation non libérée, plus d'essai possible.`
      : `[${rule.id}] Rappel avant match non envoyé pour le ${today} (${reason}) — nouvel essai chaque minute jusqu'au premier créneau.`;
    await logStartReminderOnce(telegram, job.id, text);
    return;
  }

  if (realBooking) {
    const bookings = reservedBookings(status.values.bookingPlanGroups ?? [], status.values.reservationFailures ?? []);
    await sendQrCodesWithRetry({ db, telegram, resaSquash, huddleBot }, job.id, notifyJid, bookings);
  }
  await sendTelegramMessage(telegram, `[${rule.id}] Rappel avant match envoyé pour le ${today} (WhatsApp ${notifyJid}).`);
}

async function triggerCronSendPoll(
  rule: BookingRule,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
): Promise<void> {
  const targetDate = computeTargetDate(new Date(), rule.pollDaysBefore);
  const existing = await findActiveJobRunForDate(db, rule.id, targetDate);
  if (existing) {
    // Job déjà créé (cron précédent, UI manuelle, etc.) — pas de 2e sondage.
    await sendTelegramMessage(
      telegram,
      `[${rule.id}] Job déjà actif pour le ${targetDate} (${existing.id}) — pollCron ignoré, pas de 2e sondage.`,
    );
    return;
  }
  const job = await createJobRun(db, rule, targetDate, true);
  // Relu à chaque relance : la règle ou le job (heures candidates) peuvent être édités pendant
  // la coupure, le sondage doit partir avec les valeurs du moment.
  const loadFresh = async () => ({
    rule: (await getBookingRuleById(db, rule.id)) ?? rule,
    job: (await getJobRunById(db, rule.id, job.id)) ?? job,
  });
  await sendPollWithRetry({
    label: `[${rule.id}] Sondage du ${targetDate}`,
    send: async () => {
      const fresh = await loadFresh();
      await triggerSendPoll(fresh.rule, fresh.job, graph, telegram, { reportErrors: false });
    },
    stillPending: async () => {
      const freshJob = await getJobRunById(db, rule.id, job.id);
      const freshRule = await getBookingRuleById(db, rule.id);
      if (!freshJob || freshJob.cancelledAt || !freshRule?.enabled) return false;
      // Sondage parti entre-temps (ex. relance manuelle depuis l'UI) : rien à relancer.
      const status = await getJobExecutionStatus(freshRule, freshJob, graph);
      return status.stage === "not-started";
    },
    notify: (text) => sendTelegramMessage(telegram, text),
  });
}

/**
 * Le cron de décision tire `decisionDaysBefore` jours avant la cible : comme le cron de
 * sondage est dérivé du même `targetWeekday`, les deux retombent sur la même targetDate
 * et retrouvent le même job — y compris quand N ≠ M (ADR-030). Si la règle a été modifiée
 * entre les deux (jour cible ou M), il peut n'y avoir aucun job : on logue et on s'arrête,
 * le job restant déclenchable à la main depuis l'UI.
 */
async function triggerCronDecision(
  rule: BookingRule,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
): Promise<void> {
  const targetDate = computeTargetDate(new Date(), rule.decisionDaysBefore);
  const job = await findActiveJobRunForDate(db, rule.id, targetDate);
  if (!job) {
    await sendTelegramMessage(telegram, `[${rule.id}] Aucun job actif pour le ${targetDate} — decisionCron ignoré.`);
    return;
  }

  const status = await getJobExecutionStatus(rule, job, graph);
  const plan = resolveCronDecisionPlan(status);

  // Enchaînement CollectVotes → BookSlots sans pause : la séparation en 2
  // actions (UI) ne s'applique pas au cycle auto, sauf si une étape a déjà
  // été faite (manuel ou tick précédent) — on saute alors avec un log Telegram.
  if (plan.kind === "skip-all") {
    await sendTelegramMessage(telegram, `[${rule.id}] ${plan.skipMessage} (job ${job.targetDate}).`);
    return;
  }
  if (plan.kind === "skip-collect-run-plan") {
    await sendTelegramMessage(telegram, `[${rule.id}] ${plan.skipMessage} (job ${job.targetDate}).`);
    await triggerPlan(rule, job, graph, telegram, db);
    return;
  }
  await triggerCollectVotes(rule, job, graph, telegram);
  await triggerPlan(rule, job, graph, telegram, db);
}

/** À appeler au démarrage : reprend l'attente du "go" pour tout job resté en pause pendant un redémarrage du pod. */
export async function recoverPendingGoWaits(
  rules: BookingRule[],
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
): Promise<void> {
  for (const rule of rules.filter((r) => r.enabled)) {
    const jobs = await listJobRuns(db, rule.id);
    for (const job of jobs) {
      if (job.cancelledAt) continue;
      const config = jobConfig(rule.id, job.id);
      const snapshot = await graph.getState(config);
      if (pausedOnFromSnapshot(snapshot) === "await-go") {
        await sendTelegramMessage(
          telegram,
          `[${rule.id}] Reprise après redémarrage : attente du "go" relancée (job du ${job.targetDate}).`,
        );
        void resumeAfterPlanInterrupt(rule, job, graph, telegram, config, db);
      }
    }
  }
}

/** Retourne l'état d'exécution courant d'un job donné — sert à l'API de déclenchement manuel. */
export async function getJobExecutionStatus(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
): Promise<RuleExecutionStatus> {
  const snapshot = await graph.getState(jobConfig(rule.id, job.id));
  const pausedOn = pausedOnFromSnapshot(snapshot);
  const values = (snapshot.values ?? {}) as Partial<PipelineStateType>;
  return {
    paused: pausedOn !== undefined,
    pausedOn,
    stage: computeStage(pausedOn, values),
    targetDate: values.targetDate ?? job.targetDate,
    values,
    ...(values.bookingPlanGroups
      ? {
          unbookedPlayersByTime: countUnbookedConfirmedPlayersByTime(
            values.bookingPlanGroups,
            values.confirmedPlayerIdsByTime ?? {},
            values.reservationFailures ?? [],
          ),
        }
      : {}),
  };
}

/**
 * Refuse d'invoquer si le sondage a déjà été envoyé pour ce job (thread pas
 * "not-started") — protège contre un double déclenchement (cron + manuel,
 * double-clic) qui ferait avancer le pipeline sans action explicite de
 * l'utilisateur en mode manuel.
 */
export async function triggerSendPoll(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  /** reportErrors false : l'appelant signale lui-même l'erreur (relance du cron, pollRetry). */
  { reportErrors = true }: { reportErrors?: boolean } = {},
): Promise<void> {
  // Le garde de stage ci-dessous n'est pas atomique avec l'invoke : sans ce verrou, une relance
  // du cron et un clic UI simultanés pourraient envoyer 2 sondages (pod worker unique).
  if (sendPollInFlight.has(job.id)) {
    throw new Error(`[${rule.id}] Envoi du sondage déjà en cours pour ce job.`);
  }
  sendPollInFlight.add(job.id);
  try {
    await sendPollOnce(rule, job, graph, telegram, reportErrors);
  } finally {
    sendPollInFlight.delete(job.id);
  }
}

const sendPollInFlight = new Set<string>();

async function sendPollOnce(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  reportErrors: boolean,
): Promise<void> {
  const config = jobConfig(rule.id, job.id);

  const status = await getJobExecutionStatus(rule, job, graph);
  if (status.stage !== "not-started") {
    throw new Error(`[${rule.id}] Sondage déjà envoyé pour ce job (état : ${status.stage}).`);
  }

  // candidateStartTimes peut avoir été modifié sur le job (mode manuel, avant l'envoi du
  // sondage) sans toucher la règle elle-même — cf. updateJobRunSchedule/handleEditJob.
  const effectiveRule: BookingRule = {
    ...rule,
    candidateStartTimes: job.candidateStartTimes ?? rule.candidateStartTimes,
  };

  try {
    await graph.invoke({ bookingRule: effectiveRule, jobRunId: job.id, targetDate: job.targetDate }, config);
  } catch (err) {
    if (reportErrors) {
      await sendTelegramMessage(telegram, `[${rule.id}] Erreur SendPoll : ${(err as Error).message}`);
    }
    throw err;
  }
}

/**
 * Même protection que triggerSendPoll : refuse si le thread n'attend pas la
 * collecte des votes. S'arrête à `waitForPlanTrigger` — ne calcule pas le
 * plan de réservation, c'est le rôle de triggerPlan (2e bouton dans l'UI).
 */
export async function triggerCollectVotes(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
): Promise<void> {
  const config = jobConfig(rule.id, job.id);

  const status = await getJobExecutionStatus(rule, job, graph);
  if (status.pausedOn !== "await-decision-window") {
    throw new Error(
      `[${rule.id}] Pas en attente de collecte des votes actuellement (état : ${status.pausedOn ?? status.stage}).`,
    );
  }

  try {
    await graph.invoke(new Command({ resume: true }), config);
  } catch (err) {
    await sendTelegramMessage(telegram, `[${rule.id}] Erreur CollectVotes : ${(err as Error).message}`);
    throw err;
  }
}

/** Refuse si le thread n'attend pas le déclenchement du calcul du plan (CollectVotes pas encore fait). */
export async function triggerPlan(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
): Promise<void> {
  const config = jobConfig(rule.id, job.id);

  const status = await getJobExecutionStatus(rule, job, graph);
  if (status.pausedOn !== "await-plan-trigger") {
    throw new Error(
      `[${rule.id}] Pas en attente de calcul du plan actuellement (état : ${status.pausedOn ?? status.stage}).`,
    );
  }

  try {
    const result = await graph.invoke(new Command({ resume: true }), config);
    if (isInterrupted(result)) {
      // Fire-and-forget (voir recoverPendingGoWaits) : la confirmation "go" par
      // Telegram est un long-polling qui peut durer jusqu'à 4h
      // (GO_WAIT_TIMEOUT_MS) — l'attendre ici bloquerait la réponse HTTP de ce
      // trigger manuel indéfiniment (bug observé : bouton "Lancer la
      // réservation" restait en chargement sans fin). Le "go" manuel via l'UI
      // passe par forceGoConfirmation, qui ne dépend pas de ce polling.
      void resumeAfterPlanInterrupt(rule, job, graph, telegram, config, db);
    }
  } catch (err) {
    await sendTelegramMessage(telegram, `[${rule.id}] Erreur BookSlots : ${(err as Error).message}`);
    throw err;
  }
}

/**
 * États depuis lesquels un recalcul du plan est sûr : le plan a été calculé
 * (bookSlots a tourné) mais rien d'irréversible n'a encore eu lieu.
 * - "awaiting-go" : cas nominal, en attente de confirmation.
 * - "finished-cancelled" : le long-polling Telegram a expiré (GO_WAIT_TIMEOUT_MS,
 *   4h) sans "go" reçu — fréquent sur un job de test manuel resté ouvert
 *   pendant qu'on itère sur un correctif. Aucune annonce n'a été envoyée.
 * - "finished-no-plan" : bookSlots n'a rien proposé (effectif insuffisant, etc.)
 *   — retenter après une correction ou un changement de config est sûr.
 * "finished-announced" est volontairement exclu : une annonce (et
 * éventuellement une vraie réservation si dryRun était déjà décoché) a déjà eu
 * lieu, la rejouer silencieusement serait risqué.
 */
const SAFE_RECOMPUTE_STAGES: PipelineStage[] = ["awaiting-go", "finished-cancelled", "finished-no-plan"];

/**
 * Recalcule le plan de réservation (BookSlots) alors qu'il a déjà été calculé
 * une première fois — utile après une correction du calcul de plan (ex.
 * conflits de court entre deux heures candidates) pour obtenir un nouveau
 * plan sans repartir de CollectVotes. `updateState(..., "waitForPlanTrigger")`
 * fait pointer `next` sur `["bookSlots"]` (le 3ᵉ argument doit être la barrière,
 * pas `"collectVotes"`, sinon `next` redeviendrait `["waitForPlanTrigger"]`),
 * suivi immédiat d'une reprise (`Command({resume: true})`), comme `triggerPlan`.
 *
 * ⚠️ Limite connue : si un "go" arrivait entre-temps sur le long-polling
 * Telegram déjà en attente (cf. awaitGoAndResume lancé lors du 1er calcul), ce
 * "go" obsolète résoudrait la nouvelle attente à sa place. Acceptable pour un
 * outil d'admin à usage manuel (POC) — pas de garde-fou de concurrence ajouté
 * ici, cf. AGENTS.md (pas de sur-ingénierie hors du périmètre demandé).
 */
export async function triggerRecomputePlan(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
  resaSquash: McpConnection,
): Promise<void> {
  const config = jobConfig(rule.id, job.id);

  const status = await getJobExecutionStatus(rule, job, graph);
  if (!SAFE_RECOMPUTE_STAGES.includes(status.stage)) {
    throw new Error(
      `[${rule.id}] Pas de plan recalculable en sécurité actuellement (état : ${status.stage}) — rien à recalculer.`,
    );
  }

  try {
    const update = await refreshUnresolvedVoters(rule, job, status, resaSquash, telegram, db);
    await graph.updateState(config, update, "waitForPlanTrigger");
    const result = await graph.invoke(new Command({ resume: true }), config);
    if (isInterrupted(result)) {
      void resumeAfterPlanInterrupt(rule, job, graph, telegram, config, db);
    }
  } catch (err) {
    await sendTelegramMessage(telegram, `[${rule.id}] Erreur recalcul du plan : ${(err as Error).message}`);
    throw err;
  }
}

/**
 * Votes sur lesquels relancer la recherche : roster vivant (spec 2026-10-24-roster-desistements
 * §4.3, B1-3) → votes recalculés depuis la photo et les événements, pour reprendre aussi les votants
 * tardifs (recherche en échec au tick, mémorisés `userId: null`) ; legacy → état du dernier plan.
 */
async function votesToRelookup(
  rule: BookingRule,
  job: JobRun,
  status: RuleExecutionStatus,
  resaSquash: McpConnection,
  telegram: TelegramConfig,
  db: Database,
): Promise<VotesSnapshot> {
  const jobRule = status.values.bookingRule ?? rule;
  const refreshed = job.rosterPhoto
    ? await refreshVotesFromEvents({ db, resaSquash, telegram }, job, jobRule, rule.name ?? rule.id)
    : null;
  if (refreshed) return refreshed.resolved;
  return {
    confirmedPlayerIdsByTime: status.values.confirmedPlayerIdsByTime ?? {},
    volunteerSubstituteIds: status.values.volunteerSubstituteIds ?? [],
    unresolvedVoters: status.values.unresolvedVoters ?? [],
    voterNames: status.values.voterNames ?? {},
  };
}

/**
 * « Recalculer le plan » (spec 2026-10-09 §3.3) : recalcul des votes, puis nouvelle recherche des
 * votants non identifiés — `{}` si personne n'a de téléphone —, puis plan. Roster vivant : chaque
 * identification est mémorisée sur le job (`override`) AVANT la reprise du graphe, pour que
 * BookSlots, qui recalcule les votes depuis les identités en base, la retrouve (R1-4).
 */
async function refreshUnresolvedVoters(
  rule: BookingRule,
  job: JobRun,
  status: RuleExecutionStatus,
  resaSquash: McpConnection,
  telegram: TelegramConfig,
  db: Database,
): Promise<Partial<PipelineStateType>> {
  const votes = await votesToRelookup(rule, job, status, resaSquash, telegram, db);
  if (!votes.unresolvedVoters.some((v) => v.phone)) return {};
  const result = await relookupUnresolvedVoters(resaSquash, votes);
  if (job.rosterPhoto) await rememberIdentified(db, job.id, result);
  const summary = formatRelookupSummary(rule.name ?? rule.id, result);
  if (summary) await sendTelegramMessage(telegram, summary).catch(() => {});
  return {
    confirmedPlayerIdsByTime: result.confirmedPlayerIdsByTime,
    volunteerSubstituteIds: result.volunteerSubstituteIds,
    unresolvedVoters: result.unresolvedVoters,
    voterNames: result.voterNames,
  };
}

async function rememberIdentified(db: Database, jobId: string, result: RelookupResult): Promise<void> {
  const patch: Identities = Object.fromEntries(
    result.identified.flatMap(({ name, phone, userId }) => {
      const normalized = normalizePhone(phone);
      return normalized ? [[`tel:${normalized}`, { userId, name: result.voterNames[userId] || name }]] : [];
    }),
  );
  if (Object.keys(patch).length > 0) await mergeRosterIdentities(db, jobId, patch, "override");
}

/**
 * Relance un job planté (`stage === "error"`, un nœud a levé une exception).
 * `graph.invoke(null, config)` reprend depuis le dernier checkpoint (pas
 * `Command({resume})`, réservé à la reprise d'un `interrupt()` explicite —
 * ici il n'y en a pas, le nœud a juste échoué en cours d'exécution).
 */
export async function triggerRetry(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  db: Database,
): Promise<void> {
  const config = jobConfig(rule.id, job.id);
  const status = await getJobExecutionStatus(rule, job, graph);
  if (status.stage !== "error") {
    throw new Error(`[${rule.id}] Rien à relancer (état : ${status.stage}).`);
  }

  try {
    const result = await graph.invoke(null, config);
    // Seule la pause sur l'attente du "go" justifie de lancer cette attente :
    // une collecte relancée avec succès s'arrête avant le calcul du plan
    // (waitForPlanTrigger) — l'organisateur clique alors « Calculer le plan ».
    if (isInterrupted(result) && (await getJobExecutionStatus(rule, job, graph)).pausedOn === "await-go") {
      // Fire-and-forget — même raison que dans triggerPlan ci-dessus.
      void resumeAfterPlanInterrupt(rule, job, graph, telegram, config, db);
    }
  } catch (err) {
    await sendTelegramMessage(telegram, `[${rule.id}] Erreur (relance) : ${(err as Error).message}`);
    throw err;
  }
}

const TERMINAL_STAGES: PipelineStage[] = [
  "finished-club-closed",
  "finished-announced",
  "finished-cancelled",
  "finished-no-plan",
];

/**
 * Confirme "go" immédiatement (sans attendre de message Telegram) — utile pour un
 * déclenchement manuel de test. Refuse si le thread n'est pas réellement en pause
 * sur l'attente du "go", pour éviter d'invoquer le graphe à tort — sauf si le job
 * est déjà dans un état terminal (course avec un "go" reçu entre-temps sur
 * Telegram, cf. waitForGoConfirmation) : dans ce cas pas d'erreur, le résultat
 * voulu (annoncé) existe déjà, pas la peine d'effrayer l'utilisateur avec une
 * erreur alors que tout s'est bien passé.
 */
export async function forceGoConfirmation(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  realBooking = false,
): Promise<void> {
  const config = jobConfig(rule.id, job.id);
  const status = await getJobExecutionStatus(rule, job, graph);
  if (status.pausedOn !== "await-go") {
    if (TERMINAL_STAGES.includes(status.stage)) {
      return; // déjà résolu par ailleurs (ex. "go" Telegram reçu juste avant ce clic) — no-op.
    }
    throw new Error(`[${rule.id}] Pas en attente de "go" actuellement (état : ${status.pausedOn ?? "aucun"}).`);
  }

  try {
    await graph.invoke(new Command({ resume: realBooking ? "go-real" : "go" }), config);
  } catch (err) {
    await sendTelegramMessage(telegram, `[${rule.id}] Erreur Announce : ${(err as Error).message}`);
    throw err;
  }
}

export async function resumeAfterPlanInterrupt(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  config: RunnableGraphConfig,
  db: Database,
): Promise<void> {
  if (job.auto && rule.requireTelegramGoForAutoJobs === false) {
    // Même garde-fou que le chemin avec "go" : entre le déclenchement cron
    // (CollectVotes + Plan = plusieurs secondes d'aller-retours MCP) et cette
    // reprise, une fermeture PUC a pu annuler le job — Announce ferait alors
    // une réservation réelle pour un job arrêté.
    if (await isJobCancelledNow(db, rule, job, telegram)) return;
    try {
      await graph.invoke(new Command({ resume: "go-real" }), config);
    } catch (err) {
      await sendTelegramMessage(telegram, `[${rule.id}] Erreur Announce : ${(err as Error).message}`);
    }
    return;
  }
  void awaitGoAndResume(rule, job, graph, telegram, config, db);
}

/**
 * Relit le job en base juste avant de reprendre le graphe : s'il a été annulé
 * entre-temps (fermeture PUC déclarée après coup, annulation manuelle), logue
 * sur Telegram et renvoie true — l'appelant ne doit alors PAS reprendre.
 *
 * Fail closed : si la relecture elle-même échoue (Postgres injoignable), on
 * renvoie aussi true. Reprendre sans savoir si le job est annulé pourrait
 * lancer une réservation réelle pour un job arrêté ; l'admin relance à la
 * main depuis l'UI une fois la base revenue.
 */
async function isJobCancelledNow(
  db: Database,
  rule: BookingRule,
  job: JobRun,
  telegram: TelegramConfig,
): Promise<boolean> {
  let fresh: JobRun | undefined;
  try {
    fresh = await getJobRunById(db, rule.id, job.id);
  } catch (err) {
    await sendTelegramMessage(
      telegram,
      `[${rule.id}] Relecture du job du ${job.targetDate} impossible avant reprise (${(err as Error).message}) — reprise refusée par sécurité, relancer à la main depuis l'UI.`,
    );
    return true;
  }
  if (!fresh?.cancelledAt) return false;
  await sendTelegramMessage(
    telegram,
    `[${rule.id}] "go" ignoré — job du ${job.targetDate} annulé (${fresh.cancelReason ?? "annulation manuelle"}).`,
  );
  return true;
}

async function awaitGoAndResume(
  rule: BookingRule,
  job: JobRun,
  graph: PipelineGraph,
  telegram: TelegramConfig,
  config: RunnableGraphConfig,
  db: Database,
): Promise<void> {
  const confirmed = await waitForGoConfirmation(telegram, { timeoutMs: GO_WAIT_TIMEOUT_MS });
  // Garde-fou (spec 2026-09-12) : le job a pu être annulé pendant le long-polling
  // (fermeture PUC déclarée après coup, annulation manuelle). Reprendre le graphe
  // relancerait Announce — et la réservation réelle — d'un job arrêté.
  if (await isJobCancelledNow(db, rule, job, telegram)) return;
  try {
    await graph.invoke(new Command({ resume: resumeValueForTelegramGo(job, confirmed) }), config);
  } catch (err) {
    await sendTelegramMessage(telegram, `[${rule.id}] Erreur Announce : ${(err as Error).message}`);
  }
}
