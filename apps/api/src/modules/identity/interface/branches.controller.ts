import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { BranchListResponse, BranchResponse } from '@mipyme-os/contracts';
import type { BranchService } from '../application/branch.service';
import { BRANCH_SERVICE } from '../application/branch.service';
import { parseCreateBranchRequest, parseUpdateBranchRequest } from './identity.dto';
import { throwBranchError, unauthenticated } from './identity-http-errors';
import { RequirePermission } from './permission-route';
import type { IdentityRequest } from './session.guard';
import { uuidBranchId } from './target-branch-id';

/**
 * Branches of the session's business (S37).
 *
 * The two capabilities of the matrix close the surface: the list needs
 * `viewBranchList`, and creating, editing, deactivating and reactivating need
 * `manageBranches`. Both belong to the owner and the admin and to nobody else,
 * and the guard decides with the role the database just returned (S12).
 *
 * The business comes from `request.identity`, never from the body or the URL, so
 * a branch of another business is not addressable here: the use case looks it up
 * inside the session's business and answers 404 when it is not there. The branch
 * id is validated and normalized before any query, exactly like a user id.
 */
@Controller('branches')
export class BranchesController {
  constructor(@Inject(BRANCH_SERVICE) private readonly branches: BranchService) {}

  @Get()
  @RequirePermission('viewBranchList')
  async list(@Req() request: IdentityRequest): Promise<BranchListResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    try {
      return { branches: await this.branches.list(identity) };
    } catch (error) {
      throwBranchError(error);
    }
  }

  @Post()
  @RequirePermission('manageBranches')
  async create(@Body() body: unknown, @Req() request: IdentityRequest): Promise<BranchResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const input = parseCreateBranchRequest(body);
    try {
      return { branch: await this.branches.create(identity, input) };
    } catch (error) {
      throwBranchError(error);
    }
  }

  @Patch(':branchId')
  @HttpCode(200)
  @RequirePermission('manageBranches')
  async update(
    @Param('branchId') rawBranchId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<BranchResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const branchId = uuidBranchId(rawBranchId);
    const input = parseUpdateBranchRequest(body);
    try {
      return { branch: await this.branches.update(identity, branchId, input) };
    } catch (error) {
      throwBranchError(error);
    }
  }

  @Post(':branchId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageBranches')
  async deactivate(
    @Param('branchId') rawBranchId: string,
    @Req() request: IdentityRequest,
  ): Promise<BranchResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const branchId = uuidBranchId(rawBranchId);
    try {
      return { branch: await this.branches.deactivate(identity, branchId) };
    } catch (error) {
      throwBranchError(error);
    }
  }

  @Post(':branchId/reactivate')
  @HttpCode(200)
  @RequirePermission('manageBranches')
  async reactivate(
    @Param('branchId') rawBranchId: string,
    @Req() request: IdentityRequest,
  ): Promise<BranchResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const branchId = uuidBranchId(rawBranchId);
    try {
      return { branch: await this.branches.reactivate(identity, branchId) };
    } catch (error) {
      throwBranchError(error);
    }
  }
}
