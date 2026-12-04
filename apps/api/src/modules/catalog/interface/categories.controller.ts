import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { CategoryListResponse, CategoryResponse } from '@mipyme-os/contracts';
import type { IdentityRequest } from '../../identity';
import type { CategoryService } from '../application/category.service';
import { CATEGORY_SERVICE } from '../application/category.service';
import {
  parseCreateCategoryRequest,
  parseUpdateCategoryRequest,
} from './catalog.dto';
import { throwCatalogError } from './catalog-http-errors';
import { categoryIdOf } from './catalog.ids';
import { sessionOf } from './catalog-session';
import { RequirePermission } from './catalog-permission-route';

/**
 * The category tree of the session's business (S8).
 *
 * `viewCatalog` opens the list, which every role carries, and `manageCatalog`
 * opens creating, renaming, moving and the two state actions, which only the owner
 * and the admin carry. The guard decides with the role the database returned on
 * this request, and the use case reads it again inside its own transaction (S12).
 *
 * The business comes from `request.identity`, never from the body or the URL, so a
 * category of another business is not addressable here: it is looked up inside the
 * session's business and answers 404.
 */
@Controller('catalog/categories')
export class CategoriesController {
  constructor(@Inject(CATEGORY_SERVICE) private readonly categories: CategoryService) {}

  @Get()
  @RequirePermission('viewCatalog')
  async list(@Req() request: IdentityRequest): Promise<CategoryListResponse> {
    try {
      return { categories: await this.categories.list(sessionOf(request)) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post()
  @RequirePermission('manageCatalog')
  async create(
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<CategoryResponse> {
    const input = parseCreateCategoryRequest(body);
    try {
      return { category: await this.categories.create(sessionOf(request), input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Patch(':categoryId')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async update(
    @Param('categoryId') rawCategoryId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<CategoryResponse> {
    const categoryId = categoryIdOf(rawCategoryId);
    const input = parseUpdateCategoryRequest(body);
    try {
      return { category: await this.categories.update(sessionOf(request), categoryId, input) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':categoryId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async deactivate(
    @Param('categoryId') rawCategoryId: string,
    @Req() request: IdentityRequest,
  ): Promise<CategoryResponse> {
    const categoryId = categoryIdOf(rawCategoryId);
    try {
      return { category: await this.categories.deactivate(sessionOf(request), categoryId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }

  @Post(':categoryId/reactivate')
  @HttpCode(200)
  @RequirePermission('manageCatalog')
  async reactivate(
    @Param('categoryId') rawCategoryId: string,
    @Req() request: IdentityRequest,
  ): Promise<CategoryResponse> {
    const categoryId = categoryIdOf(rawCategoryId);
    try {
      return { category: await this.categories.reactivate(sessionOf(request), categoryId) };
    } catch (error) {
      throwCatalogError(error);
    }
  }
}
