import { Body, Controller, Get, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/auth/guards/auth.guard';
import { PermissionsGuard } from 'src/auth/guards/permissions.guard';
import { RequirePermissions } from 'src/auth/decorators/require-permissions.decorator';
import { AccountingFundWithdrawalsService } from './accounting-fund-withdrawals.service';
import { COMPTABILITE } from './accounting.helpers';

/**
 * **Retraits de fonds** : le registre interne du comptable (qui / quand / quoi), sur le montant
 * total disponible. Sans lien avec HUB2 : ne pas confondre avec `accounting/withdrawals`, le
 * « Compte de retrait » lu chez HUB2.
 *
 * 🚨 **Lecture et enregistrement seulement** : une opération validée est définitive, aucune route
 * ne la modifie ni ne la supprime. Un test verrouille qu'aucune n'apparaît ici.
 * ⚠️ Même permission unique que le reste du module (décision produit du 2026-08-10).
 */
@ApiBearerAuth()
@ApiTags('Comptabilité')
@Controller('accounting/fund-withdrawals')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AccountingFundWithdrawalsController {
  constructor(private readonly retraits: AccountingFundWithdrawalsService) {}

  @Get()
  @RequirePermissions(COMPTABILITE)
  @ApiOperation({ summary: 'Montant total disponible et retraits de fonds inscrits' })
  async situation() {
    return this.retraits.situation();
  }

  @Post()
  @RequirePermissions(COMPTABILITE)
  @ApiOperation({ summary: 'Inscrit un retrait de fonds sur le montant total disponible (définitif)' })
  async create(@Request() req, @Body() body: { amount?: unknown; reason?: unknown }) {
    return this.retraits.create(body ?? {}, req.user?.uuid);
  }
}
