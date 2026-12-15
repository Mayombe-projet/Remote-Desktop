import { updateProfileSchema, userSearchSchema } from '@bureau/shared';
import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import type { z } from 'zod';
import { type RequestMeta, ReqMeta } from '../../common/request-meta';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth } from '../auth/auth.guard';
import type { AuthContext } from '../auth/session-validator';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get('me')
  async me(@CurrentAuth() auth: AuthContext) {
    return { user: await this.users.getMe(auth.userId) };
  }

  @Patch('me')
  async updateMe(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateProfileSchema)) body: z.output<typeof updateProfileSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { user: await this.users.updateMe(auth.userId, body, meta) };
  }

  @Get()
  async search(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(userSearchSchema)) query: z.output<typeof userSearchSchema>,
  ) {
    return { users: await this.users.search(auth.userId, query.q) };
  }

  @Get(':userId')
  async getById(@CurrentAuth() auth: AuthContext, @Param('userId', new ParseUUIDPipe()) userId: string) {
    return { user: await this.users.getById(auth.userId, userId) };
  }
}
