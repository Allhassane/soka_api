/**
 * **Export des membres par centre - règles pures** (2026-12-07).
 *
 * Un clic produit une archive ZIP :
 * - un classeur par CENTRE, nommé `region_centre_regional_centre.xlsx` (vrais noms en minuscules,
 *   espaces → `_`, sans parenthèses), avec une feuille par CHAPITRE du centre ;
 * - un classeur `recapitulatif.xlsx` : une ligne par feuille (structure | total dans
 *   l'application | total final | statut | observation), à remplir sur le terrain.
 *
 * Ce fichier ne touche ni la base ni ExcelJS : il répartit, nomme et met en ligne. Le service
 * (`export-par-centre.service.ts`) charge les données et écrit les classeurs.
 *
 * 🚨 Invariant : **aucun membre ne disparaît**. Un membre rattaché directement à un centre va
 * dans la feuille « Rattachés au centre » ; un membre sans centre au-dessus de lui (structure
 * supprimée, absente de l'arbre, ou rattachée au-dessus du palier CENTRE) va dans le classeur
 * `sans_centre.xlsx`. Somme des lignes du récapitulatif = nombre de membres exportés.
 *
 * 🚨 La hiérarchie est remontée par `parent_uuid` en mémoire, PAS par `structure_closure` (qui ne
 * couvre pas tout l'arbre : des membres y disparaîtraient en silence).
 */

/** Paliers exportés en colonnes, du plus haut au plus bas (NATIONAL omis : un seul nœud). */
export const PALIERS = [
  'REGION',
  'CENTRE_REGIONAL',
  'CENTRE',
  'CHAPITRE',
  'DISTRICT',
  'GROUPE',
  'SOUS_GROUPE',
] as const;
export type Palier = (typeof PALIERS)[number];

/**
 * En-têtes des colonnes de structure. Ce sont ceux du format d'import (`import.constants.ts`,
 * `CANON`) : la colonne UUID en fin de ligne est prévue pour une future mise à jour par
 * ré-import, autant que les en-têtes soient déjà les bons.
 */
export const ENTETES_PALIERS: Record<Palier, string> = {
  REGION: 'REGION',
  CENTRE_REGIONAL: 'CENTRE REGIONAL',
  CENTRE: 'CENTRE',
  CHAPITRE: 'CHAPITRE',
  DISTRICT: 'DISTRICT',
  GROUPE: 'GROUPE',
  SOUS_GROUPE: 'SOUS_GROUPE',
};

export const LIBELLE_RATTACHES_CENTRE = 'Rattachés au centre';
export const NOM_FICHIER_SANS_CENTRE = 'sans_centre.xlsx';
export const NOM_FICHIER_RECAP = 'recapitulatif.xlsx';
export const LIBELLE_SANS_CENTRE = 'Sans centre';

export interface NoeudStructure {
  uuid: string;
  name: string;
  parent_uuid: string | null;
  /** Nom du palier (`levels.name`) : REGION, CENTRE, CHAPITRE… */
  palier: string | null;
}

/** Les ancêtres d'une structure (elle comprise), indexés par palier. */
export type Chemin = Partial<Record<Palier, NoeudStructure>>;

export interface Arbre {
  noeuds: Map<string, NoeudStructure>;
  enfants: Map<string, string[]>;
}

export function construireArbre(structures: NoeudStructure[]): Arbre {
  const noeuds = new Map<string, NoeudStructure>();
  const enfants = new Map<string, string[]>();
  for (const s of structures) noeuds.set(s.uuid, s);
  for (const s of structures) {
    if (!s.parent_uuid) continue;
    const liste = enfants.get(s.parent_uuid) ?? [];
    liste.push(s.uuid);
    enfants.set(s.parent_uuid, liste);
  }
  return { noeuds, enfants };
}

/** Remonte de `uuid` jusqu'à la racine ; protégé contre un cycle dans les données. */
export function cheminDe(uuid: string | null | undefined, arbre: Arbre): Chemin {
  const chemin: Chemin = {};
  const vus = new Set<string>();
  let courant = uuid ? arbre.noeuds.get(uuid) : undefined;
  while (courant && !vus.has(courant.uuid)) {
    vus.add(courant.uuid);
    const palier = courant.palier as Palier;
    if ((PALIERS as readonly string[]).includes(palier) && !chemin[palier]) {
      chemin[palier] = courant;
    }
    courant = courant.parent_uuid ? arbre.noeuds.get(courant.parent_uuid) : undefined;
  }
  return chemin;
}

/** Toutes les structures du sous-arbre des racines données (racines comprises). */
export function sousArbre(racines: string[], arbre: Arbre): Set<string> {
  const resultat = new Set<string>();
  const pile = racines.filter((r) => arbre.noeuds.has(r));
  while (pile.length) {
    const u = pile.pop()!;
    if (resultat.has(u)) continue;
    resultat.add(u);
    for (const e of arbre.enfants.get(u) ?? []) pile.push(e);
  }
  return resultat;
}

const comparerFr = (a: string, b: string) =>
  a.localeCompare(b, 'fr', { sensitivity: 'base', numeric: true });

// ---------------------------------------------------------------------------------------------
// Répartition
// ---------------------------------------------------------------------------------------------

export interface MembreAExporter {
  uuid: string;
  structure_uuid: string | null;
  lastname?: string | null;
  firstname?: string | null;
}

export interface FeuilleChapitre<M> {
  /** uuid du chapitre ; `null` pour la feuille « Rattachés au centre ». */
  chapitre: NoeudStructure | null;
  membres: { membre: M; chemin: Chemin }[];
}

export interface ClasseurCentre<M> {
  centre: NoeudStructure;
  chemin: Chemin;
  feuilles: FeuilleChapitre<M>[];
}

export interface Repartition<M> {
  centres: ClasseurCentre<M>[];
  sansCentre: { membre: M; chemin: Chemin }[];
}

/**
 * Répartit les membres par centre puis par chapitre.
 *
 * @param racines `null` = toute l'organisation (administrateur) ; sinon les racines du
 *   périmètre de l'appelant. Seuls les membres de leurs sous-arbres sont exportés. Les feuilles
 *   vides restent : un chapitre du périmètre sans membre figure au récapitulatif avec 0, c'est
 *   une information pour le terrain.
 */
export function repartirParCentre<M extends MembreAExporter>(
  membres: M[],
  arbre: Arbre,
  racines: string[] | null,
): Repartition<M> {
  const perimetre = racines === null ? null : sousArbre(racines, arbre);
  const dansPerimetre = (uuid: string | null | undefined) =>
    perimetre === null || (!!uuid && perimetre.has(uuid));
  const chapitresDesRacines = new Set(
    (racines ?? []).map((r) => cheminDe(r, arbre).CHAPITRE?.uuid).filter(Boolean),
  );

  const centres = new Map<string, ClasseurCentre<M>>();
  const feuille = (centre: NoeudStructure, chapitre: NoeudStructure | null) => {
    let classeur = centres.get(centre.uuid);
    if (!classeur) {
      classeur = { centre, chemin: cheminDe(centre.uuid, arbre), feuilles: [] };
      centres.set(centre.uuid, classeur);
    }
    const cle = chapitre?.uuid ?? null;
    let f = classeur.feuilles.find((x) => (x.chapitre?.uuid ?? null) === cle);
    if (!f) {
      f = { chapitre, membres: [] };
      classeur.feuilles.push(f);
    }
    return f;
  };

  // 1. Les chapitres du périmètre, même vides - et ceux qui CONTIENNENT une racine du
  //    périmètre (un responsable de district voit la feuille de son chapitre).
  for (const n of arbre.noeuds.values()) {
    if (n.palier !== 'CHAPITRE') continue;
    const chemin = cheminDe(n.uuid, arbre);
    if (!chemin.CENTRE) continue;
    if (dansPerimetre(n.uuid) || chapitresDesRacines.has(n.uuid)) feuille(chemin.CENTRE, n);
  }

  // 2. Les membres.
  const sansCentre: { membre: M; chemin: Chemin }[] = [];
  for (const membre of membres) {
    if (!dansPerimetre(membre.structure_uuid)) continue;
    const chemin = cheminDe(membre.structure_uuid, arbre);
    if (!chemin.CENTRE) {
      sansCentre.push({ membre, chemin });
      continue;
    }
    feuille(chemin.CENTRE, chemin.CHAPITRE ?? null).membres.push({ membre, chemin });
  }

  // 3. Tri : centres par région › centre régional › centre ; chapitres par nom, la feuille
  //    « Rattachés au centre » en dernier ; membres par district › groupe › sous-groupe › nom.
  const cle = (c: Chemin, paliers: Palier[]) => paliers.map((p) => c[p]?.name ?? '');
  const comparerListes = (a: string[], b: string[]) => {
    for (let i = 0; i < a.length; i++) {
      const r = comparerFr(a[i], b[i]);
      if (r) return r;
    }
    return 0;
  };
  const trierMembres = (liste: { membre: M; chemin: Chemin }[]) =>
    liste.sort((a, b) =>
      comparerListes(
        [...cle(a.chemin, ['DISTRICT', 'GROUPE', 'SOUS_GROUPE']), a.membre.lastname ?? '', a.membre.firstname ?? ''],
        [...cle(b.chemin, ['DISTRICT', 'GROUPE', 'SOUS_GROUPE']), b.membre.lastname ?? '', b.membre.firstname ?? ''],
      ),
    );

  const liste = [...centres.values()].sort((a, b) =>
    comparerListes(cle(a.chemin, ['REGION', 'CENTRE_REGIONAL', 'CENTRE']), cle(b.chemin, ['REGION', 'CENTRE_REGIONAL', 'CENTRE'])),
  );
  for (const c of liste) {
    c.feuilles.sort((a, b) => {
      if (!a.chapitre) return 1;
      if (!b.chapitre) return -1;
      return comparerFr(a.chapitre.name, b.chapitre.name);
    });
    for (const f of c.feuilles) trierMembres(f.membres);
  }
  trierMembres(sansCentre);

  return { centres: liste, sansCentre };
}

// ---------------------------------------------------------------------------------------------
// Noms de feuilles et de fichiers
// ---------------------------------------------------------------------------------------------

const MAX_FEUILLE = 31;

/**
 * Nom de feuille Excel valide et unique dans le classeur (`deja` est complété).
 * Excel refuse `[]:*?/\`, une apostrophe en tête ou en fin, plus de 31 caractères, et deux
 * feuilles de même nom à la casse près. Deux chapitres d'un même centre peuvent porter le même
 * nom (cas réel : « SOLEIL D'ESPOIR » × 2 dans ENDURANCE) → « … (2) ».
 */
export function nomFeuille(nom: string, deja: Set<string>): string {
  let base = (nom ?? '')
    .replace(/[\[\]:*?/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!base) base = 'Feuille';
  if (base.toLowerCase() === 'history') base = `${base} (1)`;
  base = base.slice(0, MAX_FEUILLE).trim();

  let candidat = base;
  for (let i = 2; deja.has(candidat.toLowerCase()); i++) {
    const suffixe = ` (${i})`;
    candidat = `${base.slice(0, MAX_FEUILLE - suffixe.length).trim()}${suffixe}`;
  }
  deja.add(candidat.toLowerCase());
  return candidat;
}

/**
 * Un morceau de nom de fichier (règle de l'utilisateur, 2026-12-07) : vrai nom en MINUSCULES,
 * espaces → `_`, sans parenthèses, sans caractère interdit sous Windows. Les accents restent.
 */
export function segmentFichier(nom: string | null | undefined): string {
  return (nom ?? '')
    .toLocaleLowerCase('fr')
    .replace(/[()\[\]{}<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
}

/**
 * `region_centre_regional_centre.xlsx` avec les vrais noms ; unique dans l'archive (`deja` est
 * complété, doublon → `_2`). Un palier absent est simplement omis.
 */
export function nomFichierCentre(chemin: Chemin, deja: Set<string>): string {
  const base =
    (['REGION', 'CENTRE_REGIONAL', 'CENTRE'] as Palier[])
      .map((p) => segmentFichier(chemin[p]?.name))
      .filter(Boolean)
      .join('_')
      .slice(0, 180) || 'centre';
  let candidat = base;
  for (let i = 2; deja.has(`${candidat}.xlsx`.toLowerCase()); i++) candidat = `${base}_${i}`;
  const nom = `${candidat}.xlsx`;
  deja.add(nom.toLowerCase());
  return nom;
}

// ---------------------------------------------------------------------------------------------
// Lignes
// ---------------------------------------------------------------------------------------------

/** Date SQL (`YYYY-MM-DD…` ou Date) → `JJ/MM/AAAA`, le format que relit l'import. */
export function dateFr(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(v.getDate())}/${p(v.getMonth() + 1)}/${v.getFullYear()}`;
  }
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v);
}

/** Date + heure, pour les dates techniques (création, modification). */
export function dateHeureFr(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Booléen MySQL (0/1, '0'/'1', true/false) → OUI/NON, que relit l'import (`parseBool`). */
export function ouiNon(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  return v === true || v === 1 || v === '1' || v === 'true' ? 'OUI' : 'NON';
}

/** Valeurs des colonnes de structure, dans l'ordre de `PALIERS`. */
export function valeursPaliers(chemin: Chemin): string[] {
  return PALIERS.map((p) => chemin[p]?.name ?? '');
}

// ---------------------------------------------------------------------------------------------
// Récapitulatif
// ---------------------------------------------------------------------------------------------

export const ENTETES_RECAP_PALIERS: Palier[] = ['REGION', 'CENTRE_REGIONAL', 'CENTRE', 'CHAPITRE'];
export const ENTETES_RECAP = [
  ...ENTETES_RECAP_PALIERS.map((p) => ENTETES_PALIERS[p]),
  "Total membres dans l'application",
  'Total membres final',
  'Statut',
  'Observation',
];
export const STATUT_DEFAUT = 'PAS OK';
export const STATUTS = ['OK', 'PAS OK'];

export interface LigneRecap {
  paliers: string[];
  total: number;
}

/** Une ligne par feuille produite, dans l'ordre des fichiers ; la ligne « Sans centre » en fin. */
export function lignesRecap<M>(rep: Repartition<M>): LigneRecap[] {
  const lignes: LigneRecap[] = [];
  for (const c of rep.centres) {
    for (const f of c.feuilles) {
      lignes.push({
        paliers: [
          c.chemin.REGION?.name ?? '',
          c.chemin.CENTRE_REGIONAL?.name ?? '',
          c.centre.name,
          f.chapitre ? f.chapitre.name : LIBELLE_RATTACHES_CENTRE,
        ],
        total: f.membres.length,
      });
    }
  }
  if (rep.sansCentre.length) {
    lignes.push({ paliers: [LIBELLE_SANS_CENTRE, '', '', ''], total: rep.sansCentre.length });
  }
  return lignes;
}
