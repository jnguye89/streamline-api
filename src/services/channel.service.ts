import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ChannelDto,
  MyChannelDto,
  UpdateChannelDto,
} from 'src/dto/channel.dto';
import { VideoDto } from 'src/dto/video.dto';
import { Channel } from 'src/entity/channel.entity';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { ChannelRepository } from 'src/repositories/channel.repository';
import { ModerationRepository } from 'src/repositories/moderation.repository';
import { VideoRepository } from 'src/repositories/video.repository';
import {
  channelBlocker,
  checkUpdateShape,
  loopMinSeconds,
  playableVideos,
  reportedDurations,
  totalSeconds,
} from './channel-rules';
import { VideoService } from './video.service';

const DEFAULT_FEED_CHANNELS = 5;
const MAX_FEED_CHANNELS = 20;

function formatHours(seconds: number): string {
  const hours = seconds / 3600;
  return Number.isInteger(hours)
    ? `${hours} h`
    : `${Math.round(seconds / 60)} min`;
}

@Injectable()
export class ChannelService {
  constructor(
    private channelRepository: ChannelRepository,
    private videoRepository: VideoRepository,
    private moderationRepository: ModerationRepository,
    private videoService: VideoService,
    private config: ConfigService,
  ) {}

  /** CHANNEL_LOOP_MIN_SECONDS, else 6 h. */
  get loopMinSeconds(): number {
    return loopMinSeconds(this.config.get('CHANNEL_LOOP_MIN_SECONDS'));
  }

  /** Your channel for setting it up; everything off if you haven't saved one. */
  async getMine(userId: string): Promise<MyChannelDto> {
    const channel = await this.channelRepository.findOrNew(userId);
    return this.toMine(channel);
  }

  /** Changes your channel: what's on it, in what order, and its switches. */
  async update(
    userId: string,
    update: UpdateChannelDto,
  ): Promise<MyChannelDto> {
    checkUpdateShape(update);
    const channel = await this.channelRepository.findOrNew(userId);

    const durations = reportedDurations(update.durations);
    if (durations.size) {
      await this.videoRepository.fillMissingDurations(userId, durations);
    }

    const subscribersOnly = update.subscribersOnly ?? channel.subscribersOnly;
    const ids = update.videoIds ?? channel.videoIds;
    const found = await this.videoRepository.findByIds(ids);

    if (update.videoIds) {
      if (found.length !== ids.length) {
        throw new BadRequestException('Some of those videos no longer exist');
      }
      for (const video of found) {
        const blocker = channelBlocker(video, userId, subscribersOnly);
        if (blocker) throw new BadRequestException(blocker);
      }
    } else if (!subscribersOnly) {
      // Turning subscribers only off with subscriber videos still on it.
      if (found.some((v) => v.visibility === VideoVisibility.SUBSCRIBERS)) {
        throw new BadRequestException(
          'Take the subscriber videos off before making the channel for everyone',
        );
      }
    }

    if (update.loop === true) {
      const total = totalSeconds(
        playableVideos(found, userId, subscribersOnly),
      );
      if (total < this.loopMinSeconds) {
        throw new BadRequestException(
          `A channel needs at least ${formatHours(this.loopMinSeconds)} of video to loop`,
        );
      }
    }

    channel.enabled = update.enabled ?? channel.enabled;
    channel.loop = update.loop ?? channel.loop;
    channel.adBreaks = update.adBreaks ?? channel.adBreaks;
    channel.autoAddFree = update.autoAddFree ?? channel.autoAddFree;
    channel.subscribersOnly = subscribersOnly;
    channel.videoIds = ids;
    return this.toMine(await this.channelRepository.save(channel));
  }

  /** A few channels that are on, ready to play, leaving out what this viewer blocked or reported. */
  async getFeed(viewerId?: string, limit?: number): Promise<ChannelDto[]> {
    const capped = Math.min(
      Math.max(Number(limit) || DEFAULT_FEED_CHANNELS, 1),
      MAX_FEED_CHANNELS,
    );
    const [channels, hidden] = await Promise.all([
      this.channelRepository.findEnabled(capped),
      this.moderationRepository.hiddenFor(viewerId),
    ]);
    const visible = channels.filter(
      (c) => !hidden.blockedUserIds.has(c.userId),
    );
    const playable = await Promise.all(
      visible.map((channel) =>
        this.toPlayable(channel, (video) =>
          hidden.reportedVideoIds.has(video.id as number),
        ),
      ),
    );
    return playable.filter((c): c is ChannelDto => c !== null);
  }

  /** One user's channel, if it's on and has something to play. */
  async getForUser(
    userId: string,
    viewerId?: string,
  ): Promise<ChannelDto | null> {
    const channel = await this.channelRepository.findByUser(userId);
    if (!channel?.enabled) return null;
    const hidden = await this.moderationRepository.hiddenFor(viewerId);
    if (hidden.blockedUserIds.has(userId)) return null;
    return this.toPlayable(channel, (video) =>
      hidden.reportedVideoIds.has(video.id as number),
    );
  }

  private async toMine(channel: Channel): Promise<MyChannelDto> {
    const videos = playableVideos(
      await this.videoRepository.findByIds(channel.videoIds),
      channel.userId,
      channel.subscribersOnly,
    );
    const total = totalSeconds(videos);
    const min = this.loopMinSeconds;
    return {
      enabled: channel.enabled,
      loop: channel.loop,
      loopActive: channel.loop && total >= min,
      adBreaks: channel.adBreaks,
      autoAddFree: channel.autoAddFree,
      subscribersOnly: channel.subscribersOnly,
      videoIds: videos.map((v) => v.id as number),
      totalSeconds: total,
      missingDurations: videos.filter((v) => v.durationSeconds == null).length,
      loopMinSeconds: min,
    };
  }

  private async toPlayable(
    channel: Channel,
    skip: (video: VideoDto) => boolean,
  ): Promise<ChannelDto | null> {
    const videos = playableVideos(
      await this.videoRepository.findByIds(channel.videoIds),
      channel.userId,
      channel.subscribersOnly,
    );
    if (!videos.length) return null;
    // Looping is decided on the whole channel, before any one viewer's reports.
    const total = totalSeconds(videos);
    const shown = videos.filter((video) => !skip(video));
    if (!shown.length) return null;
    return {
      id: channel.id,
      user: channel.userId,
      loop: channel.loop && total >= this.loopMinSeconds,
      subscribersOnly: channel.subscribersOnly,
      adBreaks: channel.adBreaks,
      totalSeconds: total,
      videos: await Promise.all(
        shown.map((video) => this.videoService.withPlaybackUrls(video)),
      ),
    };
  }
}
