import {
  construireFeuillesAbonnes,
  entetePalier,
  ongletPalier,
} from './accounting-subscribers-sheet';

const paliers = [
  { uuid: 'L-SG', name: 'SOUS_GROUPE', order: 4 },
  { uuid: 'L-NAT', name: 'NATIONAL', order: 0 },
  { uuid: 'L-REG', name: 'REGION', order: 1 },
  { uuid: 'L-CR', name: 'CENTRE_REGIONAL', order: 2 },
  { uuid: 'L-CH', name: 'CHAPITRE', order: 3 },
];

// Deux « SOUS-GROUPE 1 » dans deux branches : seule la chaîne des paliers les distingue.
const structures = [
  { uuid: 'NAT', name: 'NATIONAL', parent_uuid: null, level_uuid: 'L-NAT' },
  { uuid: 'R1', name: 'JUSTICE', parent_uuid: 'NAT', level_uuid: 'L-REG' },
  { uuid: 'R2', name: 'LUTTER ENSEMBLE', parent_uuid: 'NAT', level_uuid: 'L-REG' },
  { uuid: 'CR1', name: 'CENTRE REGIONAL 1', parent_uuid: 'R1', level_uuid: 'L-CR' },
  { uuid: 'CR2', name: 'CENTRE REGIONAL 1', parent_uuid: 'R2', level_uuid: 'L-CR' },
  { uuid: 'CH1', name: 'FUKYO', parent_uuid: 'CR1', level_uuid: 'L-CH' },
  { uuid: 'CH2', name: 'SINCERITE', parent_uuid: 'CR2', level_uuid: 'L-CH' },
  { uuid: 'SG1', name: 'SOUS-GROUPE 1', parent_uuid: 'CH1', level_uuid: 'L-SG' },
  { uuid: 'SG2', name: 'SOUS-GROUPE 1', parent_uuid: 'CH2', level_uuid: 'L-SG' },
];

describe('construireFeuillesAbonnes', () => {
  const abonnes = [
    { nom: 'ZRO BERNARD', structure_uuid: 'SG2', abonnements: 1 },
    { nom: 'AKABRA ERIC', structure_uuid: 'SG1', abonnements: 2 },
    // Rattaché au chapitre : absent de la feuille Sous-Groupe, présent au-dessus.
    { nom: 'BANA NICOLAS', structure_uuid: 'CH1', abonnements: 5 },
  ];
  const feuilles = construireFeuillesAbonnes(abonnes, structures, paliers);
  const parNom = Object.fromEntries(feuilles.map((f) => [f.nom, f]));

  it('une feuille par palier, sans la racine, dans l’ordre de la pyramide', () => {
    expect(feuilles.map((f) => f.nom)).toEqual([
      'Region',
      'Centre-Regional',
      'Chapitre',
      'Sous-Groupe',
    ]);
  });

  it('les colonnes vont de REGION jusqu’au palier de la feuille', () => {
    expect(parNom['Region'].entetes).toEqual([
      'REGION',
      'Nom et prénom du bénéficiaire',
      "Nombre d'abonnements",
    ]);
    expect(parNom['Sous-Groupe'].entetes).toEqual([
      'REGION',
      'CENTRE REGIONAL',
      'CHAPITRE',
      'SOUS-GROUPE',
      'Nom et prénom du bénéficiaire',
      "Nombre d'abonnements",
    ]);
    expect(parNom['Sous-Groupe'].largeurs).toHaveLength(6);
  });

  it('chaque ligne porte la chaîne de ses paliers, triée par branche puis par nom', () => {
    expect(parNom['Sous-Groupe'].lignes).toEqual([
      ['JUSTICE', 'CENTRE REGIONAL 1', 'FUKYO', 'SOUS-GROUPE 1', 'AKABRA ERIC', 2],
      ['LUTTER ENSEMBLE', 'CENTRE REGIONAL 1', 'SINCERITE', 'SOUS-GROUPE 1', 'ZRO BERNARD', 1],
    ]);
    expect(parNom['Region'].lignes).toEqual([
      ['JUSTICE', 'AKABRA ERIC', 2],
      ['JUSTICE', 'BANA NICOLAS', 5],
      ['LUTTER ENSEMBLE', 'ZRO BERNARD', 1],
    ]);
  });

  it('un bénéficiaire rattaché plus haut manque aux feuilles basses, et il est compté', () => {
    expect(parNom['Chapitre'].lignes).toHaveLength(3);
    expect(parNom['Chapitre'].horsPalier).toBe(0);
    expect(parNom['Sous-Groupe'].lignes).toHaveLength(2);
    expect(parNom['Sous-Groupe'].horsPalier).toBe(1);
  });

  it('structure inconnue ou boucle dans l’arbre : la ligne sort de partout, sans figer', () => {
    const boucle = [
      ...structures,
      { uuid: 'X', name: 'X', parent_uuid: 'Y', level_uuid: 'L-SG' },
      { uuid: 'Y', name: 'Y', parent_uuid: 'X', level_uuid: 'L-CH' },
    ];
    const f = construireFeuillesAbonnes(
      [
        { nom: 'INCONNU', structure_uuid: 'NULLE-PART', abonnements: 1 },
        { nom: 'EN BOUCLE', structure_uuid: 'X', abonnements: 1 },
      ],
      boucle,
      paliers,
    );
    expect(f.find((x) => x.nom === 'Region')!.horsPalier).toBe(2);
    expect(f.find((x) => x.nom === 'Sous-Groupe')!.lignes).toEqual([
      ['', '', 'Y', 'X', 'EN BOUCLE', 1],
    ]);
  });
});

describe('libellés des paliers', () => {
  it('reprend ceux du fichier de l’utilisateur', () => {
    expect(entetePalier('CENTRE_REGIONAL')).toBe('CENTRE REGIONAL');
    expect(entetePalier('SOUS_GROUPE')).toBe('SOUS-GROUPE');
    expect(ongletPalier('CENTRE_REGIONAL')).toBe('Centre-Regional');
    expect(ongletPalier('SOUS_GROUPE')).toBe('Sous-Groupe');
    expect(ongletPalier('REGION')).toBe('Region');
  });
});
