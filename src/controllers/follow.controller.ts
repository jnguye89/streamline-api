import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';

import { OptionalJwtAuthGuard } from 'src/auth/optional-jwt-auth.guard';
import { OptionalUser } from 'src/auth/optional-user.decorator';
import { Public } from 'src/auth/public.decorator';
import { User } from 'src/auth/user.decorator';
import { FollowedUserDto, FollowStatusDto } from 'src/dto/follow.dto';
import { UserModel } from 'src/models/user.model';
import { FollowService } from 'src/services/follow.service';

@Controller('follows')
export class FollowController {
  constructor(private readonly followService: FollowService) {}

  /** GET /follows — who you follow, newest first. */
  @Get()
  async getFollowed(@User() user: UserModel): Promise<FollowedUserDto[]> {
    return this.followService.findFollowed(user.userId);
  }

  /** GET /follows/:userId — their follower count, and whether you're one of them. */
  @Get(':userId')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  async getStatus(
    @OptionalUser() viewer: UserModel | null,
    @Param('userId') userId: string,
  ): Promise<FollowStatusDto> {
    return this.followService.getStatus(viewer?.userId ?? null, userId);
  }

  @Post(':userId')
  @HttpCode(200)
  async follow(
    @User() user: UserModel,
    @Param('userId') userId: string,
  ): Promise<FollowStatusDto> {
    return this.followService.follow(user.userId, userId);
  }

  @Delete(':userId')
  async unfollow(
    @User() user: UserModel,
    @Param('userId') userId: string,
  ): Promise<FollowStatusDto> {
    return this.followService.unfollow(user.userId, userId);
  }
}
