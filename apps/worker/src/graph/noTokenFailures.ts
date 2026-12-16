import { NO_TEAMR_TOKEN_FOR_USER } from "../planning/jokerSubstitution.js";
import type { ReservationFailure } from "./state.js";

/** Consigne au joueur principal sans token TeamR : il doit se connecter une fois sur resa-squash. */
export function noTokenLabel(name: string): string {
  return `${name} doit se connecter une fois sur resa-squash`;
}

export interface NoTokenResolution {
  failures: ReservationFailure[];
  /** Pseudos résolus des joueurs sans token, dédoublonnés, jamais un id brut. */
  noTokenNames: string[];
}

/**
 * Résout une seule fois le pseudo des joueurs principaux refusés faute de token TeamR : le
 * libellé généré par `describeRefusal` (synchrone, donc avec l'id) est réécrit avec le pseudo,
 * sauf si resa-squash a transmis un message TeamR (il reste prioritaire). Module pur : l'annuaire
 * est injecté. Annuaire en échec ou pseudo inconnu → l'id reste dans le message, mais n'entre
 * jamais dans `noTokenNames` (consommé par les messages aux joueurs).
 */
export async function resolveNoTokenFailures(
  failures: readonly ReservationFailure[],
  loadNames: (ids: readonly string[]) => Promise<Record<string, string>>,
): Promise<NoTokenResolution> {
  const noToken = failures.filter((f) => f.reason === NO_TEAMR_TOKEN_FOR_USER);
  if (noToken.length === 0) return { failures: [...failures], noTokenNames: [] };

  const ids = [...new Set(noToken.map((f) => f.userId))];
  const names = await loadNames(ids).catch(() => null);
  if (!names) return { failures: [...failures], noTokenNames: [] };

  const rewritten = failures.map((f) => {
    const name = names[f.userId];
    if (f.reason !== NO_TEAMR_TOKEN_FOR_USER || !name || f.message !== noTokenLabel(f.userId)) return f;
    return { ...f, message: noTokenLabel(name) };
  });
  const noTokenNames = ids.map((id) => names[id]).filter((name): name is string => Boolean(name));
  return { failures: rewritten, noTokenNames };
}
