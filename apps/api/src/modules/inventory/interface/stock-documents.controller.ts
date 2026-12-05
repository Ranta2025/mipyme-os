import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { StockDocumentListResponse, StockDocumentResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { StockDocumentService } from '../application/stock-document.service';
import { STOCK_DOCUMENT_SERVICE } from '../application/stock-document.service';
import { parseCreateStockDocumentRequest, parseStockDocumentListQuery } from './inventory.dto';
import { throwInventoryError } from './inventory-http-errors';
import { documentIdOf } from './inventory.ids';
import { RequirePermission } from './inventory-permission-route';
import { sessionOf } from './inventory-session';

/**
 * The posted stock documents (S21).
 *
 * Reading needs `viewInventory` — the kardex of a screen hangs from its document — and
 * posting needs `manageInventory` (S24). A document is posted in one transaction and is
 * never edited: this controller has no `PATCH` and no `DELETE`, and the migration refuses
 * both statements anyway.
 *
 * This task posts the two **entry** types, `receipt` and `adjustment_in`; the exits, the
 * reversal endpoint and the negative-stock path arrive with T18.
 */
@Controller('inventory/documents')
export class StockDocumentsController {
  constructor(@Inject(STOCK_DOCUMENT_SERVICE) private readonly documents: StockDocumentService) {}

  @Get()
  @RequirePermission('viewInventory')
  async list(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<StockDocumentListResponse> {
    const parsed = parseStockDocumentListQuery(query);
    try {
      return await this.documents.list(sessionOf(request), parsed);
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Post()
  @RequirePermission('manageInventory')
  async post(
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<StockDocumentResponse> {
    const input = parseCreateStockDocumentRequest(body);
    try {
      return { document: await this.documents.post(sessionOf(request), input) };
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Get(':documentId')
  @RequirePermission('viewInventory')
  async get(
    @Param('documentId') rawDocumentId: string,
    @Req() request: IdentityRequest,
  ): Promise<StockDocumentResponse> {
    const documentId = documentIdOf(rawDocumentId);
    try {
      return { document: await this.documents.get(sessionOf(request), documentId) };
    } catch (error) {
      throwInventoryError(error);
    }
  }
}
