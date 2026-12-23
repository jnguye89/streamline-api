import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';

import { OptionalJwtAuthGuard } from 'src/auth/optional-jwt-auth.guard';
import { OptionalUser } from 'src/auth/optional-user.decorator';
import { Public } from 'src/auth/public.decorator';
import { User } from 'src/auth/user.decorator';
import { MultistreamStatusDto } from 'src/dto/multistream.dto';
import { UpdateVideoVisibilityDto } from 'src/dto/video.dto';
import { UserDto } from 'src/dto/user.dto';
import { AgoraStream } from 'src/entity/agora-stream.entity';
import { Stream } from 'src/entity/stream.entity';
import { StreamPlatform } from 'src/enums/stream-platform.enum';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { AgoraStreamRepository } from 'src/repositories/agora-stream.repository';
import { ModerationRepository } from 'src/repositories/moderation.repository';
import { MultistreamService } from 'src/services/multistream.service';
import { StreamService } from 'src/services/stream.service';
import { AgoraRecordingService } from 'src/services/third-party/agora/agora-recording.service';
import { MAX_LAYOUT_PEOPLE } from 'src/services/third-party/agora/agora-media-push.service';
import { AgoraTokenService } from 'src/services/third-party/agora/agora-token.service';
import { UserService } from 'src/services/user.service';
import { LiveAudience } from 'src/enums/live-audience.enum';
import {
  audienceOf,
  parseLiveAudience,
  recordingVisibility,
} from 'src/services/live-audience';
import { assertNotCall, isPodcastChannel } from 'src/services/channel-kind';
import { resolveVisibility } from 'src/services/video-visibility';

@Controller('stream')
export default class StreamController {
  private readonly cloudRecordingEnabled =
    process.env.AGORA_CLOUD_RECORDING_ENABLED !== 'false';

  constructor(
    private streamService: StreamService,
    private agoraTokenService: AgoraTokenService,
    private agoraStreamRepository: AgoraStreamRepository,
    private agoraRecordingService: AgoraRecordingService,
    private userService: UserService,
    private multistreamService: MultistreamService,
    private moderationRepository: ModerationRepository,
  ) {}

  @Get()
  @Public()
  async getStreams(): Promise<Stream[]> {
    return await this.streamService.getStreams();
  }

  /** Live streams, minus any from users the viewer blocked or that they reported. */
  @Get('agora')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  async getAgoraStreams(
    @OptionalUser() viewer: UserDto | null,
  ): Promise<AgoraStream[]> {
    const [streams, hidden] = await Promise.all([
      this.agoraStreamRepository.findAll(),
      this.moderationRepository.hiddenFor(viewer?.userId),
    ]);
    return streams.filter(
      (s) =>
        // A private live is only its owner's, so it isn't listed for anyone.
        s.audience !== LiveAudience.PRIVATE &&
        !hidden.blockedUserIds.has(s.user.auth0UserId) &&
        !hidden.reportedChannelNames.has(s.channelName),
    );
  }

  @Post('ensure')
  async ensureAgoraReady(
    @User() user: UserDto,
    @Body() dto: { channelName: string },
  ) {
    const channelName = this.requireChannelName(dto?.channelName);
    assertNotCall(channelName);
    await this.userService.assertCanGoLive(user.userId);
    let userSearch = await this.userService.findAuth0User(user.userId);
    if (!userSearch?.auth0UserId) {
      userSearch = await this.userService.createLocalUser(
        user.userId,
        user.userId,
      );
    }
    if (!userSearch.agoraUserId) {
      throw new BadRequestException('User does not have an Agora user ID');
    }

    let stream =
      await this.agoraStreamRepository.findByChannelName(channelName);
    if (!stream) {
      stream = await this.agoraStreamRepository.createNew(
        channelName,
        userSearch.auth0UserId,
      );
    } else if (stream.user.auth0UserId !== user.userId) {
      throw new ForbiddenException('Stream belongs to another user');
    }

    const tokens = await this.agoraTokenService.createTokens(
      userSearch.agoraUserId,
      channelName,
    );
    return tokens;
  }

  @Put('publish')
  async publishStream(
    @User() user: UserDto,
    @Body()
    dto: {
      channelName: string;
      /** False records without going live, as every podcast does. */
      isStreaming?: boolean;
      multistream?: StreamPlatform[];
      /** Podcast guests already on the call, tiled beside the host. */
      guestUids?: number[];
      /**
       * Who can watch; its recording gets the same. Left out: the owner's choice from their
       * profile's Live tab the first time, then stays as it was.
       */
      whoCanWatch?: UpdateVideoVisibilityDto;
      /**
       * Who can watch this live, from the phone's camera screen (Private included). Used when
       * whoCanWatch isn't sent; its recording gets the matching type.
       */
      audience?: unknown;
    },
  ): Promise<{ ok: true; multistream: MultistreamStatusDto[] }> {
    const channelName = this.requireChannelName(dto?.channelName);
    assertNotCall(channelName);
    await this.userService.assertCanGoLive(user.userId);
    const platforms = this.multistreamService.parsePlatforms(dto?.multistream);
    const guestUids = this.parseGuestUids(dto?.guestUids);
    const stream =
      await this.agoraStreamRepository.findByChannelName(channelName);
    if (!stream) {
      throw new NotFoundException('Stream not found');
    }
    if (stream.user.auth0UserId !== user.userId) {
      throw new ForbiddenException('Stream belongs to another user');
    }
    if (isPodcastChannel(channelName) || dto.isStreaming === false) {
      // Recording only. Private keeps it off the live list and out of restreams, and saves
      // the recording as Private, whatever else was sent.
      Object.assign(stream, {
        audience: LiveAudience.PRIVATE,
        visibility: VideoVisibility.PRIVATE,
        rentPriceCents: null,
        buyPriceCents: null,
      });
    } else if (dto.whoCanWatch !== undefined) {
      const whoCanWatch = resolveVisibility(dto.whoCanWatch, stream);
      // The live would still be public, so don't pretend.
      if (whoCanWatch.visibility === VideoVisibility.PRIVATE) {
        throw new BadRequestException('Private lives are not available yet');
      }
      Object.assign(stream, whoCanWatch, {
        audience: audienceOf(whoCanWatch.visibility),
      });
    } else if (dto.audience !== undefined) {
      const audience = parseLiveAudience(dto.audience, { forOneLive: true });
      Object.assign(stream, {
        audience,
        visibility: recordingVisibility(audience),
        rentPriceCents: null,
        buyPriceCents: null,
      });
    } else if (stream.status === 'created') {
      // Going live for the first time without a choice (the phone): who can watch is what
      // they picked on their profile's Live tab.
      const { audience } = await this.userService.getLiveSettings(user.userId);
      Object.assign(stream, {
        audience,
        visibility: recordingVisibility(audience),
        rentPriceCents: null,
        buyPriceCents: null,
      });
    }
    stream.status = 'live';
    await this.agoraStreamRepository.save(stream);
    if (this.cloudRecordingEnabled) {
      await this.agoraRecordingService.getResourceId(channelName, user.userId);
      await this.agoraRecordingService.startRecording(channelName);
    }
    // Restream failures are reported per platform instead of thrown, so a
    // bad Twitch key never stops the stream itself from going live.
    const multistream = await this.multistreamService.start(
      channelName,
      user.userId,
      stream.user.agoraUserId,
      // A private live goes nowhere else.
      stream.audience === LiveAudience.PRIVATE ? [] : platforms,
      guestUids.filter((uid) => uid !== stream.user.agoraUserId),
    );
    return { ok: true, multistream };
  }

  /**
   * Who's on screen in the host's restreams: the host, then these podcast
   * guests side by side in this order. Sent by the host whenever a guest
   * joins or leaves while live.
   */
  @Put('layout')
  @HttpCode(204)
  async updateLayout(
    @User() user: UserDto,
    @Body() dto: { channelName: string; guestUids?: number[] },
  ): Promise<void> {
    const channelName = this.requireChannelName(dto?.channelName);
    const guestUids = this.parseGuestUids(dto?.guestUids);
    const stream =
      await this.agoraStreamRepository.findByChannelName(channelName);
    if (!stream) {
      throw new NotFoundException('Stream not found');
    }
    if (stream.user.auth0UserId !== user.userId) {
      throw new ForbiddenException('Stream belongs to another user');
    }
    const hostUid = stream.user.agoraUserId;
    await this.multistreamService.updateLayout(channelName, [
      hostUid,
      ...guestUids.filter((uid) => uid !== hostUid),
    ]);
  }

  @Post('heartbeat')
  @HttpCode(200)
  async heartbeat(@User() user: UserDto, @Body() dto: { channelName: string }) {
    const channelName = this.requireChannelName(dto?.channelName);
    const stream =
      await this.agoraStreamRepository.findByChannelName(channelName);
    if (!stream) {
      throw new NotFoundException('Stream not found');
    }
    if (stream.user.auth0UserId !== user.userId) {
      throw new ForbiddenException('Stream belongs to another user');
    }
    await this.agoraStreamRepository.heartbeat(channelName);
    return { ok: true, serverTime: new Date().toISOString() };
  }

  @Put('unpublish')
  async stopStream(
    @User() user: UserDto,
    @Body() dto: { channelName: string },
  ): Promise<{ ok: true; filename?: string; videoId?: number }> {
    const channelName = this.requireChannelName(dto?.channelName);
    const stream =
      await this.agoraStreamRepository.findByChannelName(channelName);
    if (!stream) {
      throw new NotFoundException('Stream not found');
    }
    if (stream.user.auth0UserId !== user.userId) {
      throw new ForbiddenException('Stream belongs to another user');
    }
    stream.status = 'ended';
    await this.agoraStreamRepository.save(stream);
    await this.multistreamService.stopAll(channelName);
    // The saved video, so its owner can say who can watch the replay.
    const { filename, videoId } = this.cloudRecordingEnabled
      ? await this.agoraRecordingService.stopRecording(channelName)
      : {};
    return { filename, videoId, ok: true };
  }

  @Post('process')
  async processVideo(@User() user: UserDto, @Body() dto: { fileName: string }) {
    if (!dto?.fileName?.trim()) {
      throw new BadRequestException('fileName is required');
    }
    await this.agoraRecordingService.processVideo(dto.fileName, user.userId);
    return { ok: true };
  }

  /** Distinct positive Agora uids, at most as many guests as a layout holds. */
  private parseGuestUids(input: unknown): number[] {
    if (input === undefined || input === null) return [];
    if (
      !Array.isArray(input) ||
      !input.every((uid) => Number.isInteger(uid) && (uid as number) > 0)
    ) {
      throw new BadRequestException('guestUids must be an array of user ids');
    }
    const uids = [...new Set(input as number[])];
    if (uids.length > MAX_LAYOUT_PEOPLE - 1) {
      throw new BadRequestException(
        `A stream can show at most ${MAX_LAYOUT_PEOPLE - 1} guests`,
      );
    }
    return uids;
  }

  private requireChannelName(channelName: string | undefined): string {
    const value = channelName?.trim();
    if (!value) {
      throw new BadRequestException('channelName is required');
    }
    return value;
  }
}
