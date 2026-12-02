import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { OptionalJwtAuthGuard } from 'src/auth/optional-jwt-auth.guard';
import { OptionalUser } from 'src/auth/optional-user.decorator';
import { Public } from 'src/auth/public.decorator';
import { User } from 'src/auth/user.decorator';
import {
  ChannelDto,
  MyChannelDto,
  UpdateChannelDto,
} from 'src/dto/channel.dto';
import { UserModel } from 'src/models/user.model';
import { ChannelService } from 'src/services/channel.service';

@Controller('channel')
export class ChannelController {
  constructor(private channelService: ChannelService) {}

  /** GET /channel?limit=5 — channels that are on, for the watch page. */
  @Get()
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  async getFeed(
    @OptionalUser() user: UserModel | null,
    @Query('limit') limit?: string,
  ): Promise<ChannelDto[]> {
    return this.channelService.getFeed(
      user?.userId,
      limit ? Number(limit) : undefined,
    );
  }

  /** GET /channel/me — your channel, to set it up. */
  @Get('me')
  async getMine(@User() user: UserModel): Promise<MyChannelDto> {
    return this.channelService.getMine(user.userId);
  }

  /** PATCH /channel/me { enabled?, loop?, adBreaks?, autoAddFree?, subscribersOnly?, videoIds?, durations? } */
  @Patch('me')
  async update(
    @User() user: UserModel,
    @Body() body: UpdateChannelDto,
  ): Promise<MyChannelDto> {
    return this.channelService.update(user.userId, body);
  }

  /** GET /channel/user/:id — one user's channel, if it's on. */
  @Get('user/:id')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  async getForUser(
    @OptionalUser() user: UserModel | null,
    @Param('id') id: string,
  ): Promise<ChannelDto> {
    const channel = await this.channelService.getForUser(id, user?.userId);
    if (!channel) throw new NotFoundException('No channel');
    return channel;
  }
}
