import {
  construireArbre,
  cheminDe,
  dateFr,
  lignesRecap,
  LIBELLE_RATTACHES_CENTRE,
  LIBELLE_SANS_CENTRE,
  nomFeuille,
  nomFichierCentre,
  NoeudStructure,
  ouiNon,
  repartirParCentre,
  valeursPaliers,
} from './export-par-centre.lib';

const n = (uuid: string, name: string, palier: string, parent: string | null): NoeudStructure => ({
  uuid,
  name,
  palier,
  parent_uuid: parent,
});

// NATIONAL › 2 régions ; R1 › CR1 › C1 (2 chapitres de même nom + 1 vide) ; R2 › CR2 › C2 (1 chapitre)
const arbre = construireArbre([
  n('nat', 'NATIONAL', 'NATIONAL', null),
  n('r1', 'JUSTICE', 'REGION', 'nat'),
  n('cr1', 'CENTRE REGIONAL 1', 'CENTRE_REGIONAL', 'r1'),
  n('c1', 'ENDURANCE', 'CENTRE', 'cr1'),
  n('ch1', "SOLEIL D'ESPOIR", 'CHAPITRE', 'c1'),
  n('ch1b', "SOLEIL D'ESPOIR", 'CHAPITRE', 'c1'),
  n('ch1vide', 'AUBE', 'CHAPITRE', 'c1'),
  n('d1', 'DISTRICT A', 'DISTRICT', 'ch1'),
  n('g1', 'GROUPE A', 'GROUPE', 'd1'),
  n('sg1', 'SG A', 'SOUS_GROUPE', 'g1'),
  n('r2', 'LUTTER ENSEMBLE', 'REGION', 'nat'),
  n('cr2', 'CENTRE REGIONAL 2', 'CENTRE_REGIONAL', 'r2'),
  n('c2', 'FUKYO', 'CENTRE', 'cr2'),
  n('ch2', 'MONT', 'CHAPITRE', 'c2'),
]);

const m = (uuid: string, structure_uuid: string | null, lastname = uuid) => ({
  uuid,
  structure_uuid,
  lastname,
  firstname: '',
});

describe('export par centre - règles', () => {
  it('remonte le chemin par palier, la structure comprise', () => {
    const c = cheminDe('sg1', arbre);
    expect(valeursPaliers(c)).toEqual([
      'JUSTICE',
      'CENTRE REGIONAL 1',
      'ENDURANCE',
      "SOLEIL D'ESPOIR",
      'DISTRICT A',
      'GROUPE A',
      'SG A',
    ]);
  });

  it("ne boucle pas sur un cycle dans les données", () => {
    const a = construireArbre([n('x', 'X', 'CENTRE', 'y'), n('y', 'Y', 'REGION', 'x')]);
    expect(cheminDe('x', a).REGION?.name).toBe('Y');
  });

  it('un classeur par centre, une feuille par chapitre, les chapitres vides compris', () => {
    const rep = repartirParCentre([m('a', 'sg1'), m('b', 'ch2')], arbre, null);
    expect(rep.centres.map((c) => c.centre.name)).toEqual(['ENDURANCE', 'FUKYO']);
    expect(rep.centres[0].feuilles.map((f) => f.chapitre?.uuid)).toEqual(['ch1vide', 'ch1', 'ch1b']);
    expect(rep.centres[0].feuilles.find((f) => f.chapitre?.uuid === 'ch1')!.membres).toHaveLength(1);
  });

  it("aucun membre ne disparaît : rattaché au centre, sans centre, structure inconnue", () => {
    const membres = [
      m('a', 'sg1'),
      m('auCentre', 'c1'),
      m('auCR', 'cr1'),
      m('inconnu', 'zzz'),
      m('sansStructure', null),
    ];
    const rep = repartirParCentre(membres, arbre, null);
    const c1 = rep.centres.find((c) => c.centre.uuid === 'c1')!;
    const rattaches = c1.feuilles.find((f) => f.chapitre === null)!;
    expect(rattaches.membres.map((x) => x.membre.uuid)).toEqual(['auCentre']);
    expect(c1.feuilles[c1.feuilles.length - 1].chapitre).toBeNull(); // en dernier
    expect(rep.sansCentre.map((x) => x.membre.uuid).sort()).toEqual(['auCR', 'inconnu', 'sansStructure']);

    const recap = lignesRecap(rep);
    expect(recap.reduce((s, l) => s + l.total, 0)).toBe(membres.length);
    expect(recap.find((l) => l.paliers[3] === LIBELLE_RATTACHES_CENTRE)!.total).toBe(1);
    expect(recap[recap.length - 1]).toEqual({ paliers: [LIBELLE_SANS_CENTRE, '', '', ''], total: 3 });
  });

  it('périmètre : seuls les membres et chapitres du sous-arbre des racines', () => {
    const rep = repartirParCentre([m('a', 'sg1'), m('b', 'ch2'), m('c', 'zzz')], arbre, ['r2']);
    expect(rep.centres.map((c) => c.centre.uuid)).toEqual(['c2']);
    expect(rep.centres[0].feuilles[0].membres.map((x) => x.membre.uuid)).toEqual(['b']);
    expect(rep.sansCentre).toEqual([]);
  });

  it("périmètre sous le chapitre : la feuille de SON chapitre, avec ses seuls membres", () => {
    const rep = repartirParCentre([m('a', 'sg1'), m('b', 'ch1')], arbre, ['d1']);
    expect(rep.centres).toHaveLength(1);
    expect(rep.centres[0].feuilles.map((f) => f.chapitre?.uuid)).toEqual(['ch1']);
    expect(rep.centres[0].feuilles[0].membres.map((x) => x.membre.uuid)).toEqual(['a']);
  });

  it('périmètre vide : rien', () => {
    const rep = repartirParCentre([m('a', 'sg1')], arbre, []);
    expect(rep.centres).toEqual([]);
    expect(rep.sansCentre).toEqual([]);
  });

  it('trie les membres par district › groupe › sous-groupe › nom', () => {
    const rep = repartirParCentre([m('z', 'sg1', 'ZORO'), m('b', 'ch1', 'BABA'), m('a', 'sg1', 'ADO')], arbre, null);
    const f = rep.centres[0].feuilles.find((x) => x.chapitre?.uuid === 'ch1')!;
    expect(f.membres.map((x) => x.membre.uuid)).toEqual(['b', 'a', 'z']);
  });
});

describe('export par centre - noms', () => {
  it('nom de feuille : 31 caractères, caractères interdits, doublons', () => {
    const deja = new Set<string>();
    expect(nomFeuille("SOLEIL D'ESPOIR", deja)).toBe("SOLEIL D'ESPOIR");
    expect(nomFeuille("soleil d'espoir", deja)).toBe("soleil d'espoir (2)");
    expect(nomFeuille('KOUMASSI REMBLAIS MARCORY ANOUMABO', deja)).toBe('KOUMASSI REMBLAIS MARCORY ANOUM');
    expect(nomFeuille('KOUMASSI REMBLAIS MARCORY ANOUMABO', deja)).toBe('KOUMASSI REMBLAIS MARCORY A (2)');
    expect(nomFeuille('A/B:C?[D]', deja)).toBe('A B C D');
    expect(nomFeuille("'CITE'", deja)).toBe('CITE');
    expect(nomFeuille('', deja)).toBe('Feuille');
    for (const v of deja) expect(v.length).toBeLessThanOrEqual(31);
  });

  it('nom de fichier : minuscules, espaces → _, sans parenthèses, unique', () => {
    const deja = new Set<string>();
    const chemin = cheminDe('c1', arbre);
    expect(nomFichierCentre(chemin, deja)).toBe('justice_centre_regional_1_endurance.xlsx');
    expect(nomFichierCentre(chemin, deja)).toBe('justice_centre_regional_1_endurance_2.xlsx');
    const bizarre = construireArbre([
      n('r', 'A/B', 'REGION', null),
      n('cr', 'CENTRE  REGIONAL 1 (CITADELLE DE LA PAIX)', 'CENTRE_REGIONAL', 'r'),
      n('c', 'GRAND VŒU?', 'CENTRE', 'cr'),
    ]);
    expect(nomFichierCentre(cheminDe('c', bizarre), deja)).toBe(
      'a_b_centre_regional_1_citadelle_de_la_paix_grand_vœu.xlsx',
    );
    const r3 = construireArbre([n('r', 'JUSTICE', 'REGION', null), n('cr', 'CENTRE  REGIONAL 3(JUS)', 'CENTRE_REGIONAL', 'r'), n('c', 'COURANT PUR', 'CENTRE', 'cr')]);
    expect(nomFichierCentre(cheminDe('c', r3), deja)).toBe('justice_centre_regional_3_jus_courant_pur.xlsx');
    for (const f of deja) expect(f).toMatch(/^[^A-Z ()]+$/);
  });
});

describe('export par centre - valeurs', () => {
  it('dates au format JJ/MM/AAAA relu par l\'import', () => {
    expect(dateFr('1990-03-07')).toBe('07/03/1990');
    expect(dateFr(new Date(2020, 0, 5))).toBe('05/01/2020');
    expect(dateFr(null)).toBe('');
  });

  it('booléens en OUI/NON', () => {
    expect(ouiNon(1)).toBe('OUI');
    expect(ouiNon('1')).toBe('OUI');
    expect(ouiNon(0)).toBe('NON');
    expect(ouiNon(null)).toBe('');
  });
});
