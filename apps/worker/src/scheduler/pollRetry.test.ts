import { describe, expect, it, vi } from "vitest";
import { isWhatsappDisconnectedError, sendPollWithRetry, type PollRetryDeps } from "./pollRetry.js";

const NOT_CONNECTED = new Error(
  'MCP tool "ask_poll" a échoué : [{"type":"text","text":"ListenerError: listener /api/poll-requests/poll -> 500: {\\"error\\":\\"Error: Not connected\\"}"}]',
);

/** Planificateur manuel : on déclenche les relances une par une. */
function manualSchedule() {
  const pending: Array<{ cb: () => void; ms: number }> = [];
  return {
    pending,
    schedule: (cb: () => void, ms: number) => {
      pending.push({ cb, ms });
    },
    async fireNext() {
      const next = pending.shift();
      if (!next) throw new Error("aucune relance planifiée");
      next.cb();
      // Laisse la tentative asynchrone se terminer.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

function deps(overrides: Partial<PollRetryDeps> = {}): PollRetryDeps & { notify: ReturnType<typeof vi.fn> } {
  const notify = vi.fn(async () => {});
  return {
    label: "[r1] Sondage du 2026-12-08",
    send: vi.fn(async () => {}),
    stillPending: vi.fn(async () => true),
    notify,
    intervalMinutes: 15,
    maxAttempts: 3,
    ...overrides,
  } as PollRetryDeps & { notify: ReturnType<typeof vi.fn> };
}

describe("isWhatsappDisconnectedError", () => {
  it("reconnaît le refus du listener quand WhatsApp est déconnecté", () => {
    expect(isWhatsappDisconnectedError(NOT_CONNECTED)).toBe(true);
  });

  it("ne reconnaît pas une autre erreur", () => {
    expect(isWhatsappDisconnectedError(new Error("timeout"))).toBe(false);
  });
});

describe("sendPollWithRetry", () => {
  it("n'envoie qu'une fois et ne planifie rien quand le premier envoi réussit", async () => {
    const s = manualSchedule();
    const d = deps({ schedule: s.schedule });

    await sendPollWithRetry(d);

    expect(d.send).toHaveBeenCalledTimes(1);
    expect(s.pending).toHaveLength(0);
    expect(d.notify).not.toHaveBeenCalled();
  });

  it("signale et propage une erreur qui n'est pas une déconnexion, sans relance", async () => {
    const s = manualSchedule();
    const d = deps({ schedule: s.schedule, send: vi.fn(async () => Promise.reject(new Error("boom"))) });

    await expect(sendPollWithRetry(d)).rejects.toThrow("boom");

    expect(s.pending).toHaveLength(0);
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });

  it("relance après l'intervalle quand WhatsApp est déconnecté, puis prévient du succès", async () => {
    const s = manualSchedule();
    const send = vi.fn().mockRejectedValueOnce(NOT_CONNECTED).mockResolvedValueOnce(undefined);
    const d = deps({ schedule: s.schedule, send });

    await sendPollWithRetry(d);
    expect(s.pending).toHaveLength(1);
    expect(s.pending[0]?.ms).toBe(15 * 60 * 1000);
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining("toutes les 15 min"));

    await s.fireNext();

    expect(send).toHaveBeenCalledTimes(2);
    expect(s.pending).toHaveLength(0);
    expect(d.notify).toHaveBeenLastCalledWith(expect.stringContaining("envoyé à la tentative 2"));
  });

  it("abandonne après le nombre maximal de tentatives et dit de relancer à la main", async () => {
    const s = manualSchedule();
    const d = deps({ schedule: s.schedule, send: vi.fn(async () => Promise.reject(NOT_CONNECTED)) });

    await sendPollWithRetry(d);
    await s.fireNext();
    await s.fireNext();

    expect(d.send).toHaveBeenCalledTimes(3);
    expect(s.pending).toHaveLength(0);
    expect(d.notify).toHaveBeenLastCalledWith(expect.stringContaining("à la main"));
  });

  it("arrête les relances sans renvoyer quand le job n'attend plus le sondage", async () => {
    const s = manualSchedule();
    const d = deps({
      schedule: s.schedule,
      send: vi.fn(async () => Promise.reject(NOT_CONNECTED)),
      stillPending: vi.fn(async () => false),
    });

    await sendPollWithRetry(d);
    await s.fireNext();

    expect(d.send).toHaveBeenCalledTimes(1);
    expect(s.pending).toHaveLength(0);
  });

  it("replanifie sans envoyer quand la vérification du job échoue (base indisponible)", async () => {
    const s = manualSchedule();
    const stillPending = vi.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValue(true);
    const send = vi.fn().mockRejectedValueOnce(NOT_CONNECTED).mockResolvedValue(undefined);
    const d = deps({ schedule: s.schedule, send, stillPending });

    await sendPollWithRetry(d);
    await s.fireNext();
    expect(send).toHaveBeenCalledTimes(1);
    expect(s.pending).toHaveLength(1);

    await s.fireNext();
    expect(send).toHaveBeenCalledTimes(2);
    expect(d.notify).toHaveBeenLastCalledWith(expect.stringContaining("envoyé à la tentative 3"));
  });

  it("arrête les relances sur une autre erreur pendant une relance", async () => {
    const s = manualSchedule();
    const send = vi.fn().mockRejectedValueOnce(NOT_CONNECTED).mockRejectedValueOnce(new Error("boom"));
    const d = deps({ schedule: s.schedule, send });

    await sendPollWithRetry(d);
    await s.fireNext();

    expect(s.pending).toHaveLength(0);
    expect(d.notify).toHaveBeenLastCalledWith(expect.stringContaining("boom"));
  });
});
