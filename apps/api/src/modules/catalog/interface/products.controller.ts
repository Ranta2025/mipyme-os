import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type {
  BarcodeListResponse,
  BarcodeResponse,
  ProductListResponse,
  ProductResponse,
} from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { BarcodeService } from '../application/barcode.service';
import { BARCODE_SERVICE } from '../application/barcode.service';
import type { ProductService } from '../application/product.service';
import { PRODUCT_SERVICE } from '../application/product.service';
import {
  parseCreateBarcodeRequest,
  parseCreateProductRequest,
  parseProductListQuery,
  parseUpdateProductRequest,
} from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { productIdOf } from './catalog.ids';
import { RequirePermission } from './catalog-permission-route';
import { sessionOf } from './catalog-session';

/**
 * Products of the session's business (S10), with their barcodes (S11).
 *
 * The barcode routes live under the product because a code belongs to a product
 * and the panel adds it from the product form; `GET /catalog/barcodes/lookup` is
 * the read a sale performs and sits in its own controller.
 *
 * `viewCatalog` opens the reads and `manageCatalog` the writes; the list is a
 * bounded keyset page, and the cursor the API returns is the only one it accepts.
 */
@Controller('catalog/products')
export class ProductsController {
  constructor(
    @Inject(PRODUCT_SERVICE) private readonly products: ProductService,
    @Inject(BARCODE_SERVICE) private readonly barcodes: BarcodeService,
  ) {}

  @Get()
  @RequirePermission('viewCatalog')
  async list(
    @Query() query: unknown,
    @Req() request: IdentityRequest,
  ): Promise<ProductListResponse> {
    const input = parseProductListQuery(query);
    try {
      return await this.products.list(sessionOf(request), input);
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post()
  @RequirePermission('manageCatalog')
  async create(
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<ProductResponse> {
    const input = parseCreateProductRequest(body);
    try {
      return { product: await this.products.create(sessionOf(request), input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Get(':productId')
  @RequirePermission('viewCatalog')
  async get(
    @Param('productId') rawProductId: string,
    @Req() request: IdentityRequest,
  ): Promise<ProductResponse> {
    const productId = productIdOf(rawProductId);
    try {
      return { product: await this.products.get(sessionOf(request), productId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Patch(':productId')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async update(
    @Param('productId') rawProductId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<ProductResponse> {
    const productId = productIdOf(rawProductId);
    const input = parseUpdateProductRequest(body);
    try {
      return { product: await this.products.update(sessionOf(request), productId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':productId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async deactivate(
    @Param('productId') rawProductId: string,
    @Req() request: IdentityRequest,
  ): Promise<ProductResponse> {
    const productId = productIdOf(rawProductId);
    try {
      return { product: await this.products.deactivate(sessionOf(request), productId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':productId/reactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async reactivate(
    @Param('productId') rawProductId: string,
    @Req() request: IdentityRequest,
  ): Promise<ProductResponse> {
    const productId = productIdOf(rawProductId);
    try {
      return { product: await this.products.reactivate(sessionOf(request), productId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Get(':productId/barcodes')
  @RequirePermission('viewCatalog')
  async listBarcodes(
    @Param('productId') rawProductId: string,
    @Req() request: IdentityRequest,
  ): Promise<BarcodeListResponse> {
    const productId = productIdOf(rawProductId);
    try {
      return { barcodes: await this.barcodes.list(sessionOf(request), productId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':productId/barcodes')
  @RequirePermission('manageCatalog')
  async addBarcode(
    @Param('productId') rawProductId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<BarcodeResponse> {
    const productId = productIdOf(rawProductId);
    const input = parseCreateBarcodeRequest(body);
    try {
      return { barcode: await this.barcodes.create(sessionOf(request), productId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
