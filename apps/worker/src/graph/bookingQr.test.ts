import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../mcp/resaSquash.js", () => ({ getBookingQr: vi.fn() }));
vi.mock("../jobRuns.js", () => ({
  addJobRunQrPending: vi.fn(async () => {}),
  takeJobRunQrPending: vi.fn(async () => []),
}));
vi.mock("../telegram/telegram.js", () => ({ sendTelegramMessage: vi.fn(async () => {}) }));
vi.mock("../mcp/huddleBot.js", () => ({ sendImage: vi.fn() }));

const { selectQrBookings, sendBookingQrCodes, sendQrCodesWithRetry } = await import("./bookingQr.js");
const { getBookingQr } = await import("../mcp/resaSquash.js");
const { sendTelegramMessage } = await import("../telegram/telegram.js");
const { addJobRunQrPending, takeJobRunQrPending } = await import("../jobRuns.js");
const { sendImage } = await import("../mcp/huddleBot.js");

const deps = { resaSquash: { client: {} }, huddleBot: { client: {} } } as never;

function booking(sessionId: string, court: number, slotTime: string) {
  return { sessionId, court, slotTime };
}

describe("selectQrBookings", () => {
  it("garde un seul créneau par court : le plus tôt", () => {
    const selected = selectQrBookings([
      booking("s2", 1, "11H15"),
      booking("s1", 1, "10H30"),
      booking("s3", 2, "11H15"),
      booking("s4", 2, "10H30"),
    ]);
    expect(selected.map((b) => b.sessionId)).toEqual(["s1", "s4"]);
  });

  it("trie par numéro de court", () => {
    const selected = selectQrBookings([booking("s1", 3, "10H30"), booking("s2", 1, "10H30")]);
    expect(selected.map((b) => b.court)).toEqual([1, 3]);
  });

  it("retourne vide sans réservation", () => {
    expect(selectQrBookings([])).toEqual([]);
  });
});

describe("sendBookingQrCodes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("envoie un QR par court, avec la légende de resa-squash", async () => {
    vi.mocked(getBookingQr).mockImplementation(async (_client, sessionId) => ({
      found: true,
      qrAvailable: true,
      url: `https://resa.test/qr/${sessionId}`,
      caption: `Court pour ${sessionId}`,
    }));

    const sent = await sendBookingQrCodes(deps, "group@test", [
      booking("s1", 1, "10H30"),
      booking("s2", 1, "11H15"),
      booking("s3", 2, "10H30"),
    ]);

    expect(sent).toEqual({ sent: 2, pending: [], lost: [] });
    expect(sendImage).toHaveBeenCalledTimes(2);
    expect(sendImage).toHaveBeenNthCalledWith(1, {}, "group@test", "https://resa.test/qr/s1", "Court pour s1");
    expect(sendImage).toHaveBeenNthCalledWith(2, {}, "group@test", "https://resa.test/qr/s3", "Court pour s3");
  });

  it("saute un court sans QR disponible sans rien envoyer pour lui", async () => {
    vi.mocked(getBookingQr).mockResolvedValue({ found: true, qrAvailable: false });

    const sent = await sendBookingQrCodes(deps, "group@test", [booking("s1", 1, "10H30")]);

    expect(sent).toEqual({ sent: 0, pending: [], lost: [expect.stringContaining("court 1 (10H30)")] });
    expect(sendImage).not.toHaveBeenCalled();
  });

  it("continue sur les autres courts quand un appel échoue (best-effort)", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getBookingQr).mockImplementation(async (_client, sessionId) => {
      if (sessionId === "s1") throw new Error("resa-squash KO");
      return { found: true, url: "https://resa.test/qr/s3", caption: "Court 2" };
    });

    const sent = await sendBookingQrCodes(deps, "group@test", [booking("s1", 1, "10H30"), booking("s3", 2, "10H30")]);

    expect(sent).toEqual({ sent: 1, pending: [booking("s1", 1, "10H30")], lost: [] });
    expect(sendImage).toHaveBeenCalledOnce();
    consoleErrorSpy.mockRestore();
  });
});

describe("sendQrCodesWithRetry", () => {
  beforeEach(() => vi.clearAllMocks());
  const available = { found: true, qrAvailable: true, url: "https://resa.test/qr", caption: "c" };
  const bookings = [booking("s1", 1, "10H30"), booking("s3", 2, "10H30")];

  it("QR pas encore prêt : envoie les autres et mémorise seulement le court manquant", async () => {
    vi.mocked(getBookingQr).mockImplementation(async (_client, id) =>
      id === "s1" ? { found: true, qrAvailable: false, reason: "QR_PENDING" } : available,
    );
    await sendQrCodesWithRetry(deps, "job-1", "group@test", bookings);
    expect(sendImage).toHaveBeenCalledOnce();
    expect(addJobRunQrPending).toHaveBeenCalledWith(undefined, "job-1", [{ jid: "group@test", ...booking("s1", 1, "10H30") }]);
  });

  it("échec d'envoi WhatsApp : pas redemandé (l'image a pu partir)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getBookingQr).mockResolvedValue(available);
    vi.mocked(sendImage).mockRejectedValueOnce(new Error("timeout"));
    await sendQrCodesWithRetry(deps, "job-1", "group@test", bookings);
    expect(addJobRunQrPending).not.toHaveBeenCalled();
    expect(vi.mocked(sendTelegramMessage).mock.calls[0]![1]).toContain("court 1 (10H30)");
    spy.mockRestore();
  });

  it("WhatsApp déconnecté : rien n'est parti, le court est redemandé", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getBookingQr).mockResolvedValue(available);
    vi.mocked(sendImage).mockRejectedValueOnce(new Error("Error: Not connected"));
    await sendQrCodesWithRetry(deps, "job-1", "group@test", bookings);
    expect(addJobRunQrPending).toHaveBeenCalledWith(undefined, "job-1", [{ jid: "group@test", ...booking("s1", 1, "10H30") }]);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("reste d'une étape précédente : effacé pour ces courts (pas de doublon), gardé pour un autre groupe", async () => {
    vi.mocked(getBookingQr).mockResolvedValue(available);
    const other = { jid: "autre@test", ...booking("s1", 1, "10H30") };
    vi.mocked(takeJobRunQrPending).mockResolvedValueOnce([{ jid: "group@test", ...booking("s1", 1, "10H30") }, other]);
    await sendQrCodesWithRetry(deps, "job-1", "group@test", bookings);
    expect(addJobRunQrPending).toHaveBeenCalledWith(undefined, "job-1", [other]);
  });

  it("échec d'écriture en base : ne lève pas, signalé sur Telegram", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getBookingQr).mockResolvedValue({ found: true, qrAvailable: false, reason: "QR_PENDING" });
    vi.mocked(addJobRunQrPending).mockRejectedValueOnce(new Error("db down"));
    await expect(sendQrCodesWithRetry(deps, "job-1", "group@test", bookings)).resolves.toBeUndefined();
    expect(sendTelegramMessage).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
