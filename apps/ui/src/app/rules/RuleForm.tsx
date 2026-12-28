import type { BookingRule } from "@squash-assistant/db/schema";
import { formatDateTimeParis } from "../../lib/datetime";
import { upsertRuleAction } from "../actions";
import { ScheduleFields } from "../components/ScheduleFields";
import type { ScheduleDefaults } from "../../lib/scheduleDefaults";
import { MemberPicker } from "../components/MemberPicker";
import { ReservationNotifyGroupField, type WhatsappGroupOption } from "../components/ReservationNotifyGroupField";
import { RuleGeneratorPanel } from "../components/RuleGeneratorPanel";

interface RuleFormProps {
  rule?: BookingRule;
  /** Pré-remplit tous les champs (sauf id/enabled) depuis une règle existante — duplication (bouton "Dupliquer"). */
  cloneFromRule?: BookingRule;
  /** Pré-remplit et verrouille le groupe WhatsApp en création — la règle est toujours créée depuis la page d'un groupe. */
  whatsappGroupJid?: string;
  /** Libellé lisible du groupe WhatsApp (huddle-bot `list_groups`), affiché à côté du JID si résolu. */
  whatsappGroupName?: string;
  /** Libellé lisible du groupe resa-squash (`list_my_groups`), affiché à côté du groupId si résolu. */
  resaSquashGroupName?: string;
  /** userId resa-squash → « Pseudo (Prénom NOM) » (`list_group_members`), pour afficher les noms des réservataires prioritaires. */
  groupMemberNames?: Record<string, string>;
  /** Groupes WhatsApp disponibles (huddle-bot) pour le sélecteur de notification des réservations. */
  whatsappGroups?: WhatsappGroupOption[];
  /** userId resa-squash → « Pseudo (Prénom NOM) » des favoris du compte (`list_my_favorites`) — vivier de choix du joker (ADR-024). */
  favoriteNames?: Record<string, string>;
  /** userId resa-squash → « Pseudo (Prénom NOM) » des membres de tous les groupes du compte — vivier des prête-noms (ADR-029 amendé). */
  lenderNames?: Record<string, string>;
  /** Timestamps bruts de la ligne DB (pas dans BookingRule, cf. schema.ts) — affichage informatif seulement. */
  createdAt?: Date;
  updatedAt?: Date;
  /** Règle verrouillée (référencée par un scénario, cf. ruleHasScenarios) — affichage seul, aucune sauvegarde possible. */
  readOnly?: boolean;
  /** Défauts globaux de planification (/settings) — pré-remplissent le bloc Planification d'une nouvelle règle (sans effet en édition/duplication). */
  scheduleDefaults?: ScheduleDefaults;
  /** ID généré côté serveur (randomUUID) pour une nouvelle règle — l'utilisateur n'a pas à le choisir, juste à le voir (ex. distinguer des noms dupliqués). */
  generatedId?: string;
  /** Description en français mise en cache (bookingRules.description) ou calculée à la volée — absente en création. Affichée dans le même <details> que le générateur assisté. */
  description?: string;
}

export function RuleForm({
  rule,
  cloneFromRule,
  whatsappGroupJid,
  whatsappGroupName,
  resaSquashGroupName,
  groupMemberNames,
  favoriteNames,
  lenderNames,
  whatsappGroups = [],
  createdAt,
  updatedAt,
  readOnly = false,
  scheduleDefaults,
  generatedId,
  description,
}: RuleFormProps) {
  const isNew = !rule;
  // `source` fournit les valeurs par défaut de tous les champs sauf id/enabled :
  // en édition c'est la règle elle-même, en duplication c'est la règle source à copier.
  const source = rule ?? cloneFromRule;
  const id = rule?.id ?? generatedId ?? "";
  const groupJid = rule?.whatsappGroupJid ?? whatsappGroupJid ?? "";
  const defaultName = cloneFromRule ? `${cloneFromRule.name ?? cloneFromRule.id} (copie)` : (rule?.name ?? "");
  // Le picker (nom + userId, liste vivante) remplace le champ texte CSV — gardé en repli
  // (masqué en hidden, jamais perdu) seulement quand les membres du groupe resa-squash sont
  // inconnus (erreur MCP, etc.), seul cas où on ne peut pas proposer de liste à choisir.
  const hasGroupMembers = Object.keys(groupMemberNames ?? {}).length > 0;
  // Un prête-nom peut venir de n'importe quel groupe du compte (ex. Hugo, du samedi, pour le
  // mardi — ADR-029 amendé) : vivier = tous les groupes (libellés « — non réinscrit » compris,
  // donc prioritaires), complété par le groupe de la règle si le vivier est indisponible.
  const lenderCandidateNames = { ...groupMemberNames, ...lenderNames };
  const hasLenderCandidates = Object.keys(lenderCandidateNames).length > 0;
  // Le joker (le gérant du club) est un joueur des favoris du compte, pas nécessairement membre
  // du groupe : on propose la liste des favoris plutôt que celle des membres (ADR-024).
  const favoriteEntries = Object.entries(favoriteNames ?? {}).sort((a, b) => a[1].localeCompare(b[1]));
  const currentJokerId = source?.jokerBookerId ?? "";
  // Un joker déjà enregistré mais absent des favoris (retiré des favoris, ou saisi avant que la
  // liste n'existe) doit rester sélectionné : sans cette option, le <select> l'effacerait en silence.
  const jokerMissingFromFavorites = currentJokerId !== "" && !(currentJokerId in (favoriteNames ?? {}));

  return (
    <form action={upsertRuleAction}>
      <input type="hidden" name="isNew" value={isNew.toString()} />
      <input type="hidden" name="whatsappGroupJid" value={groupJid} />

      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
      <details style={{ marginBottom: "1.5rem" }}>
        <summary className="muted">Description détaillée (générée automatiquement)</summary>
        {description && <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.9rem" }}>{description}</pre>}
        <RuleGeneratorPanel enabled={rule?.enabled ?? false} />
      </details>

      <div className="form-grid">
        <label>
          ID de la règle (généré automatiquement, non modifiable)
          <input type="text" name="id" value={id} required readOnly />
        </label>
        <label>
          Nom (affiché dans l'UI, l'id reste le slug technique)
          <input type="text" name="name" defaultValue={defaultName} placeholder="ex. Squashacadémie — mardi" />
        </label>
        <label>
          Groupe WhatsApp (JID){whatsappGroupName ? ` — ${whatsappGroupName}` : ""}
          <input type="text" value={groupJid} readOnly />
        </label>
        <ReservationNotifyGroupField
          pollGroupJid={groupJid}
          pollGroupName={whatsappGroupName}
          initialNotifyJid={source?.reservationNotifyWhatsappGroupJid ?? null}
          groups={whatsappGroups}
        />
        <label>
          Groupe resa-squash (ID){resaSquashGroupName ? ` — ${resaSquashGroupName}` : ""}
          <input type="text" name="resaSquashGroupId" defaultValue={source?.resaSquashGroupId} required />
        </label>
        <label>
          Heures candidates (séparées par virgules)
          <input
            type="text"
            name="candidateStartTimes"
            defaultValue={source?.candidateStartTimes.join(", ")}
            placeholder="18H45, 19H30"
            required
          />
        </label>
        <ScheduleFields
          targetWeekday={source?.targetWeekday}
          pollDaysBefore={source?.pollDaysBefore}
          pollTime={source?.pollTime}
          decisionDaysBefore={source?.decisionDaysBefore}
          decisionTime={source?.decisionTime}
          confirmationTime={source?.confirmationTime}
          defaults={scheduleDefaults}
        />
        <label>
          Flou horaire du sondage auto (minutes après l&apos;heure configurée, 0 = immédiat)
          <input
            type="number"
            name="cronJitterWindowMinutes"
            defaultValue={source?.cronJitterWindowMinutes ?? 60}
            min={0}
            max={120}
            required
          />
        </label>
        <label>
          Max réservations / joueur
          <input
            type="number"
            name="maxReservationsPerPlayer"
            defaultValue={source?.maxReservationsPerPlayer ?? 2}
            required
          />
        </label>
        <label>
          Max terrains / créneau
          <input type="number" name="maxCourtsPerSlot" defaultValue={source?.maxCourtsPerSlot ?? 3} required />
        </label>
        <label>
          Min joueurs / court
          <input type="number" name="minPlayersPerCourt" defaultValue={source?.minPlayersPerCourt ?? 2} required />
        </label>
        <label>
          Max joueurs / court
          <input type="number" name="maxPlayersPerCourt" defaultValue={source?.maxPlayersPerCourt ?? 3} required />
        </label>
        {hasGroupMembers ? (
          <input type="hidden" name="priorityBookers" defaultValue={source?.priorityBookers.join(", ")} />
        ) : (
          <label>
            Réservataires prioritaires (userIds, séparés par virgules)
            <input type="text" name="priorityBookers" defaultValue={source?.priorityBookers.join(", ")} />
          </label>
        )}
        {hasGroupMembers && (
          <label style={{ gridColumn: "1 / -1" }}>
            Réservataires prioritaires
            <MemberPicker
              groupMemberNames={groupMemberNames ?? {}}
              targetFieldName="priorityBookers"
              initialSelected={source?.priorityBookers ?? []}
            />
          </label>
        )}
        <label>
          Priorité des courts (numéros, séparés par virgules)
          <input type="text" name="courtPriority" defaultValue={source?.courtPriority.join(", ")} placeholder="4, 3, 2, 1" />
        </label>
        <label>
          <input
            type="checkbox"
            name="preferMinPlayersPerCourt"
            defaultChecked={source?.preferMinPlayersPerCourt ?? true}
          />{" "}
          Préférer le nombre min de joueurs par court
        </label>
        <label>
          Fenêtre de disponibilité (heures après la 1ère heure candidate)
          <input
            type="number"
            name="availabilityWindowHours"
            defaultValue={source?.availabilityWindowHours ?? 3}
            min={0}
            required
          />
        </label>
        <label>
          <input
            type="checkbox"
            name="requireTelegramGoForAutoJobs"
            defaultChecked={source?.requireTelegramGoForAutoJobs ?? true}
          />{" "}
          Attendre la confirmation Telegram &quot;go&quot; pour les jobs automatiques
        </label>
        <label>
          <input
            type="checkbox"
            name="nextDayReminderEnabled"
            defaultChecked={source?.nextDayReminderEnabled ?? false}
          />{" "}
          Confirmation WhatsApp des réservations (jour et heure du bloc Planification, groupe de confirmation ci-dessous)
        </label>
        <label>
          <input
            type="checkbox"
            name="startReminderEnabled"
            defaultChecked={source?.startReminderEnabled ?? false}
          />{" "}
          Rappel avant le match
        </label>
        <label>
          Minutes avant le premier créneau réservé
          <input
            type="number"
            name="startReminderMinutesBefore"
            defaultValue={source?.startReminderMinutesBefore ?? 120}
            min={30}
            max={360}
            step={1}
          />
        </label>
        <p className="muted">
          Le jour du match, même contenu que la confirmation, plus les QR d&apos;accès en réservation réelle (TeamR ne les fournit pas avant : sans rappel, une réservation prise avant le jour du match n&apos;aura pas de QR), envoyé dans le groupe de
          confirmation ci-dessous, à ±10 min près. Inactif si la décision a lieu le jour du match.
        </p>
        <ReservationNotifyGroupField
          pollGroupJid={groupJid}
          pollGroupName={whatsappGroupName}
          initialNotifyJid={source?.confirmationNotifyWhatsappGroupJid ?? null}
          groups={whatsappGroups}
          legend="Groupe de confirmation des réservations"
          description="Destinataire de la confirmation WhatsApp (étape 5), du rappel avant le match et de ses QR codes (étape 6) — réglage indépendant de l'annonce (étape 4) : modifier l'un ne déplace pas l'autre."
          modeFieldName="confirmationNotifyMode"
          jidFieldName="confirmationNotifyWhatsappGroupJid"
        />
        <label>
          <input
            type="checkbox"
            name="pinMessagesEnabled"
            defaultChecked={source?.pinMessagesEnabled ?? false}
          />{" "}
          Épingler le sondage puis l&apos;annonce des réservations dans WhatsApp
        </label>
        <label>
          Plafond de résas / joueur / jour (limite de courtoisie, pas TeamR)
          <input
            type="number"
            name="maxDailyReservationsPerPlayer"
            defaultValue={source?.maxDailyReservationsPerPlayer ?? 2}
            min={1}
            max={6}
            required
          />
        </label>
        <label>
          Marge joueurs imprévus (ex. 1 si souvent un joueur en plus se présente sans avoir voté)
          <input
            type="number"
            name="unexpectedPlayersMargin"
            defaultValue={source?.unexpectedPlayersMargin ?? 0}
            min={0}
            max={4}
            required
          />
        </label>
        {hasLenderCandidates ? (
          <input type="hidden" name="substituteBookers" defaultValue={source?.substituteBookers.join(", ")} />
        ) : (
          <label>
            Prête-noms (userIds, séparés par virgules, par ordre de priorité)
            <input type="text" name="substituteBookers" defaultValue={source?.substituteBookers.join(", ")} />
          </label>
        )}
        {hasLenderCandidates && (
          <label style={{ gridColumn: "1 / -1" }}>
            Prête-noms (membres de tous les groupes)
            <MemberPicker
              groupMemberNames={lenderCandidateNames}
              addLabel="+ Ajouter depuis les membres de tous les groupes…"
              targetFieldName="substituteBookers"
              initialSelected={source?.substituteBookers ?? []}
            />
          </label>
        )}
        <label style={{ gridColumn: "1 / -1" }}>
          Joker — remplace un joueur refusé par TeamR (pas réinscrit, ou quota atteint)
          {favoriteEntries.length > 0 ? (
            <select name="jokerBookerId" defaultValue={currentJokerId}>
              <option value="">Aucun joker (une réservation refusée fait échouer le lot)</option>
              {favoriteEntries.map(([userId, name]) => (
                <option key={userId} value={userId}>
                  {name}
                </option>
              ))}
              {jokerMissingFromFavorites && (
                <option value={currentJokerId}>{currentJokerId} (hors favoris)</option>
              )}
            </select>
          ) : (
            <input
              type="text"
              name="jokerBookerId"
              defaultValue={currentJokerId}
              placeholder="userId — laisser vide pour ne pas utiliser de joker"
            />
          )}
          <small className="muted">
            Choisi parmi les favoris du compte resa-squash (seuls les joueurs réinscrits y figurent).
          </small>
        </label>
      </div>

      {!readOnly && (
        <div className="form-actions">
          <button type="submit" className="button-primary">
            {isNew ? "Créer" : "Enregistrer"}
          </button>
        </div>
      )}
      </fieldset>
      {(createdAt || updatedAt) && (
        <p className="muted" style={{ marginTop: "1rem", fontSize: "0.8rem" }}>
          {createdAt && <>Créée le {formatDateTimeParis(createdAt)}</>}
          {createdAt && updatedAt && " — "}
          {updatedAt && <>Modifiée le {formatDateTimeParis(updatedAt)}</>}
        </p>
      )}
    </form>
  );
}
