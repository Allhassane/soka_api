import { allowedRootUuidsFromJwt } from 'src/access-scope/perimeter-from-jwt';
import {
  Controller,
  Post,
  Body,
  Get,
  Put,
  Delete,
  Param,
  UseGuards,
  Query,
  Req,
  Res,
  Request,
  ForbiddenException,
} from '@nestjs/common';
import { CreateStructureDto } from './dto/create-structure.dto';
import { StructureService } from './structure.service';
import { Response } from 'express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { UpdateStructureDto } from './dto/update-structure.dto';
import { JwtAuthGuard } from 'src/auth/guards/auth.guard';
import { PermissionsGuard } from 'src/auth/guards/permissions.guard';
import { RequirePermissions } from 'src/auth/decorators/require-permissions.decorator';
import { ReferentialRead } from 'src/auth/decorators/referential-read.decorator';
import { MemberStatsFilters, PaginationMemberParams, StructureTreeService } from './structure-tree.service';
import { StructureTreeNodeDto } from './dto/tree.dto';
import { StructurePaginationQueryDto } from './dto/structure-pagination-query.dto';
import { ExportParCentreService } from './export-par-centre/export-par-centre.service';

@ApiTags('Structures')
@Controller('structure')
@ApiBearerAuth()
// PermissionsGuard ajouté au niveau classe (comme MemberController) : les routes sans
// @RequirePermissions restent « laissées passer » (cf. PermissionsGuard) - non-régressif.
// L'autorisation effective des endpoints stats/export est posée par @RequirePermissions.
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class StructureController {
  constructor(private readonly structureService: StructureService,
    private readonly structureTreeService:StructureTreeService,
    private readonly exportParCentreService: ExportParCentreService,
  ) {}

  /**
   * Dérive le PÉRIMÈTRE d'autorisation à partir du JWT (`req.user`). À ne pas confondre
   * avec l'ACCÈS (qui est géré par `PermissionsGuard` + `@RequirePermissions`) :
   * - isAdmin : flag runtime `is_admin` - c'est le SEUL bypass « voit tout », aligné sur
   *   `PermissionsGuard` (et le seed RBAC : ADMINISTRATEUR = piloté par `is_admin`).
   * - allowedRootUuids : structures de TOUTES les responsabilités (union des périmètres),
   *   pour ne pas restreindre à tort un responsable multi-structures.
   */
  private buildPerimeter(req): { isAdmin: boolean; allowedRootUuids: string[] } {
    const user = req?.user ?? {};
    return {
      isAdmin: user.is_admin === true,
      // Racine unique issue du token : couvre responsabilités ET comités (cf. helper).
      allowedRootUuids: allowedRootUuidsFromJwt(user),
    };
  }

  /**
   * À appeler dans TOUTE route qui reçoit un uuid de structure fourni par l'appelant.
   * `@RequirePermissions` accorde le droit d'utiliser la fonction ; ceci borne les DONNÉES.
   * Sans lui, changer l'uuid dans l'URL suffit à lire tout l'arbre (fuite constatée le
   * 2026-07-25 sur `GET /structure/members/:uuid`).
   */
  private async assertDansPerimetre(req, structureUuid?: string): Promise<void> {
    if (!structureUuid) return;
    await this.structureTreeService.assertStructureWithinPerimeter(
      structureUuid,
      this.buildPerimeter(req),
    );
  }

  /**
   * Variante **navigation**, pour les seules routes qui renvoient des listes d'enfants (noms de
   * structures). Elle accepte en plus les **ancêtres** du périmètre : une cascade
   * Région → … → Sous-groupe part de la racine, et sans cela elle casse dès la deuxième étape
   * pour un non-administrateur (anomalie F2 de la recette du 2026-07-31).
   *
   * ⚠️ Ne pas l'utiliser sur une route exposant des membres, des coordonnées ou des compteurs :
   * `assertDansPerimetre` reste la règle pour celles-là.
   */
  private async assertNavigable(req, structureUuid?: string): Promise<void> {
    if (!structureUuid) return;
    await this.structureTreeService.assertStructureNavigable(
      structureUuid,
      this.buildPerimeter(req),
    );
  }

    // ⚠️ OU logique. Cette route est LE sélecteur de membres de l'application : liste des membres,
    // choix des participants d'une activité, d'un membre de comité, d'un transfert. Elle était sous
    // `structures_voir` (ADMINISTRATEUR seul) : le droit nommé « Consulter la liste des membres »
    // ne commandait rien (audit §H11). Elle exige désormais le droit du module Membres, OU l'un
    // des droits d'action qui ont besoin du sélecteur. Les données restent bornées au sous-arbre
    // du demandeur par le service (le filtre ne peut que rétrécir).
    @Get('my-members')
    @RequirePermissions(
      'membres_voir_menu_liste_membres',
      'activites_participants_gerer',
      'membres_gerer_membres_comite',
      'membres_initier_transfert',
    )
    @UseGuards(JwtAuthGuard, PermissionsGuard)
    @ApiOperation({
      summary: 'Récupérer les membres accessibles par l\'utilisateur connecté avec leur structure_tree',
    })
    @ApiQuery({ name: 'page', required: false, type: Number })
    @ApiQuery({ name: 'limit', required: false, type: Number })
    @ApiQuery({ name: 'search', required: false, type: String })
    @ApiQuery({ name: 'gender', required: false, enum: ['homme', 'femme'] })
    @ApiQuery({ name: 'has_gohonzon', required: false, type: Boolean })
    @ApiQuery({ name: 'department_uuid', required: false, type: String })
    @ApiQuery({ name: 'division_uuid', required: false, type: String })
    @ApiQuery({ name: 'structure_uuid', required: false, type: String })
    async getMyMembers(
      @Req() req,
      @Query('page') page?: number,
      @Query('limit') limit?: number,
      @Query('search') search?: string,
      @Query('gender') gender?: 'homme' | 'femme',
      @Query('has_gohonzon') has_gohonzon?: boolean,
      @Query('department_uuid') department_uuid?: string,
      @Query('division_uuid') division_uuid?: string,
      @Query('structure_uuid') structure_uuid?: string,
    ) {
      const user = req.user;
      // Racine du périmètre issue du token : couvre responsabilités ET comités.
      // (Avant : `responsibilities[0].structure.uuid`, qui ignorait les comités ET dépendait
      // de l'ordre indéterminé du tableau quand le membre porte plusieurs responsabilités.)
      // Un administrateur n'est pas borné à cette racine : le service part alors de celle de
      // l'organisation, quelle que soit sa responsabilité (`buildPerimeter(req)` ci-dessous).
      return this.structureTreeService.getMembersWithTreeByConnectedUser(
        user.member_uuid,
        allowedRootUuidsFromJwt(user)[0],
        {
          page: page ? Number(page) : undefined,
          limit: limit ? Number(limit) : undefined,
          search,
          gender,
          has_gohonzon,
          department_uuid,
          division_uuid,
          structure_uuid,
        },
        this.buildPerimeter(req),
      );
    }


/*
@Get('export/my-members/excel')
@ApiOperation({ summary: 'Exporter les membres en Excel' })
@ApiQuery({ name: 'search', required: false })
@ApiQuery({ name: 'gender', required: false, enum: ['homme', 'femme'] })
@ApiQuery({ name: 'has_gohonzon', required: false, type: Boolean })
@ApiQuery({ name: 'region_uuid', required: false, type: String })
@ApiQuery({ name: 'centre_uuid', required: false, type: String })
@ApiQuery({ name: 'chapitre_uuid', required: false, type: String })
@ApiQuery({ name: 'district_uuid', required: false, type: String })
@ApiQuery({ name: 'groupe_uuid', required: false, type: String })
@ApiQuery({ name: 'department_uuid', required: false })
@ApiQuery({ name: 'division_uuid', required: false })
async exportMembersToExcel(
  @Res() Res: Response,
  @Req() req?,
  @Query('search') search?: string,
  @Query('gender') gender?: 'homme' | 'femme',
  @Query('has_gohonzon') has_gohonzon?: boolean,
  @Query('region_uuid') region_uuid?: string,
  @Query('centre_uuid') centre_uuid?: string,
  @Query('chapitre_uuid') chapitre_uuid?: string,
  @Query('district_uuid') district_uuid?: string,
  @Query('groupe_uuid') groupe_uuid?: string,
  @Query('department_uuid') department_uuid?: string,
  @Query('division_uuid') division_uuid?: string,
): Promise<void> {
  const filterParams = {
    search,
    gender,
    has_gohonzon,
    region_uuid,
    centre_uuid,
    chapitre_uuid,
    district_uuid,
    groupe_uuid,
    department_uuid,
    division_uuid,
  };
   const user = req.user;
  await this.structureTreeService.exportMembersToExcel(
    user.member_uuid,
    user.responsibilities?.[0]?.structure?.uuid,
    Res,
    filterParams
  );
}
*/

/* ######################## */


// ⚠️ OU logique. Cette route génère un **Excel de tous les membres du périmètre, coordonnées
// comprises** : la garder sous le seul `exports_voir_menu_exports` - le libellé d'une entrée de
// NAVIGATION - revenait à faire d'un droit de menu un droit d'extraction (audit §H5). Le droit
// nommé est ajouté devant ; il est déjà à 1 pour ADMINISTRATEUR et RESPONSABLE, donc opérant
// sans migration, et à 0 pour MEMBRE, qui n'y gagne rien.
@Get('export/my-members/excel')
@RequirePermissions('dashboard_exporter_donnees_globales_tableau_bord', 'exports_voir_menu_exports')
@ApiOperation({ summary: 'Lancer l\'export des membres en arrière-plan' })
@ApiQuery({ name: 'search', required: false })
@ApiQuery({ name: 'gender', required: false, enum: ['homme', 'femme'] })
@ApiQuery({ name: 'has_gohonzon', required: false, type: Boolean })
@ApiQuery({ name: 'region_uuid', required: false, type: String })
@ApiQuery({ name: 'centre_uuid', required: false, type: String })
@ApiQuery({ name: 'chapitre_uuid', required: false, type: String })
@ApiQuery({ name: 'district_uuid', required: false, type: String })
@ApiQuery({ name: 'groupe_uuid', required: false, type: String })
@ApiQuery({ name: 'department_uuid', required: false })
@ApiQuery({ name: 'division_uuid', required: false })
async queueMembersExport(
  @Req() req,
  @Query('search') search?: string,
  @Query('gender') gender?: 'homme' | 'femme',
  @Query('has_gohonzon') has_gohonzon?: boolean,
  @Query('region_uuid') region_uuid?: string,
  @Query('centre_regional_uuid') centre_regional_uuid?: string,
  @Query('centre_uuid') centre_uuid?: string,
  @Query('chapitre_uuid') chapitre_uuid?: string,
  @Query('district_uuid') district_uuid?: string,
  @Query('groupe_uuid') groupe_uuid?: string,
  @Query('sous_groupe_uuid') sous_groupe_uuid?: string,
  @Query('department_uuid') department_uuid?: string,
  @Query('division_uuid') division_uuid?: string,
) {
  const filterParams = {
    search,
    gender,
    has_gohonzon,
    region_uuid,
    centre_regional_uuid,
    centre_uuid,
    chapitre_uuid,
    district_uuid,
    groupe_uuid,
    sous_groupe_uuid,
    department_uuid,
    division_uuid,
  };

  const user = req.user;

  return this.structureTreeService.queueMembersExport(
    user.member_uuid,
    user.responsibilities?.[0]?.structure?.uuid,
    filterParams,
    user.uuid,
    this.buildPerimeter(req),
  );
}

// **Export des membres par centre, en un clic** (2026-12-07) : une archive ZIP avec un classeur
// par centre (`REGION_CENTRE REGIONAL_CENTRE.xlsx`, une feuille par chapitre, toutes les
// informations du membre, UUID en dernière colonne) et `recapitulatif.xlsx`. Job asynchrone,
// suivi et téléchargé dans « Mes exports ».
// 🚨 RÉSERVÉ À L'ADMINISTRATEUR (`is_admin`, décision produit du 2026-12-07) : 403 pour tout autre
// compte, quelles que soient ses permissions. Le `@RequirePermissions` ne sert qu'au garde-fou
// `check:permissions` (l'admin le court-circuite) ; la vraie barrière est le test ci-dessous.
@Post('export/members-by-centre')
@RequirePermissions('dashboard_exporter_donnees_globales_tableau_bord')
@ApiOperation({ summary: "Lancer l'export des membres par centre (ZIP : un Excel par centre + récapitulatif)" })
async queueMembersByCentreExport(@Req() req) {
  if (!this.buildPerimeter(req).isAdmin) {
    throw new ForbiddenException("L'export des membres par centre est réservé à l'administrateur");
  }
  return this.exportParCentreService.lancer(req.user.uuid);
}

// Les routes `async-export/status/:jobId` et `async-exports/download/:jobUuid` de ce contrôleur
// ont été SUPPRIMÉES (refonte permissions 2026-08-01) : aucun appelant web - le suivi et le
// téléchargement des exports passent par `/payments/async-exports/*` (audit §B31, le lien de
// téléchargement généré ici pointait d'ailleurs vers un chemin inexistant).

    // Sélecteur de bénéficiaire des paiements (souscription / zaimu pour un tiers) : exige le
    // droit de payer, plus `structures_voir` qui fermait l'écran de paiement aux non-admins.
    // La liste reste bornée au périmètre par `AccessScopeService` (et inclut toujours le demandeur).
    @Get('my-beneficiary')
    @RequirePermissions('abonnements_paiements_creer', 'dons_paiements_creer')
    @UseGuards(JwtAuthGuard, PermissionsGuard)
    @ApiOperation({
      summary: 'Récupérer tous les membres accessibles par l\'utilisateur connecté (bénéficiaires)',
    })
    @ApiQuery({ name: 'search', required: false, type: String })
    @ApiQuery({ name: 'gender', required: false, enum: ['homme', 'femme'] })
    @ApiQuery({ name: 'has_gohonzon', required: false, type: Boolean })
    @ApiQuery({ name: 'department_uuid', required: false, type: String })
    @ApiQuery({ name: 'division_uuid', required: false, type: String })
    async getMyBeneficiary(
      @Req() req,
      @Query('search') search?: string,
      @Query('gender') gender?: 'homme' | 'femme',
      @Query('has_gohonzon') has_gohonzon?: boolean,
      @Query('department_uuid') department_uuid?: string,
      @Query('division_uuid') division_uuid?: string,
    ) {
      const user = req.user;
      // Le périmètre est calculé côté service à partir de l'uuid de l'utilisateur
      // (`AccessScopeService`). On ne transmet plus `responsibilities[0]` : l'ordre du tableau
      // est indéterminé, il ignore les comités, et il était absent pour un administrateur.
      return this.structureTreeService.getBeneficiaryByConnectedUser(
        user.uuid,
        user.member_uuid,
        {
          search,
          gender,
          has_gohonzon,
          department_uuid,
          division_uuid,
        }
      );
    }

  @Get('my-stats')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('dashboard_voir_menu_dashboard')
  @ApiOperation({
    summary: 'Récupérer les statistiques basées sur la structure du membre connecté',
  })
  @ApiQuery({ name: 'region_uuid', required: false, type: String })
  @ApiQuery({ name: 'centre_regional_uuid', required: false, type: String })
  @ApiQuery({ name: 'centre_uuid', required: false, type: String })
  @ApiQuery({ name: 'chapitre_uuid', required: false, type: String })
  @ApiQuery({ name: 'district_uuid', required: false, type: String })
  @ApiQuery({ name: 'groupe_uuid', required: false, type: String })
  @ApiQuery({ name: 'sous_groupe_uuid', required: false, type: String })
  @ApiQuery({ name: 'department_uuid', required: false, type: String })
  @ApiQuery({ name: 'division_uuid', required: false, type: String })
  async getMyStats(
    @Req() req,
    @Query('region_uuid') region_uuid?: string,
    @Query('centre_regional_uuid') centre_regional_uuid?: string,
    @Query('centre_uuid') centre_uuid?: string,
    @Query('chapitre_uuid') chapitre_uuid?: string,
    @Query('district_uuid') district_uuid?: string,
    @Query('groupe_uuid') groupe_uuid?: string,
    @Query('sous_groupe_uuid') sous_groupe_uuid?: string,
    @Query('department_uuid') department_uuid?: string,
    @Query('division_uuid') division_uuid?: string,
  ) {
    const user = req.user;
    const responsibility_structure_uuid = user.responsibilities?.[0]?.structure?.uuid;
    //console.log(user)
    return this.structureTreeService.getMemberStatsByConnectedUser(
      user.member_uuid,
      responsibility_structure_uuid,
      {
        region_uuid,
        centre_regional_uuid,
        centre_uuid,
        chapitre_uuid,
        district_uuid,
        groupe_uuid,
        sous_groupe_uuid,
        department_uuid,
        division_uuid,
      },
      this.buildPerimeter(req),
    );
  }

  // `dashboard_consulter_comite_structure` est le droit que le catalogue NOMME pour ce bloc et il
  // est accordé aux 3 rôles (audit §H3). `structures_voir` (l'arbre complet) n'a plus rien à faire
  // ici : consulter SON comité n'est pas consulter l'arborescence.
  @Get('my-committee')
  @RequirePermissions('dashboard_consulter_comite_structure')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiOperation({
    summary: 'Comité de la structure de l\'utilisateur connecté',
  })
  async getMyCommittee(@Req() req) {
    return this.structureService.getMyCommittee(req.user);
  }

  // ⚠️ Même correctif qu'à `my-committee` (audit §H3). Cette route-ci reçoit un uuid de
  // l'appelant : le contrôle de périmètre qui la borne plus bas reste **indispensable** et ne
  // doit pas être retiré au prétexte que le droit est désormais plus largement accordé.
  @Get(':uuid/committee')
  @RequirePermissions('dashboard_consulter_comite_structure')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @ApiOperation({
    summary: 'Comité (responsables + responsabilités vacantes) d\'une structure',
  })
  @ApiParam({ name: 'uuid', description: 'UUID de la structure' })
  async getCommitteeByStructure(@Req() req, @Param('uuid') uuid: string) {
    await this.assertDansPerimetre(req, uuid);
    return this.structureService.getCommittee(uuid);
  }

// ⚠️ Même correctif qu'à l'export des membres (audit §H5) : `dashboard_exporter_donnees_statistique`
// est le droit nommé pour cet export par catégorie, à 1 pour ADMINISTRATEUR et RESPONSABLE.
@Post('stats/export/:category')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('dashboard_exporter_donnees_statistique', 'exports_voir_menu_exports')
@ApiOperation({
  summary: 'Exporter les membres par catégorie de statistiques',
  description: 'Génère un fichier Excel contenant la liste des membres selon la catégorie choisie (total, hommes, femmes, départements, divisions)'
})
@ApiParam({
  name: 'category',
  enum: ['total', 'hommes', 'femmes', 'dept_hommes', 'dept_femmes', 'dept_jeunesse', 'div_jeune_homme', 'div_jeune_femme', 'div_avenir'],
  description: 'Catégorie de membres à exporter',
  example: 'total',
  required: true
})
@ApiBody({
  description: 'Filtres optionnels pour affiner la recherche',
  schema: {
    type: 'object',
    properties: {
      region_uuid: {
        type: 'string',
        description: 'UUID de la région',
        example: '550e8400-e29b-41d4-a716-446655440000'
      },
      centre_uuid: {
        type: 'string',
        description: 'UUID du centre',
        example: '550e8400-e29b-41d4-a716-446655440001'
      },
      chapitre_uuid: {
        type: 'string',
        description: 'UUID du chapitre',
        example: '550e8400-e29b-41d4-a716-446655440002'
      },
      district_uuid: {
        type: 'string',
        description: 'UUID du district',
        example: '550e8400-e29b-41d4-a716-446655440003'
      },
      groupe_uuid: {
        type: 'string',
        description: 'UUID du groupe',
        example: '550e8400-e29b-41d4-a716-446655440004'
      },
      department_uuid: {
        type: 'string',
        description: 'UUID du département',
        example: '550e8400-e29b-41d4-a716-446655440005'
      },
      division_uuid: {
        type: 'string',
        description: 'UUID de la division',
        example: '550e8400-e29b-41d4-a716-446655440006'
      }
    }
  }
})
@ApiResponse({
  status: 200,
  description: 'Export lancé avec succès',
  schema: {
    type: 'object',
    properties: {
      success: {
        type: 'boolean',
        example: true
      },
      message: {
        type: 'string',
        example: 'Export en cours de traitement'
      },
      jobId: {
        type: 'string',
        example: '550e8400-e29b-41d4-a716-446655440000'
      },
      checkStatusUrl: {
        type: 'string',
        example: '/export/status/550e8400-e29b-41d4-a716-446655440000'
      }
    }
  }
})
@ApiResponse({
  status: 401,
  description: 'Non autorisé - Token JWT manquant ou invalide'
})
@ApiResponse({
  status: 404,
  description: 'Membre ou structure non trouvé(e)'
})
@ApiResponse({
  status: 400,
  description: 'Catégorie invalide'
})
@ApiBearerAuth()
async exportStatCategory(
  @Param('category') category: string,
  @Body() filters: MemberStatsFilters,
  @Request() req,
) {
  const memberUuid = req.user.member_uuid;
  const user = req.user;
  const user_uuid = req.user.uuid;
  const responsibilityStructureUuid = user.responsibilities?.[0]?.structure?.uuid;
  return this.structureTreeService.exportMembersByStatCategory(
    user_uuid,
    memberUuid,
    responsibilityStructureUuid,
    category as any,
    filters,
    this.buildPerimeter(req),
  );
}

  @Get('tree')
  @RequirePermissions('structures_voir')
  @ApiOperation({
    summary: 'Récupérer l\'arbre des structures avec comptage des membres',
    description: `
      Retourne l'arbre hiérarchique complet des structures (NATIONAL → REGION → CENTRE → GROUPE → SOUS-GROUPE)
      avec pour chaque nœud :
      - Le nombre de membres directs
      - Le nombre total de membres (cumulatif incluant tous les sous-groupes)
      - La liste des UUIDs de tous les sous-groupes
      - Les enfants imbriqués
    `,
  })
  @ApiQuery({
    name: 'root_uuid',
    required: false,
    type: String,
    description: 'UUID de la structure racine pour filtrer l\'arbre (optionnel)',
  })
  @ApiResponse({
    status: 200,
    description: 'Arbre des structures avec comptages',
    type: [StructureTreeNodeDto],
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  async getTree(@Req() req, @Query('root_uuid') rootUuid?: string) {
    // Sans racine demandée, un non-admin part de SA racine plutôt que de l'arbre national.
    const perimetre = this.buildPerimeter(req);
    if (!rootUuid && !perimetre.isAdmin) rootUuid = perimetre.allowedRootUuids[0];
    await this.assertDansPerimetre(req, rootUuid);

    return this.structureTreeService.getStructureTreeWithCounts(rootUuid);
  }

  @Get()
  @RequirePermissions('structures_voir')
  @ApiOperation({
    summary: 'Liste de toutes les structures',
  })
  @ApiResponse({
    status: 200,
    description: 'Retour paginé',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  public findAll(@Query() query: StructurePaginationQueryDto) {
    const { page, limit, search } = query;
    return this.structureService.findAll(page, limit, search);
  }

  @Post()
  @RequirePermissions('structures_creer')
  @ApiOperation({
    summary: 'Ajouter une structure',
  })
  @ApiResponse({
    status: 201,
    description: 'Insertion effectuée avec succès',
  })
  @ApiResponse({
    status: 400,
    description: 'Requête invalide - Données manquantes ou incorrectes',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  public create(@Body() createStructureDto: CreateStructureDto) {
    return this.structureService.create(createStructureDto);
  }

  // ⚠️ Déclarée AVANT `@Get(':uuid')` : Nest résout les routes dans l'ordre de déclaration, et
  // un segment unique placé après serait capturé par le paramètre.
  //
  // Cascade de **destination d'un transfert**, volontairement SANS `assertNavigable`.
  // `assertNavigable` n'autorise que le sous-arbre de l'appelant et sa chaîne d'ancêtres : c'est
  // la bonne règle pour le filtre du tableau de bord (on n'y descend que chez soi), mais elle
  // ferme cet écran-ci, dont le but est justement de désigner un district **hors** périmètre.
  // Le contrat d'écriture le dit déjà : `MemberTransferService.create` ne contrôle que la
  // **source** (R2), la **cible** relevant de l'approbateur (R3) - la lecture refusait donc ce
  // que l'écriture accepte (anomalie du 2026-09-08 : menus vides dès « Centre régional » pour
  // tout non-administrateur).
  //
  // Ce qu'on ouvre reste étroit : des **noms de structures jusqu'au district**, pour les seuls
  // porteurs de `membres_initier_transfert`. Aucune donnée de membre, aucun effectif.
  @Get('transfer-targets')
  @RequirePermissions('membres_initier_transfert')
  @ApiOperation({
    summary:
      "Cascade des structures de destination d'un transfert (Région → District), hors périmètre",
  })
  @ApiResponse({
    status: 200,
    description: 'Enfants récupérés avec succès',
  })
  @ApiResponse({
    status: 400,
    description: 'La cascade de destination ne descend pas sous le district',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  @ApiQuery({
    name: 'uuid',
    description: 'UUID de la structure parente (absent = les régions)',
    required: false,
  })
  public async findTransferTargets(@Query('uuid') uuid: string | undefined) {
    return this.structureService.findTransferTargetChildrens(uuid);
  }

  // Une structure isolée (nom, niveau, parent) est une donnée de nomenclature : lisible par tout
  // connecté, comme la cascade `childrens`. Seuls l'arbre complet et la liste exhaustive (avec
  // effectifs) restent sous `structures_voir`.
  @Get(':uuid')
  @ReferentialRead()
  @ApiOperation({
    summary: 'Recupérer une structure',
  })
  @ApiResponse({
    status: 200,
    description: 'Structure récupérée avec succès',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  public findOne(@Param('uuid') uuid: string) {
    return this.structureService.findOne(uuid);
  }

  // Cascade de structures (noms des enfants d'un nœud) : nomenclature consommée par le formulaire
  // membre, le filtre du tableau de bord, les modales d'activité et de transfert. La garder sous
  // permission fermait ces formulaires à qui ne portait pas un droit d'un AUTRE module (audit
  // §H16/H9) - c'est exactement le cas d'usage de `@ReferentialRead()`. La barrière de
  // navigabilité posée dans le service reste le seul contrôle de périmètre ici.
  @Get('childrens/:uuid')
  @ReferentialRead()
  @ApiOperation({
    summary: "Recupérer les enfants d'une structure",
  })
  @ApiResponse({
    status: 200,
    description: 'Enfants récupérés avec succès',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  @ApiQuery({
    name: 'uuid',
    description: 'UUID de la structure',
    required: false,
  })
  public async findChildrens(@Req() req, @Query('uuid') uuid: string | undefined) {
    await this.assertNavigable(req, uuid);
    return this.structureService.findChildrens(uuid);
  }

  @Get('by-childrens/:uuid')
  @ReferentialRead()
  @ApiOperation({
    summary: "Recupérer les enfants d'une structure",
  })
  @ApiResponse({
    status: 200,
    description: 'Enfants récupérés avec succès',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  @ApiQuery({
    name: 'uuid',
    description: 'UUID de la structure',
    required: false,
  })
  public async findByChildrens(@Req() req, @Query('uuid') uuid: string | undefined) {
    await this.assertNavigable(req, uuid);
    return this.structureService.findByChildrens(uuid);
  }


  @Get('by-all-childrens/:uuid')
  @ReferentialRead()
  @ApiOperation({
    summary: "Recupérer les enfants d'une structure",
  })
  @ApiResponse({
    status: 200,
    description: 'Enfants récupérés avec succès',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  @ApiQuery({
    name: 'uuid',
    description: 'UUID de la structure',
    required: true,
  })
  public async findByAllChildrens(@Req() req, @Query('uuid') uuid: string) {
    await this.assertNavigable(req, uuid);
    return this.structureService.findByAllChildrens(uuid);
  }

  @Get('find-by-level/:level_uuid')
  @ReferentialRead()
  @ApiOperation({
    summary: "Recupérer les structures d'un niveau",
  })
  @ApiResponse({
    status: 200,
    description: 'Structures récupérées avec succès',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  public findByLevel(@Param('level_uuid') level_uuid: string) {
    return this.structureService.findByLevel(level_uuid);
  }

  @Put(':uuid')
  @RequirePermissions('structures_modifier')
  @ApiOperation({
    summary: 'Modifier une structure',
  })
  @ApiResponse({
    status: 200,
    description: 'Structure modifiée avec succès',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  @ApiBody({ type: UpdateStructureDto })
  @ApiParam({
    name: 'uuid',
    description: 'UUID de la structure',
    required: true,
  })
  public update(
    @Param('uuid') uuid: string,
    @Body() updateStructureDto: UpdateStructureDto,
  ) {
    return this.structureService.update(uuid, updateStructureDto);
  }

  @Delete(':uuid')
  @RequirePermissions('structures_supprimer')
  @ApiOperation({
    summary: 'Supprimer une structure',
  })
  @ApiResponse({
    status: 200,
    description: 'Structure supprimée avec succès',
  })
  @ApiResponse({
    status: 401,
    description: 'Non autorisé - Authentification requise',
  })
  public delete(@Param('uuid') uuid: string) {
    return this.structureService.delete(uuid);
  }



  // Donnée de MEMBRES (pas de structure) : même droit que la liste des membres. Le périmètre
  // de l'appelant reste contrôlé dans le service (audit §B29 : borné vérifié).
  @Get('members/:uuid')
  @RequirePermissions('membres_voir_menu_liste_membres')
  @ApiOperation({
    summary: 'Récupérer tous les membres d\'une structure avec statistiques et pagination',
  })
  @ApiParam({
    name: 'uuid',
    type: String,
    description: 'UUID de la structure',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Numéro de page', example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Nombre d\'éléments par page', example: 50 })
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Recherche par nom, matricule, téléphone ou email' })
  @ApiQuery({ name: 'gender', required: false, enum: ['homme', 'femme'], description: 'Filtrer par genre' })
  @ApiQuery({ name: 'has_gohonzon', required: false, type: Boolean, description: 'Filtrer par possession de gohonzon' })
  @ApiQuery({ name: 'department_uuid', required: false, type: String, description: 'Filtrer par département' })
  @ApiQuery({ name: 'division_uuid', required: false, type: String, description: 'Filtrer par division' })
  @ApiResponse({
    status: 200,
    description: 'Membres et statistiques de la structure',
  })
  async getStructureMembersWithStats(
    @Req() req,
    @Param('uuid') uuid: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('gender') gender?: 'homme' | 'femme',
    @Query('has_gohonzon') has_gohonzon?: boolean,
    @Query('department_uuid') department_uuid?: string,
    @Query('division_uuid') division_uuid?: string,
  ) {
    return this.structureTreeService.getStructureMembersWithStats(uuid, this.buildPerimeter(req), {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search,
      gender,
      has_gohonzon,
      department_uuid,
      division_uuid,
    });
  }

}
