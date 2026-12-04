import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { BarcodeLookupResponse, BarcodeResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { BarcodeService } from '../application/barcode.service';
import { BARCODE_SERVICE } from '../application/barcode.service';
import { parseBarcodeLookupQuery } from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { barcodeIdOf } from './catalog.ids';
import { RequirePermission } from './catalog-permission-route';
import { sessionOf } from './catalog-session';

/**
 * Barcodes by code and by id (S11).
 *
 * `GET /catalog/barcodes/lookup?code=…` is what a sale performs: it answers the
 * product and the unit the code stands for, and only an active code of the
 * session's business is found. It is declared **before** `:barcodeId`, so
 * `lookup` is never read as an id.
 *
 * Reading needs `viewCatalog`, which every role carries; deactivating a code needs
 * `manageCatalog`. There is no route that deletes a barcode: a wrong code is
 * deactivated so a scan that already happened keeps its history.
 */
@Controller('catalog/barcodes')
export class BarcodesController {
  constructor(@Inject(BARCODE_SERVICE) private readonly barcodes: BarcodeService) {}

  @Get('lookup')
  @RequirePermission('viewCatalog')
  async lookup(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<BarcodeLookupResponse> {
    const code = parseBarcodeLookupQuery(query);
    try {
      return await this.barcodes.lookup(sessionOf(request), code);
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Get(':barcodeId')
  @RequirePermission('viewCatalog')
  async get(
    @Param('barcodeId') rawBarcodeId: string,
    @Req() request: IdentityRequest,
  ): Promise<BarcodeResponse> {
    const barcodeId = barcodeIdOf(rawBarcodeId);
    try {
      return { barcode: await this.barcodes.get(sessionOf(request), barcodeId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':barcodeId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async deactivate(
    @Param('barcodeId') rawBarcodeId: string,
    @Req() request: IdentityRequest,
  ): Promise<BarcodeResponse> {
    const barcodeId = barcodeIdOf(rawBarcodeId);
    try {
      return { barcode: await this.barcodes.deactivate(sessionOf(request), barcodeId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
