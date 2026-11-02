/**
 * Règles du rapatriement des campagnes archivées (`seed-merge-archived-campaigns.ts`), isolées
 * du SQL pour être testées : ce qui bouge, ce qui reste, et ce qui doit tout arrêter.
 */

/** Une ligne d'abonnement (`subscription_payments`) ou de Zaimu (`donate_payments`) et son paiement. */
export type LigneCampagne = {
  uuid: string;
  beneficiary_uuid: string | null;
  beneficiary_name: string | null;
  /** Montant TOTAL de la ligne (prix unitaire × quantité). */
  amount: number;
  quantity: number;
  /** Statut de la ligne (`success`, `fail`, `canceled`…). */
  status: string;
  payment_uuid: string | null;
  /** `payments.source` : `subscription` ou `donation`. */
  payment_source: string | null;
  /** `payments.source_uuid` : la CAMPAGNE que le paiement désigne. */
  payment_source_uuid: string | null;
  payment_status: string | null;
};

export type Depassement = {
  beneficiary_uuid: string;
  beneficiary_name: string | null;
  unites_apres: number;
  quota: number;
};

export type PlanRapatriement = {
  /** Lignes à déplacer : prix unitaire égal au tarif, tous statuts confondus. */
  retenues: LigneCampagne[];
  /** Lignes laissées en place : prix unitaire différent (ou quantité nulle). */
  ecartees: LigneCampagne[];
  /** Lignes dont le paiement ne désigne pas la campagne source (ou pas le bon type) : tout s'arrête. */
  divergentes: LigneCampagne[];
  /** Paiements à repointer, sans doublon. */
  paiements: string[];
  /** Bénéficiaires dont les unités RÉUSSIES dépasseraient le quota de la cible : tout s'arrête. */
  depassements: Depassement[];
  /** Unités réussies au maximum chez un bénéficiaire rapatrié, après rapatriement (0 si aucun). */
  unitesMaxApres: number;
};

/**
 * Le prix UNITAIRE (`amount / quantity`) décide, jamais le montant de la ligne : une ligne à
 * 30 000 pour 2 unités est un abonnement à 15 000, une ligne à 15 000 pour 150 unités n'en est pas
 * un. Les montants DECIMAL arrivent en texte : comparaison au centime près.
 */
const auTarif = (l: LigneCampagne, tarif: number) =>
  l.quantity > 0 && Math.abs(Number(l.amount) - tarif * l.quantity) < 0.005;

export function planifierRapatriement(input: {
  lignes: LigneCampagne[];
  source: { uuid: string; type: 'subscription' | 'donation' };
  tarif: number;
  quota: number | null;
  /** Unités RÉUSSIES déjà portées par la campagne cible, par bénéficiaire. */
  unitesDejaSurCible: Map<string, number>;
}): PlanRapatriement {
  const retenues = input.lignes.filter((l) => auTarif(l, input.tarif));
  const ecartees = input.lignes.filter((l) => !auTarif(l, input.tarif));

  const divergentes = retenues.filter(
    (l) =>
      l.payment_uuid !== null &&
      (l.payment_source_uuid !== input.source.uuid || l.payment_source !== input.source.type),
  );

  const paiements = [...new Set(retenues.map((l) => l.payment_uuid).filter((u): u is string => !!u))];

  // Le quota se compte en unités RÉUSSIES par bénéficiaire, comme à l'encaissement.
  const unites = new Map(input.unitesDejaSurCible);
  const noms = new Map<string, string | null>();
  for (const l of retenues) {
    if (l.status !== 'success' || !l.beneficiary_uuid) continue;
    unites.set(l.beneficiary_uuid, (unites.get(l.beneficiary_uuid) ?? 0) + l.quantity);
    noms.set(l.beneficiary_uuid, l.beneficiary_name);
  }

  const depassements: Depassement[] = [];
  let unitesMaxApres = 0;
  for (const [beneficiaire, nom] of noms) {
    const apres = unites.get(beneficiaire) ?? 0;
    unitesMaxApres = Math.max(unitesMaxApres, apres);
    if (input.quota !== null && apres > input.quota) {
      depassements.push({ beneficiary_uuid: beneficiaire, beneficiary_name: nom, unites_apres: apres, quota: input.quota });
    }
  }

  return { retenues, ecartees, divergentes, paiements, depassements, unitesMaxApres };
}
