import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobRun } from "@squash-assistant/db/schema";

vi.mock("../jobRuns.js", () => ({ takeJobRunQrPending: vi.fn(), listJobRunsWithQrPending: vi.fn() }));
vi.mock("../graph/bookingQr.js", () => ({ sendQrCodesWithRetry: vi.fn(async () => {}) }));
vi.mock("../telegram/telegram.js", () => ({ sendTelegramMessage: vi.fn(async () => {}) }));

const { retryPendingQrs } = await import("./pendingQr.js");
const { takeJobRunQrPending, listJobRunsWithQrPending } = await import("../jobRuns.js");
const { sendQrCodesWithRetry } = await import("../graph/bookingQr.js");
const { sendTelegramMessage } = await import("../telegram/telegram.js");

const deps = { db: {}, telegram: {}, huddleBot: {}, resaSquash: {} } as never;
const early = { sessionId: "s1", court: 1, slotTime: "18H45" };
const late = { sessionId: "s2", court: 2, slotTime: "19H30" };
const stored = [early, late].map((b) => ({ jid: "g@test", ...b }));
const pendingJob = (overrides: Partial<JobRun> = {}) =>
  ({ id: "job-1", bookingRuleId: "mardi", targetDate: "2026-08-11", cancelledAt: null, qrPending: stored, ...overrides }) as JobRun;
// 2026-08-11, heure de Paris (UTC+2)
const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 7, 11, hour - 2, minute));

describe("retryPendingQrs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listJobRunsWithQrPending).mockResolvedValue([pendingJob()]);
    vi.mocked(takeJobRunQrPending).mockResolvedValue(stored);
  });

  it("avant les créneaux : redemande les courts manquants, sans Telegram", async () => {
    await retryPendingQrs(at(18, 0), deps);
    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), "job-1", "g@test", [early, late]);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it("liste du tick périmée : n'envoie que ce qui est réellement retiré de la base", async () => {
    vi.mocked(takeJobRunQrPending).mockResolvedValueOnce([{ jid: "g@test", ...late }]);
    await retryPendingQrs(at(18, 0), deps);
    expect(sendQrCodesWithRetry).toHaveBeenCalledOnce();
    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), "job-1", "g@test", [late]);
  });

  it("créneau commencé : abandonne ce court avec un Telegram, continue pour l'autre", async () => {
    await retryPendingQrs(at(18, 45), deps);
    expect(sendQrCodesWithRetry).toHaveBeenCalledWith(expect.anything(), "job-1", "g@test", [late]);
    expect(sendTelegramMessage).toHaveBeenCalledOnce();
    expect(vi.mocked(sendTelegramMessage).mock.calls[0]![1]).toContain("court 1 (18H45)");
  });

  it("lendemain du match (pod arrêté) : plus aucun QR envoyé", async () => {
    vi.mocked(listJobRunsWithQrPending).mockResolvedValue([pendingJob({ targetDate: "2026-08-10" })]);
    await retryPendingQrs(at(9, 0), deps);
    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
    expect(sendTelegramMessage).toHaveBeenCalledOnce();
  });

  it("déjà pris par un autre tick, ou annulé entre-temps (rien à retirer) : rien", async () => {
    vi.mocked(takeJobRunQrPending).mockResolvedValueOnce([]);
    await retryPendingQrs(at(18, 0), deps);
    expect(sendQrCodesWithRetry).not.toHaveBeenCalled();
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it("un job en erreur n'empêche pas le suivant", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(listJobRunsWithQrPending).mockResolvedValue([pendingJob(), pendingJob({ id: "job-2" })]);
    vi.mocked(takeJobRunQrPending).mockRejectedValueOnce(new Error("db"));
    await retryPendingQrs(at(18, 0), deps);
    expect(sendQrCodesWithRetry).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
