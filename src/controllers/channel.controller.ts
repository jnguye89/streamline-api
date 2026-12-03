import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { OptionalJwtAuthGuard } from 'src/auth/optional-jwt-auth.guard';
import { OptionalUser } from 'src/auth/optional-user.decorator';
import { Public } from 'src/auth/public.decorator';
import { User } from 'src/auth/user.decorator';
import {
  ChannelDto,
  CreateChannelDto,
  FreeChannelNumbersDto,
  MyChannelDto,
  MyChannelsDto,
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

  /** GET /channel/mine — all your channels, to set them up. */
  @Get('mine')
  async listMine(@User() user: UserModel): Promise<MyChannelsDto> {
    return this.channelService.listMine(user.userId);
  }

  /** GET /channel/mine/numbers — free numbers for a new channel of yours. */
  @Get('mine/numbers')
  async freeNumbers(@User() user: UserModel): Promise<FreeChannelNumbersDto> {
    return this.channelService.freeNumbers(user.userId);
  }

  /** POST /channel/mine { number? } — a new channel; 409 when that number is taken. */
  @Post('mine')
  async create(
    @User() user: UserModel,
    @Body() body: CreateChannelDto,
  ): Promise<MyChannelDto> {
    return this.channelService.create(user.userId, body);
  }

  /** PATCH /channel/mine/:id — the same changes as PATCH /channel/me, to one of your channels. */
  @Patch('mine/:id')
  async updateOne(
    @User() user: UserModel,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateChannelDto,
  ): Promise<MyChannelDto> {
    return this.channelService.updateOne(user.userId, id, body);
  }

  /** DELETE /channel/mine/:id — deletes one of your channels (not its videos). */
  @Delete('mine/:id')
  @HttpCode(204)
  async remove(
    @User() user: UserModel,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.channelService.remove(user.userId, id);
  }

  /** GET /channel/me — your first channel, to set it up (the TV app, until it has several). */
  @Get('me')
  async getMine(@User() user: UserModel): Promise<MyChannelDto> {
    return this.channelService.getMine(user.userId);
  }

  /** PATCH /channel/me — your first channel. { enabled?, loop?, adBreaks?, autoAddFree?, subscribersOnly?, videoIds?, durations? } */
  @Patch('me')
  async update(
    @User() user: UserModel,
    @Body() body: UpdateChannelDto,
  ): Promise<MyChannelDto> {
    return this.channelService.update(user.userId, body);
  }

  /** GET /channel/user/:id — one user's first channel that's on. */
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
