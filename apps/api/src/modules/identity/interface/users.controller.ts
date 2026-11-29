import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type {
  PasswordChangedResponse,
  UserListResponse,
  UserResponse,
} from '@mipyme-os/contracts';
import type { UserManagementService } from '../application/user-management.service';
import { USER_MANAGEMENT_SERVICE } from '../application/user-management.service';
import type { IdentityRequest } from './session.guard';
import {
  parseCreateUserRequest,
  parseResetUserPasswordRequest,
  parseUpdateUserRequest,
} from './identity.dto';
import { throwUserManagementError, unauthenticated } from './identity-http-errors';
import { RequirePermission } from './permission-route';

/**
 * User management (S10, S11, S12, S20).
 *
 * Every handler declares a permission of the S11 matrix: the list needs
 * `viewUserList`, and every manager action needs `manageBasicUsers` as its
 * coarse gate, because only the owner and an admin have it. The finer rules —
 * owner-only admins, no self-management, the owner untouchable — need the target
 * and are decided by the use case inside its transaction (S11, S19).
 *
 * The business and the actor come from `request.identity`, never from the body or
 * the URL; the target id is only looked up inside that business (S12).
 */
@Controller('users')
export class UsersController {
  constructor(
    @Inject(USER_MANAGEMENT_SERVICE) private readonly users: UserManagementService,
  ) {}

  @Get()
  @RequirePermission('viewUserList')
  async list(@Req() request: IdentityRequest): Promise<UserListResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    try {
      return { users: await this.users.list(identity) };
    } catch (error) {
      throwUserManagementError(error);
    }
  }

  @Post()
  @RequirePermission('manageBasicUsers')
  async create(@Body() body: unknown, @Req() request: IdentityRequest): Promise<UserResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const input = parseCreateUserRequest(body);
    try {
      return { user: await this.users.create(identity, input) };
    } catch (error) {
      throwUserManagementError(error);
    }
  }

  @Patch(':userId')
  @HttpCode(200)
  @RequirePermission('manageBasicUsers')
  async update(
    @Param('userId') targetId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<UserResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const input = parseUpdateUserRequest(body);
    try {
      return { user: await this.users.update(identity, targetId, input) };
    } catch (error) {
      throwUserManagementError(error);
    }
  }

  @Post(':userId/deactivate')
  @HttpCode(200)
  @RequirePermission('manageBasicUsers')
  async deactivate(
    @Param('userId') targetId: string,
    @Req() request: IdentityRequest,
  ): Promise<UserResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    try {
      return { user: await this.users.deactivate(identity, targetId) };
    } catch (error) {
      throwUserManagementError(error);
    }
  }

  @Post(':userId/reactivate')
  @HttpCode(200)
  @RequirePermission('manageBasicUsers')
  async reactivate(
    @Param('userId') targetId: string,
    @Req() request: IdentityRequest,
  ): Promise<UserResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    try {
      return { user: await this.users.reactivate(identity, targetId) };
    } catch (error) {
      throwUserManagementError(error);
    }
  }

  @Post(':userId/password')
  @HttpCode(200)
  @RequirePermission('manageBasicUsers')
  async resetPassword(
    @Param('userId') targetId: string,
    @Body() body: unknown,
    @Req() request: IdentityRequest,
  ): Promise<PasswordChangedResponse> {
    const identity = request.identity;
    if (identity === undefined) {
      throw unauthenticated();
    }
    const input = parseResetUserPasswordRequest(body);
    try {
      await this.users.resetPassword(identity, targetId, input.password);
      return { passwordChanged: true };
    } catch (error) {
      throwUserManagementError(error);
    }
  }
}
