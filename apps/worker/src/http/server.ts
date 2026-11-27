import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { findLastSuccessfulEvent } from "../graph/emitEvent.js";
import { unpinRecapNow } from "../graph/pinning.js";
import type { Database } from "@squash-assistant/db/client";
import { getBookingRuleById } from "../bookingRules.js";
import { GIT_COMMIT_DATE, GIT_COMMIT_MESSAGE, GIT_SHA, SERVER_START_TIME } from "../buildInfo.js";
import { handleClubClosureCreate, handleClubClosurePreview } from "./clubClosuresHandlers.js";
import { sendJson } from "./json.js";
import type { PipelineGraph } from "../graph/buildGraph.js";
import { cancelJobRun, createJobRun, findActiveJobRunForDate, getJobRunById, listJobRuns, updateJobRunSchedule } from "../jobRuns.js";
import { extractRuleParamsFromDescription } from "../llm/ruleParamsExtraction.js";
import { deleteMessage, getResponses } from "../mcp/huddleBot.js";
import { listGroupMembers, listMyFavorites } from "../mcp/resaSquash.js";
import { listAccountGroupMembers } from "../mcp/accountMembers.js";
import { playerAdminLabel } from "@squash-assistant/db/playerLabel";
import type { McpConnection } from "../mcp/client.js";
import { simulateScenario } from "../planning/simulateScenario.js";
import { loadPlaySlotsConfig } from "../planning/loadPlayerPlaySlots.js";
import { getScenarioById, saveScenarioPlan } from "../scenarios.js";
import {
  forceGoConfirmation,
  getJobExecutionStatus,
  reloadScheduler,
  triggerCollectVotes,
  triggerPlan,
  triggerRecomputePlan,
  triggerRetry,
  triggerSendPoll,
} from "../scheduler/scheduler.js";
import { evaluateStartReminder } from "../scheduler/startReminder.js";
import { nextWeekdayDate } from "../scheduler/weekKey.js";
import type { TelegramConfig } from "../telegram/telegram.js";

export interface HttpServerDeps {
  db: Database;
  graph: PipelineGraph;
  telegram: TelegramConfig;
  huddleBot: McpConnection;
  resaSquash: McpConnection;
}

const JOBS_ROUTE = /^\/rules\/([^/]+)\/jobs$/;
const JOB_STATUS_ROUTE = /^\/rules\/([^/]+)\/jobs\/([^/]+)\/status$/;
const JOB_TRIGGER_ROUTE =
  /^\/rules\/([^/]+)\/jobs\/([^/]+)\/trigger\/(send-poll|collect-votes|plan|recompute-plan|go|retry)$/;
const JOB_POLL_TALLY_ROUTE = /^\/rules\/([^/]+)\/jobs\/([^/]+)\/poll-tally$/;
const JOB_CANCEL_POLL_ROUTE = /^\/rules\/([^/]+)\/jobs\/([^/]+)\/cancel-poll$/;
const JOB_EDIT_ROUTE = /^\/rules\/([^/]+)\/jobs\/([^/]+)\/edit$/;
const GROUP_MEMBERS_ROUTE = /^\/rules\/([^/]+)\/group-members$/;
const FAVORITES_ROUTE = "/favorites";
const LENDER_CANDIDATES_ROUTE = "/lender-candidates";
const GENERATE_RULE_PARAMS_ROUTE = /^\/rules\/generate-params$/;
const SCENARIO_SIMULATE_ROUTE = /^\/rules\/([^/]+)\/scenarios\/([^/]+)\/simulate$/;
const SCHEDULER_RELOAD_ROUTE = "/scheduler/reload";
const CLUB_CLOSURES_ROUTE = "/club-closures";
const CLUB_CLOSURES_PREVIEW_ROUTE = "/club-closures/preview";

const TARGET_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SESSION_START_TIME_RE = /^\d{1,2}H\d{2}$/i;

function parseCandidateStartTimes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => String(v).trim()).filter(Boolean);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error("Corps de requête JSON invalide."));
      }
    });
    req.on("error", reject);
  });
}

/**
 * API interne du worker (ClusterIP, jamais exposée via Ingress — cf. décision
 * LAN-only/mono-utilisateur déjà actée pour l'UI, pas d'auth applicative ici
 * non plus). Sert le déclenchement manuel des étapes depuis apps/ui, avec un
 * modèle "N jobs par règle" (une règle peut avoir plusieurs exécutions du
 * pipeline en parallèle, cf. packages/db/src/schema.ts jobRuns).
 */
export function startHttpServer(deps: HttpServerDeps, port = 8080): void {
  const server = createServer((req, res) => {
    void handleRequest(req, res, deps);
  });
  server.listen(port, "0.0.0.0", () => {
    console.log(`[squash-assistant] API interne à l'écoute sur le port ${port}.`);
  });
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, deps: HttpServerDeps): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, {
      ok: true,
      gitSha: GIT_SHA,
      gitCommitDate: GIT_COMMIT_DATE,
      gitCommitMessage: GIT_COMMIT_MESSAGE,
      startedAt: SERVER_START_TIME,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === SCHEDULER_RELOAD_ROUTE) {
    try {
      const result = await reloadScheduler();
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === CLUB_CLOSURES_PREVIEW_ROUTE) {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
      return;
    }
    await handleClubClosurePreview(res, deps, body);
    return;
  }

  if (req.method === "POST" && url.pathname === CLUB_CLOSURES_ROUTE) {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
      return;
    }
    await handleClubClosureCreate(res, deps, body);
    return;
  }

  const jobsMatch = url.pathname.match(JOBS_ROUTE);
  if (jobsMatch) {
    if (req.method === "GET") {
      await handleListJobs(res, deps, jobsMatch[1]);
      return;
    }
    if (req.method === "POST") {
      await handleCreateJob(res, deps, jobsMatch[1]);
      return;
    }
  }

  const statusMatch = req.method === "GET" ? JOB_STATUS_ROUTE.exec(url.pathname) : null;
  if (statusMatch) {
    await handleJobStatus(res, deps, statusMatch[1], statusMatch[2]);
    return;
  }

  const triggerMatch = req.method === "POST" ? JOB_TRIGGER_ROUTE.exec(url.pathname) : null;
  if (triggerMatch) {
    const [, ruleId, jobId, action] = triggerMatch;
    await handleTrigger(
      req,
      res,
      deps,
      ruleId,
      jobId,
      action as "send-poll" | "collect-votes" | "plan" | "recompute-plan" | "go" | "retry",
    );
    return;
  }

  const pollTallyMatch = req.method === "GET" ? JOB_POLL_TALLY_ROUTE.exec(url.pathname) : null;
  if (pollTallyMatch) {
    await handlePollTally(res, deps, pollTallyMatch[1], pollTallyMatch[2]);
    return;
  }

  const cancelPollMatch = req.method === "POST" ? JOB_CANCEL_POLL_ROUTE.exec(url.pathname) : null;
  if (cancelPollMatch) {
    await handleCancelPoll(res, deps, cancelPollMatch[1], cancelPollMatch[2]);
    return;
  }

  const editMatch = req.method === "POST" ? JOB_EDIT_ROUTE.exec(url.pathname) : null;
  if (editMatch) {
    await handleEditJob(req, res, deps, editMatch[1], editMatch[2]);
    return;
  }

  const groupMembersMatch = req.method === "GET" ? GROUP_MEMBERS_ROUTE.exec(url.pathname) : null;
  if (groupMembersMatch) {
    await handleGroupMembers(res, deps, groupMembersMatch[1]);
    return;
  }

  if (req.method === "GET" && url.pathname === FAVORITES_ROUTE) {
    await handleFavorites(res, deps);
    return;
  }

  if (req.method === "GET" && url.pathname === LENDER_CANDIDATES_ROUTE) {
    await handleLenderCandidates(res, deps);
    return;
  }

  const generateParamsMatch = req.method === "POST" ? GENERATE_RULE_PARAMS_ROUTE.exec(url.pathname) : null;
  if (generateParamsMatch) {
    await handleGenerateRuleParams(req, res);
    return;
  }

  const scenarioSimulateMatch = req.method === "POST" ? SCENARIO_SIMULATE_ROUTE.exec(url.pathname) : null;
  if (scenarioSimulateMatch) {
    await handleSimulateScenario(res, deps, scenarioSimulateMatch[1], scenarioSimulateMatch[2]);
    return;
  }

  sendJson(res, 404, { error: "Route inconnue" });
}

/** Extraction LLM description → paramètres de règle (ADR-015) — aide à la saisie, jamais dans le pipeline lui-même. */
async function handleGenerateRuleParams(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    return;
  }
  const description = String(body.description ?? "").trim();
  if (!description) {
    sendJson(res, 400, { error: "Champ description manquant ou vide." });
    return;
  }
  try {
    const params = await extractRuleParamsFromDescription(description);
    sendJson(res, 200, params);
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Résout userId → « Pseudo (Prénom NOM) » pour l'UI admin uniquement (détail des jobs, simulateur,
 * description de règle) — le detail JSON brut garde les userId (StepDetail). Les messages WhatsApp/Telegram
 * n'utilisent pas cet endpoint (pseudo seul, `playerMessageName`).
 */
export async function handleGroupMembers(res: ServerResponse, deps: HttpServerDeps, ruleId: string): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  if (!rule) {
    sendJson(res, 404, { error: `Règle "${ruleId}" introuvable.` });
    return;
  }
  try {
    const { members } = await listGroupMembers(deps.resaSquash.client, rule.resaSquashGroupId);
    const names: Record<string, string> = {};
    for (const m of members) {
      names[m.user_id] = playerAdminLabel({ nickname: m.nickname, firstName: m.first_name, lastName: m.last_name });
    }
    sendJson(res, 200, { names });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Favoris du titulaire de la clé API resa-squash (userId → « Pseudo (Prénom NOM) ») — sert à choisir le
 * joker d'une règle sans avoir à copier un userId (ADR-024). Indépendant d'une règle : les
 * favoris appartiennent au compte, pas au groupe. resa-squash n'y renvoie que les joueurs
 * réinscrits, ce qui est exactement le vivier valide pour un joker.
 */
export async function handleFavorites(res: ServerResponse, deps: HttpServerDeps): Promise<void> {
  try {
    const { favorites } = await listMyFavorites(deps.resaSquash.client);
    const names: Record<string, string> = {};
    for (const f of favorites) {
      names[f.userId] = playerAdminLabel(f) || f.userId;
    }
    sendJson(res, 200, { names });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Vivier des prête-noms fixes d'une règle (userId → « Pseudo (Prénom NOM) ») : membres de tous
 * les groupes resa-squash du compte, pas seulement celui de la règle (ADR-029 amendé, 2026-11-27).
 */
export async function handleLenderCandidates(res: ServerResponse, deps: HttpServerDeps): Promise<void> {
  try {
    const members = await listAccountGroupMembers(deps.resaSquash.client);
    const names: Record<string, string> = {};
    for (const m of members) {
      const label = playerAdminLabel({ nickname: m.nickname, firstName: m.first_name, lastName: m.last_name }) || m.user_id;
      // Proposé quand même (il peut se réinscrire), mais jamais utilisé à la réservation tant qu'il ne l'est pas.
      names[m.user_id] = m.isRegistered === false ? `${label} — non réinscrit` : label;
    }
    sendJson(res, 200, { names });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

async function handleListJobs(res: ServerResponse, deps: HttpServerDeps, ruleId: string): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  if (!rule) {
    sendJson(res, 404, { error: `Règle "${ruleId}" introuvable.` });
    return;
  }
  const jobs = await listJobRuns(deps.db, ruleId);
  const jobsWithStatus = await Promise.all(
    jobs.map(async (job) => ({ job, status: await getJobExecutionStatus(rule, job, deps.graph) })),
  );
  sendJson(res, 200, jobsWithStatus);
}

/** "Nouveau job" : crée un job supplémentaire (indépendant des autres) pour cette règle. */
async function handleCreateJob(res: ServerResponse, deps: HttpServerDeps, ruleId: string): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  if (!rule) {
    sendJson(res, 404, { error: `Règle "${ruleId}" introuvable.` });
    return;
  }
  // Prochaine occurrence du jour cible (ADR-030) — modifiable ensuite via handleEditJob tant que le sondage n'est pas parti.
  const targetDate = nextWeekdayDate(new Date(), rule.targetWeekday);
  const job = await createJobRun(deps.db, rule, targetDate, false);
  sendJson(res, 200, job);
}

/**
 * Modifie la date cible / l'heure de session d'un job pas encore démarré (mode
 * manuel) — refuse si le sondage a déjà été envoyé, pour ne jamais désynchroniser
 * la question déjà postée sur WhatsApp de la date réellement utilisée par le pipeline.
 */
async function handleEditJob(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
  ruleId: string,
  jobId: string,
): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  const job = await getJobRunById(deps.db, ruleId, jobId);
  if (!rule || !job) {
    sendJson(res, 404, { error: `Règle ou job introuvable.` });
    return;
  }

  const status = await getJobExecutionStatus(rule, job, deps.graph);
  if (status.stage !== "not-started") {
    sendJson(res, 409, { error: `Job déjà démarré (état : ${status.stage}) — impossible de modifier la date/heure.` });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    return;
  }

  const targetDate = String(body.targetDate ?? "");
  const candidateStartTimes = parseCandidateStartTimes(body.candidateStartTimes);
  if (!TARGET_DATE_RE.test(targetDate)) {
    sendJson(res, 400, { error: `targetDate invalide (attendu AAAA-MM-JJ) : "${targetDate}".` });
    return;
  }
  if (candidateStartTimes.length === 0 || !candidateStartTimes.every((t) => SESSION_START_TIME_RE.test(t))) {
    sendJson(res, 400, {
      error: `candidateStartTimes invalide (au moins une heure, format ex. "18H45") : ${JSON.stringify(candidateStartTimes)}.`,
    });
    return;
  }

  const updated = await updateJobRunSchedule(deps.db, jobId, targetDate, candidateStartTimes);
  sendJson(res, 200, updated);
}

async function handleJobStatus(
  res: ServerResponse,
  deps: HttpServerDeps,
  ruleId: string,
  jobId: string,
): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  if (!rule) {
    sendJson(res, 404, { error: `Règle "${ruleId}" introuvable.` });
    return;
  }
  const job = await getJobRunById(deps.db, ruleId, jobId);
  if (!job) {
    sendJson(res, 404, { error: `Job "${jobId}" introuvable pour la règle "${ruleId}".` });
    return;
  }
  const status = await getJobExecutionStatus(rule, job, deps.graph);
  const activeJob = await findActiveJobRunForDate(deps.db, rule.id, job.targetDate);
  const startReminder = evaluateStartReminder({
    rule,
    job,
    isActiveJobForDate: activeJob?.id === job.id,
    status,
    now: new Date(),
  });
  sendJson(res, 200, { job, status, startReminder });
}

async function handleTrigger(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
  ruleId: string,
  jobId: string,
  action: "send-poll" | "collect-votes" | "plan" | "recompute-plan" | "go" | "retry",
): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  if (!rule) {
    sendJson(res, 404, { error: `Règle "${ruleId}" introuvable.` });
    return;
  }
  const job = await getJobRunById(deps.db, ruleId, jobId);
  if (!job) {
    sendJson(res, 404, { error: `Job "${jobId}" introuvable pour la règle "${ruleId}".` });
    return;
  }
  if (job.cancelledAt) {
    sendJson(res, 409, { error: `Job "${jobId}" annulé — impossible de le relancer.` });
    return;
  }

  try {
    if (action === "send-poll") {
      await triggerSendPoll(rule, job, deps.graph, deps.telegram);
    } else if (action === "collect-votes") {
      await triggerCollectVotes(rule, job, deps.graph, deps.telegram);
    } else if (action === "plan") {
      await triggerPlan(rule, job, deps.graph, deps.telegram, deps.db);
    } else if (action === "recompute-plan") {
      await triggerRecomputePlan(rule, job, deps.graph, deps.telegram, deps.db, deps.resaSquash);
    } else if (action === "retry") {
      await triggerRetry(rule, job, deps.graph, deps.telegram, deps.db);
    } else {
      // realBooking : case "dry-run" décochée dans l'UI (Pipeline.tsx) — reserve_slot
      // réellement appelé côté announce.ts. Défaut false (dry-run) si absent du body.
      const body = await readJsonBody(req).catch(() => ({}) as Record<string, unknown>);
      const realBooking = body.realBooking === true;
      await forceGoConfirmation(rule, job, deps.graph, deps.telegram, realBooking);
    }
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Consultation en direct du tally des votes (get_responses), sans toucher à
 * l'état LangGraph — répétable à volonté pendant la fenêtre de décision,
 * puisque les réponses peuvent arriver progressivement dans le temps.
 */
async function handlePollTally(
  res: ServerResponse,
  deps: HttpServerDeps,
  ruleId: string,
  jobId: string,
): Promise<void> {
  const job = await getJobRunById(deps.db, ruleId, jobId);
  if (!job) {
    sendJson(res, 404, { error: `Job "${jobId}" introuvable pour la règle "${ruleId}".` });
    return;
  }
  if (!job.pollRequestId) {
    sendJson(res, 409, { error: "Sondage pas encore envoyé pour ce job." });
    return;
  }
  try {
    const tally = await getResponses(deps.huddleBot.client, job.pollRequestId);
    sendJson(res, 200, tally);
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

/** Annule le sondage envoyé pour ce job (supprime le message WhatsApp) et marque le job comme annulé. */
export async function handleCancelPoll(
  res: ServerResponse,
  deps: HttpServerDeps,
  ruleId: string,
  jobId: string,
): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  const job = await getJobRunById(deps.db, ruleId, jobId);
  if (!rule || !job) {
    sendJson(res, 404, { error: `Règle ou job introuvable.` });
    return;
  }
  // Le sondage a été supprimé à la collecte (spec 2026-10-09) : il n'y a plus rien à annuler.
  if (job.pollClosedAt) {
    sendJson(res, 409, { error: "Sondage déjà clôturé à la collecte des votes (message supprimé) — annulation impossible." });
    return;
  }
  // Roster vivant : le sondage est conservé après la collecte, mais il porte les votes déjà pris.
  let votesCollected: boolean;
  try {
    votesCollected = Boolean(await findLastSuccessfulEvent(deps.db, job.id, "collect_votes"));
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    return;
  }
  if (votesCollected) {
    sendJson(res, 409, { error: "Votes déjà collectés — annulation du sondage impossible." });
    return;
  }
  if (!job.pollMsgId) {
    sendJson(res, 409, {
      error: "msgId du sondage indisponible — impossible de le supprimer (sondage envoyé avant ce champ, ou pas encore envoyé).",
    });
    return;
  }
  try {
    await deleteMessage(deps.huddleBot.client, rule.whatsappGroupJid, job.pollMsgId);
    await cancelJobRun(deps.db, jobId);
    await unpinRecapNow(deps, rule.name ?? rule.id, job);
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

async function handleSimulateScenario(
  res: ServerResponse,
  deps: HttpServerDeps,
  ruleId: string,
  scenarioId: string,
): Promise<void> {
  const rule = await getBookingRuleById(deps.db, ruleId);
  if (!rule) {
    sendJson(res, 404, { error: `Règle "${ruleId}" introuvable.` });
    return;
  }
  const scenario = await getScenarioById(deps.db, ruleId, scenarioId);
  if (!scenario) {
    sendJson(res, 404, { error: `Scénario "${scenarioId}" introuvable.` });
    return;
  }
  try {
    const playSlots = await loadPlaySlotsConfig(deps.db);
    const bookingPlanGroups = simulateScenario(
      rule,
      scenario.players.map((p) => ({ playerId: p.playerId, vote: p.vote })),
      null,
      playSlots,
    );
    const updated = await saveScenarioPlan(deps.db, scenarioId, bookingPlanGroups);
    sendJson(res, 200, { scenario: updated, bookingPlanGroups });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}
