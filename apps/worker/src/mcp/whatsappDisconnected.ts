/**
 * Le listener huddle-bot refuse la demande avant tout envoi quand la session WhatsApp est
 * déconnectée (« Not connected ») : retenter ne peut donc rien envoyer en double. La coupure
 * elle-même est alertée côté homelab (HuddleBotWhatsAppDown, ADR-014 de huddle-bot).
 */
export function isWhatsappDisconnectedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("Not connected");
}
