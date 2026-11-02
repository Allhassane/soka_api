import { LigneCampagne, planifierRapatriement } from './merge-archived-campaigns.lib';

/**
 * Rapatriement des paiements de deux campagnes ARCHIVÉES (doublons créés le 30/09/2026) vers les
 * campagnes principales. Ces tests verrouillent ce qui décide de ce qui bouge : le prix UNITAIRE,
 * la cohérence paiement ↔ ligne, et le quota de la campagne cible.
 */

const SOURCE = 'campagne-archivee';

const ligne = (over: Partial<LigneCampagne> = {}): LigneCampagne => ({
  uuid: 'l-1',
  beneficiary_uuid: 'b-1',
  beneficiary_name: 'KOUASSI Awa',
  amount: 15000,
  quantity: 1,
  status: 'success',
  payment_uuid: 'p-1',
  payment_source: 'subscription',
  payment_source_uuid: SOURCE,
  payment_status: 'paid',
  ...over,
});

const plan = (lignes: LigneCampagne[], opts: { quota?: number | null; deja?: [string, number][]; tarif?: number } = {}) =>
  planifierRapatriement({
    lignes,
    source: { uuid: SOURCE, type: 'subscription' },
    tarif: opts.tarif ?? 15000,
    quota: opts.quota === undefined ? 5 : opts.quota,
    unitesDejaSurCible: new Map(opts.deja ?? []),
  });

describe('planifierRapatriement - ce qui est déplacé', () => {
  it('retient toute ligne au prix unitaire de la campagne, quels que soient sa quantité et son statut', () => {
    const p = plan([
      ligne(),
      ligne({ uuid: 'l-2', amount: 30000, quantity: 2, payment_uuid: 'p-2' }),
      ligne({ uuid: 'l-3', status: 'fail', payment_uuid: 'p-3', payment_status: 'failed' }),
      ligne({ uuid: 'l-4', status: 'canceled', payment_uuid: 'p-4', payment_status: 'cancelled' }),
    ]);

    expect(p.retenues.map((l) => l.uuid)).toEqual(['l-1', 'l-2', 'l-3', 'l-4']);
    expect(p.ecartees).toEqual([]);
  });

  it('écarte une ligne dont le prix UNITAIRE diffère, même si son montant égale le tarif', () => {
    // 15 000 pour 150 unités = 100 l'unité : ce n'est pas un abonnement à 15 000.
    const p = plan([ligne(), ligne({ uuid: 'l-2', amount: 15000, quantity: 150, payment_uuid: 'p-2' })]);

    expect(p.retenues.map((l) => l.uuid)).toEqual(['l-1']);
    expect(p.ecartees.map((l) => l.uuid)).toEqual(['l-2']);
  });

  it('compare correctement un montant DECIMAL rendu en texte par MySQL (10200.00)', () => {
    const p = plan([ligne({ amount: Number('10200.00'), quantity: 1 })], { tarif: 10200 });

    expect(p.retenues).toHaveLength(1);
  });

  it('écarte une ligne sans quantité plutôt que de diviser par zéro', () => {
    const p = plan([ligne({ quantity: 0 })]);

    expect(p.retenues).toEqual([]);
    expect(p.ecartees).toHaveLength(1);
  });

  it('liste les paiements à repointer une seule fois, sans les lignes sans paiement', () => {
    const p = plan([
      ligne(),
      ligne({ uuid: 'l-2', payment_uuid: 'p-1' }),
      ligne({ uuid: 'l-3', payment_uuid: null, payment_source: null, payment_source_uuid: null, payment_status: null }),
    ]);

    expect(p.paiements).toEqual(['p-1']);
  });
});

describe('planifierRapatriement - garde-fous', () => {
  it('🚨 signale un paiement qui ne pointe pas la campagne de sa ligne : les deux tables divergent déjà', () => {
    const p = plan([ligne(), ligne({ uuid: 'l-2', payment_uuid: 'p-2', payment_source_uuid: 'autre-campagne' })]);

    expect(p.divergentes.map((l) => l.uuid)).toEqual(['l-2']);
  });

  it('🚨 signale un paiement d’un autre type (un don rattaché à une ligne d’abonnement)', () => {
    const p = plan([ligne({ payment_source: 'donation' })]);

    expect(p.divergentes).toHaveLength(1);
  });

  it('🚨 quota : unités RÉUSSIES déjà sur la cible + unités réussies rapatriées au-delà du quota', () => {
    const p = plan(
      [
        ligne({ beneficiary_uuid: 'b-1', quantity: 2, amount: 30000 }),
        ligne({ uuid: 'l-2', beneficiary_uuid: 'b-2', payment_uuid: 'p-2' }),
        // Une ligne échouée ne consomme pas de quota : elle ne doit pas créer de dépassement.
        ligne({ uuid: 'l-3', beneficiary_uuid: 'b-3', status: 'fail', payment_uuid: 'p-3', payment_status: 'failed' }),
      ],
      { quota: 5, deja: [['b-1', 4], ['b-2', 4], ['b-3', 5]] },
    );

    expect(p.depassements).toEqual([
      { beneficiary_uuid: 'b-1', beneficiary_name: 'KOUASSI Awa', unites_apres: 6, quota: 5 },
    ]);
    expect(p.unitesMaxApres).toBe(6);
  });

  it('quota de 1 (Zaimu) : un bénéficiaire déjà servi sur la cible dépasse dès la première unité rapatriée', () => {
    const p = plan([ligne({ amount: 10200 })], { tarif: 10200, quota: 1, deja: [['b-1', 1]] });

    expect(p.depassements).toHaveLength(1);
  });

  it('un bénéficiaire qui reste sous le quota n’est pas un dépassement', () => {
    const p = plan([ligne(), ligne({ uuid: 'l-2', payment_uuid: 'p-2' })], { quota: 5, deja: [['b-1', 3]] });

    expect(p.depassements).toEqual([]);
    expect(p.unitesMaxApres).toBe(5);
  });

  it('sans quota sur la cible, aucun dépassement n’est possible', () => {
    const p = plan([ligne({ quantity: 9, amount: 135000 })], { quota: null, deja: [['b-1', 50]] });

    expect(p.depassements).toEqual([]);
  });
});
