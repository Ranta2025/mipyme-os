import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { WarehouseListResponse, WarehouseResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { WarehouseService } from '../application/warehouse.service';
import { WAREHOUSE_SERVICE } from '../application/warehouse.service';
import { parseCreateWarehouseRequest, parseRenameWarehouseRequest } from './inventory.dto';
import { throwInventoryError } from './inventory-http-errors';
import { warehouseIdOf } from './inventory.ids';
import { RequirePermission } from './inventory-permission-route';
import { sessionOf } from './inventory-session';

/**
 * The warehouses of the session's business (S17).
 *
 * Reading needs `viewInventory` — a cashier looks the stock up by warehouse — and every
 * write needs `manageInventory`, which the owner, the admin and the warehouse role carry
 * (S24). A warehouse is never deleted: it is deactivated and reactivated, `default`
 * moves the default flag in one transaction, and a warehouse that still holds stock, or
 * the default one, cannot be deactivated.
 *
 * The actions are `POST` on their own path because each one is a state transition with
 * its own refusal, not a field of the warehouse that the client writes.
 */
@Controller('inventory/warehouses')
export class WarehousesController {
  constructor(@Inject(WAREHOUSE_SERVICE) private readonly warehouses: WarehouseService) {}

  @Get()
  @RequirePermission('viewInventory')
  async list(@Req() request: IdentityRequest): Promise<WarehouseListResponse> {
    try {
      return { warehouses: await this.warehouses.list(sessionOf(request)) };
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Post()
  @RequirePermission('manageInventory')
  async create(@Body() body: unknown, @Req() request: IdentityRequest): Promise<WarehouseResponse> {
    const input = parseCreateWarehouseRequest(body);
    try {
      return { warehouse: await this.warehouses.create(sessionOf(request), input) };
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Patch(':warehouseId')
  @HttpCode(200)
  @RequirePermission('manageInventory')
  async rename(
    @Param('warehouseId') rawWarehouseId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<WarehouseResponse> {
    const warehouseId = warehouseIdOf(rawWarehouseId);
    const input = parseRenameWarehouseRequest(body);
    try {
      return { warehouse: await this.warehouses.rename(sessionOf(request), warehouseId, input) };
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Post(':warehouseId/default')
  @HttpCode(200)
  @RequirePermission('manageInventory')
  async makeDefault(
    @Param('warehouseId') rawWarehouseId: string,
    @Req() request: IdentityRequest,
  ): Promise<WarehouseResponse> {
    const warehouseId = warehouseIdOf(rawWarehouseId);
    try {
      return { warehouse: await this.warehouses.makeDefault(sessionOf(request), warehouseId) };
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Post(':warehouseId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageInventory')
  async deactivate(
    @Param('warehouseId') rawWarehouseId: string,
    @Req() request: IdentityRequest,
  ): Promise<WarehouseResponse> {
    const warehouseId = warehouseIdOf(rawWarehouseId);
    try {
      return { warehouse: await this.warehouses.deactivate(sessionOf(request), warehouseId) };
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Post(':warehouseId/reactivate')
  @HttpCode(200)
  @RequirePermission('manageInventory')
  async reactivate(
    @Param('warehouseId') rawWarehouseId: string,
    @Req() request: IdentityRequest,
  ): Promise<WarehouseResponse> {
    const warehouseId = warehouseIdOf(rawWarehouseId);
    try {
      return { warehouse: await this.warehouses.reactivate(sessionOf(request), warehouseId) };
    } catch (error) {
      throwInventoryError(error);
    }
  }
}
