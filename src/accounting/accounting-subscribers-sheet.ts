/**
 * **Les abonnés d'une campagne, une feuille par palier** - le contenu du fichier « Exporter les
 * abonnés » de la Comptabilité, en fonction pure (elle ne lit rien et n'écrit rien).
 *
 * Format arrêté par l'utilisateur le 2026-12-07 (fichier retouché à la main) : une feuille par
 * palier de Région à Sous-Groupe ; sur la feuille d'un palier, une colonne par palier de REGION
 * jusqu'à lui, puis « Nom et prénom du bénéficiaire » et « Nombre d'abonnements ».
 *
 * - 1 ligne = 1 bénéficiaire DISTINCT ; nombre d'abonnements = Σ quantités de ses paiements
 *   réussis (règles du module Contrôle : un membre qui paie deux fois = 1 ligne, 2 abonnements).
 * - Le palier racine (NATIONAL, le plus petit `order`) n'a ni feuille ni colonne : il est le même
 *   pour tout le monde.
 * - ⚠️ Un bénéficiaire rattaché AU-DESSUS d'un palier (un membre posé sur un chapitre n'a ni
 *   district, ni groupe, ni sous-groupe) n'apparaît pas sur la feuille de ce palier : les totaux
 *   des feuilles basses sont donc un peu plus petits. C'est voulu, et compté dans `horsPalier`.
 * - ⚠️ Les noms se répètent (« SOUS-GROUPE 1 » existe plus de 1 000 fois) : c'est la chaîne des
 *   colonnes de paliers qui situe une ligne, jamais le nom de la dernière structure seul.
 */

export interface AbonneCampagne {
  nom: string;
  structure_uuid: string | null;
  abonnements: number;
}

export interface StructureArbre {
  uuid: string;
  name: string;
  parent_uuid?: string | null;
  level_uuid?: string | null;
}

export interface PalierArbre {
  uuid: string;
  name: string;
  order: number;
}

export interface FeuilleAbonnes {
  /** Nom de l'onglet : « Region », « Centre-Regional », « Sous-Groupe »… */
  nom: string;
  entetes: string[];
  largeurs: number[];
  /** Colonnes de paliers, puis le nom, puis le nombre d'abonnements. */
  lignes: (string | number)[][];
  /** Bénéficiaires sans structure à ce palier (rattachés plus haut, ou structure inconnue). */
  horsPalier: number;
}

/** Largeurs du fichier retouché par l'utilisateur ; un palier inconnu prend `LARGEUR_DEFAUT`. */
const LARGEUR_PALIER: Record<string, number> = {
  REGION: 35.18,
  CENTRE_REGIONAL: 52.27,
  CENTRE: 41.73,
  CHAPITRE: 46.09,
  DISTRICT: 41,
  GROUPE: 36.45,
  SOUS_GROUPE: 27.54,
};
const LARGEUR_DEFAUT = 30;
export const LARGEUR_NOM = 60.45;
export const LARGEUR_NOMBRE = 27.73;

export const ENTETE_NOM = 'Nom et prénom du bénéficiaire';
export const ENTETE_NOMBRE = "Nombre d'abonnements";

/** `CENTRE_REGIONAL` → `CENTRE REGIONAL` ; `SOUS_GROUPE` → `SOUS-GROUPE`. */
export function entetePalier(nom: string): string {
  return nom.trim().toUpperCase().replace(/^SOUS_/, 'SOUS-').replace(/_/g, ' ');
}

/** `CENTRE_REGIONAL` → `Centre-Regional` (31 caractères au plus, sans caractère interdit). */
export function ongletPalier(nom: string): string {
  return nom
    .trim()
    .toLowerCase()
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((m) => m.charAt(0).toUpperCase() + m.slice(1))
    .join('-')
    .replace(/[[\]:*?/\\]/g, '')
    .slice(0, 31);
}

// Un collateur créé UNE fois : `localeCompare(…, options)` en recrée un par appel, et le tri de
// 7 feuilles × 5 000 lignes prenait 12 s (0,2 s ainsi).
const comparer = new Intl.Collator('fr', { sensitivity: 'base', numeric: true }).compare;

export function construireFeuillesAbonnes(
  abonnes: AbonneCampagne[],
  structures: StructureArbre[],
  paliers: PalierArbre[],
): FeuilleAbonnes[] {
  const tries = [...paliers].sort((a, b) => a.order - b.order);
  const affiches = tries.slice(1); // la racine (NATIONAL) n'a ni feuille ni colonne
  const parUuid = new Map(structures.map((s) => [s.uuid, s]));

  /** Palier → nom de la structure, pour la structure du bénéficiaire et tous ses ancêtres. */
  const ancetres = (structure_uuid: string | null): Map<string, string> => {
    const parPalier = new Map<string, string>();
    const vus = new Set<string>();
    let s = structure_uuid ? parUuid.get(structure_uuid) : undefined;
    // `vus` : une boucle dans `parent_uuid` ne doit pas figer l'export.
    while (s && !vus.has(s.uuid)) {
      vus.add(s.uuid);
      if (s.level_uuid && !parPalier.has(s.level_uuid)) {
        parPalier.set(s.level_uuid, (s.name ?? '').trim());
      }
      s = s.parent_uuid ? parUuid.get(s.parent_uuid) : undefined;
    }
    return parPalier;
  };

  const chaines = abonnes.map((a) => ({ a, parPalier: ancetres(a.structure_uuid) }));

  return affiches.map((palier, i) => {
    const colonnes = affiches.slice(0, i + 1);
    let horsPalier = 0;
    const lignes: (string | number)[][] = [];

    for (const { a, parPalier } of chaines) {
      if (!parPalier.has(palier.uuid)) {
        horsPalier++;
        continue;
      }
      lignes.push([
        ...colonnes.map((c) => parPalier.get(c.uuid) ?? ''),
        (a.nom ?? '').trim(),
        Number(a.abonnements) || 0,
      ]);
    }

    // Tri par la chaîne de paliers puis par le nom : les lignes d'une même branche se suivent.
    const n = colonnes.length + 1;
    lignes.sort((x, y) => {
      for (let k = 0; k < n; k++) {
        const d = comparer(String(x[k]), String(y[k]));
        if (d !== 0) return d;
      }
      return 0;
    });

    return {
      nom: ongletPalier(palier.name),
      entetes: [...colonnes.map((c) => entetePalier(c.name)), ENTETE_NOM, ENTETE_NOMBRE],
      largeurs: [
        ...colonnes.map((c) => LARGEUR_PALIER[c.name.trim().toUpperCase()] ?? LARGEUR_DEFAUT),
        LARGEUR_NOM,
        LARGEUR_NOMBRE,
      ],
      lignes,
      horsPalier,
    };
  });
}
