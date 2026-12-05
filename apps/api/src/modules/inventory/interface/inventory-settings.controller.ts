import { Body, Controller, Get, HttpCode, Inject, Put, Req } from '@nestjs/common';
import type { InventorySettingsResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { InventorySettingsService } from '../application/inventory-settings.service';
import { INVENTORY_SETTINGS_SERVICE } from '../application/inventory-settings.service';
import { parseUpdateInventorySettingsRequest } from './inventory.dto';
import { throwInventoryError } from './inventory-http-errors';
import { RequirePermission } from './inventory-permission-route';
import { sessionOf } from './inventory-session';

/**
 * The inventory settings of the session's business (S23).
 *
 * Reading needs `viewInventory` — the panel shows whether negatives are allowed next to
 * the stock — and changing it needs `manageInventorySettings`, which **only the owner**
 * carries: an admin or the warehouse role gets the `403` of the contract and nothing
 * changes. The setting is one boolean, so it is a `PUT` of the whole settings body and
 * not a patch of one field.
 */
@Controller('inventory/settings')
export class InventorySettingsController {
  constructor(
    @Inject(INVENTORY_SETTINGS_SERVICE) private readonly settings: InventorySettingsService,
  ) {}

  @Get()
  @RequirePermission('viewInventory')
  async get(@Req() request: IdentityRequest): Promise<InventorySettingsResponse> {
    try {
      return { settings: await this.settings.get(sessionOf(request)) };
    } catch (error) {
      throwInventoryError(error);
    }
  }

  @Put()
  @HttpCode(200)
  @RequirePermission('manageInventorySettings')
  async update(
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<InventorySettingsResponse> {
    const input = parseUpdateInventorySettingsRequest(body);
    try {
      return { settings: await this.settings.update(sessionOf(request), input) };
    } catch (error) {
      throwInventoryError(error);
    }
  }
}
