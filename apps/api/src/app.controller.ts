import { Controller, Get } from '@nestjs/common';
import type { ApiPlaceholderResponse } from '@mipyme-os/contracts';

/**
 * Placeholder endpoint proving the API boots. Business modules replace it in
 * the next phases; it must stay free of domain logic.
 */
@Controller()
export class AppController {
  @Get('health')
  getPlaceholder(): ApiPlaceholderResponse {
    return { app: 'MiPyME OS API', status: 'ok' };
  }
}
