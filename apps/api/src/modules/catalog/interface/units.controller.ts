import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type {
  UnitConversionListResponse,
  UnitConversionResponse,
  UnitListResponse,
  UnitResponse,
} from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { UnitService } from '../application/unit.service';
import { UNIT_SERVICE } from '../application/unit.service';
import {
  parseCreateUnitConversionRequest,
  parseCreateUnitRequest,
  parseUpdateUnitConversionRequest,
  parseUpdateUnitRequest,
} from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { conversionIdOf, unitIdOf } from './catalog.ids';
import { RequirePermission } from './catalog-permission-route';
import { sessionOf } from './catalog-session';

/**
 * Units and conversions of the session's business (S9).
 *
 * Reading needs `viewCatalog` — the product form shows the units and a sale needs
 * a box factor — and every write needs `manageCatalog`. The origin of a conversion
 * is the unit of the path; the body also carries it, and the two must agree.
 */
@Controller('catalog/units')
export class UnitsController {
  constructor(@Inject(UNIT_SERVICE) private readonly units: UnitService) {}

  @Get()
  @RequirePermission('viewCatalog')
  async list(@Req() request: IdentityRequest): Promise<UnitListResponse> {
    try {
      return { units: await this.units.list(sessionOf(request)) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post()
  @RequirePermission('manageCatalog')
  async create(@Body() body: unknown, @Req() request: IdentityRequest): Promise<UnitResponse> {
    const input = parseCreateUnitRequest(body);
    try {
      return { unit: await this.units.create(sessionOf(request), input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Patch(':unitId')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async update(
    @Param('unitId') rawUnitId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<UnitResponse> {
    const unitId = unitIdOf(rawUnitId);
    const input = parseUpdateUnitRequest(body);
    try {
      return { unit: await this.units.update(sessionOf(request), unitId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':unitId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async deactivate(
    @Param('unitId') rawUnitId: string,
    @Req() request: IdentityRequest,
  ): Promise<UnitResponse> {
    const unitId = unitIdOf(rawUnitId);
    try {
      return { unit: await this.units.deactivate(sessionOf(request), unitId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':unitId/reactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async reactivate(
    @Param('unitId') rawUnitId: string,
    @Req() request: IdentityRequest,
  ): Promise<UnitResponse> {
    const unitId = unitIdOf(rawUnitId);
    try {
      return { unit: await this.units.reactivate(sessionOf(request), unitId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Get(':unitId/conversions')
  @RequirePermission('viewCatalog')
  async listConversions(
    @Param('unitId') rawUnitId: string,
    @Req() request: IdentityRequest,
  ): Promise<UnitConversionListResponse> {
    const unitId = unitIdOf(rawUnitId);
    try {
      return { conversions: await this.units.listConversions(sessionOf(request), unitId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':unitId/conversions')
  @RequirePermission('manageCatalog')
  async addConversion(
    @Param('unitId') rawUnitId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<UnitConversionResponse> {
    const unitId = unitIdOf(rawUnitId);
    const input = parseCreateUnitConversionRequest(body);
    try {
      return { conversion: await this.units.addConversion(sessionOf(request), unitId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Patch(':unitId/conversions/:conversionId')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async updateConversion(
    @Param('unitId') rawUnitId: string,
    @Param('conversionId') rawConversionId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<UnitConversionResponse> {
    const unitId = unitIdOf(rawUnitId);
    const conversionId = conversionIdOf(rawConversionId);
    const input = parseUpdateUnitConversionRequest(body);
    try {
      return {
        conversion: await this.units.updateConversion(
          sessionOf(request),
          unitId,
          conversionId,
          input,
        ),
      };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
