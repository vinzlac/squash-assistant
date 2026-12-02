/**
 * Relance du sondage automatique quand WhatsApp est déconnecté côté huddle-bot.
 * Incident 2026-12-01 : session WhatsApp coupée de 01:19 à 13:06, le sondage de 10:45 a échoué
 * (« Not connected ») et n'a jamais été renvoyé.
 */

export const POLL_RETRY_INTERVAL_MINUTES = 15;
/** 48 tentatives espacées de 15 min : la relance couvre 12 h de coupure. */
export const POLL_RETRY_MAX_ATTEMPTS = 48;

import { isWhatsappDisconnectedError } from "../mcp/whatsappDisconnected.js";

export { isWhatsappDisconnectedError };

export interface PollRetryDeps {
  /** Préfixe des messages, ex. « [règle] Sondage du 2026-12-08 ». */
  label: string;
  /** Une tentative d'envoi du sondage. */
  send: () => Promise<void>;
  /** Faux si le job a été annulé, la règle désactivée, etc. : les relances s'arrêtent. */
  stillPending: () => Promise<boolean>;
  notify: (text: string) => Promise<void>;
  schedule?: (cb: () => void, ms: number) => unknown;
  intervalMinutes?: number;
  maxAttempts?: number;
}

/**
 * Premier envoi immédiat. S'il échoue parce que WhatsApp est déconnecté, relance toutes les
 * `intervalMinutes` jusqu'à `maxAttempts` tentatives au total. Toute autre erreur est signalée et
 * n'est jamais retentée (un sondage a pu partir). Relances en mémoire seulement : un redémarrage
 * du pod les annule, comme le jitter du cron ; le sondage reste relançable depuis l'UI.
 */
export async function sendPollWithRetry(deps: PollRetryDeps): Promise<void> {
  try {
    await deps.send();
  } catch (err) {
    console.error(`[scheduler] ${deps.label} — échec de l'envoi :`, err);
    if (!isWhatsappDisconnectedError(err)) {
      await safeNotify(deps, `${deps.label} — Erreur SendPoll : ${errorMessage(err)}`);
      throw err;
    }
    const interval = deps.intervalMinutes ?? POLL_RETRY_INTERVAL_MINUTES;
    const maxAttempts = deps.maxAttempts ?? POLL_RETRY_MAX_ATTEMPTS;
    await safeNotify(
      deps,
      `${deps.label} — WhatsApp déconnecté, sondage non envoyé. Nouvelle tentative toutes les ${interval} min ` +
        `(${maxAttempts - 1} relances au plus).`,
    );
    scheduleRetry(deps, 2);
  }
}

function scheduleRetry(deps: PollRetryDeps, attempt: number): void {
  const schedule = deps.schedule ?? setTimeout;
  const intervalMs = (deps.intervalMinutes ?? POLL_RETRY_INTERVAL_MINUTES) * 60 * 1000;
  schedule(() => {
    void retry(deps, attempt);
  }, intervalMs);
}

async function retry(deps: PollRetryDeps, attempt: number): Promise<void> {
  const maxAttempts = deps.maxAttempts ?? POLL_RETRY_MAX_ATTEMPTS;
  let pending: boolean;
  try {
    pending = await deps.stillPending();
  } catch (err) {
    // Vérification impossible (base indisponible…) : rien n'a été envoyé, on retentera.
    console.error(`[scheduler] ${deps.label} — vérification du job impossible (tentative ${attempt}) :`, err);
    if (attempt < maxAttempts) {
      scheduleRetry(deps, attempt + 1);
    } else {
      await safeNotify(deps, `${deps.label} — relances épuisées : sondage non envoyé, à relancer à la main depuis l'UI.`);
    }
    return;
  }
  if (!pending) {
    console.log(`[scheduler] ${deps.label} — relance abandonnée : le job n'attend plus de sondage.`);
    return;
  }
  try {
    await deps.send();
    await safeNotify(deps, `${deps.label} — sondage envoyé à la tentative ${attempt} (WhatsApp reconnecté).`);
  } catch (err) {
    console.error(`[scheduler] ${deps.label} — tentative ${attempt}/${maxAttempts} échouée :`, err);
    if (!isWhatsappDisconnectedError(err)) {
      await safeNotify(deps, `${deps.label} — relance arrêtée, Erreur SendPoll : ${errorMessage(err)}`);
      return;
    }
    if (attempt >= maxAttempts) {
      await safeNotify(
        deps,
        `${deps.label} — WhatsApp toujours déconnecté après ${maxAttempts} tentatives : sondage non envoyé, ` +
          `à relancer à la main depuis l'UI.`,
      );
      return;
    }
    scheduleRetry(deps, attempt + 1);
  }
}

async function safeNotify(deps: PollRetryDeps, text: string): Promise<void> {
  await deps.notify(text).catch((err) => {
    console.error(`[scheduler] ${deps.label} — notification Telegram impossible :`, err);
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
