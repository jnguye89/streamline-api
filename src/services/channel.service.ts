import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ChannelDto,
  CreateChannelDto,
  FreeChannelNumbersDto,
  MyChannelDto,
  MyChannelsDto,
  UpdateChannelDto,
} from 'src/dto/channel.dto';
import { VideoDto } from 'src/dto/video.dto';
import { Channel } from 'src/entity/channel.entity';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { ChannelRepository } from 'src/repositories/channel.repository';
import { ModerationRepository } from 'src/repositories/moderation.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { VideoRepository } from 'src/repositories/video.repository';
import {
  channelBaseName,
  channelBlocker,
  channelTitle,
  checkUpdateShape,
  isChannelNumber,
  MAX_CHANNEL_NUMBER,
  MAX_CHANNELS_PER_USER,
  suggestNumbers,
  loopMinSeconds,
  playableVideos,
  reportedDurations,
  totalSeconds,
} from './channel-rules';
import { VideoService } from './video.service';
import { lockedFor } from './watch-access';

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
    private userRepository: UserRepository,
  ) {}

  /** CHANNEL_LOOP_MIN_SECONDS, else 6 h. */
  get loopMinSeconds(): number {
    return loopMinSeconds(this.config.get('CHANNEL_LOOP_MIN_SECONDS'));
  }

  // ---- Your channels ----

  /** All your channels, numbering any made before channels had numbers. */
  async listMine(userId: string): Promise<MyChannelsDto> {
    const name = await this.baseName(userId);
    const channels = await this.channelRepository.findAllByUser(userId);
    for (const channel of channels) {
      if (channel.number == null) await this.number(channel, name);
    }
    channels.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    return {
      name,
      channels: await Promise.all(channels.map((c) => this.toMine(c))),
      max: MAX_CHANNELS_PER_USER,
    };
  }

  /** Numbers a new channel of yours could have, following on from your own. */
  async freeNumbers(userId: string): Promise<FreeChannelNumbersDto> {
    const name = await this.baseName(userId);
    const [taken, mine] = await Promise.all([
      this.channelRepository.takenNumbers(name),
      this.channelRepository.findAllByUser(userId),
    ]);
    return { name, free: suggestNumbers(taken, this.ownNumbers(mine, name)) };
  }

  /** A new channel, off and empty: "Hashem 15". */
  async create(
    userId: string,
    body: CreateChannelDto | null | undefined,
  ): Promise<MyChannelDto> {
    const requested = body?.number;
    if (requested !== undefined && !isChannelNumber(requested)) {
      throw new BadRequestException(
        `A channel number is 1 to ${MAX_CHANNEL_NUMBER}`,
      );
    }
    const mine = await this.channelRepository.findAllByUser(userId);
    if (mine.length >= MAX_CHANNELS_PER_USER) {
      throw new BadRequestException(
        `You can have up to ${MAX_CHANNELS_PER_USER} channels`,
      );
    }
    const name = await this.baseName(userId);
    const taken = await this.channelRepository.takenNumbers(name);
    const number =
      requested ?? suggestNumbers(taken, this.ownNumbers(mine, name), 1)[0];
    if (number === undefined || taken.has(number)) {
      throw this.taken(name, number, taken, mine);
    }
    try {
      const channel = await this.channelRepository.save(
        this.channelRepository.newChannel(userId, name, number),
      );
      return this.toMine(channel);
    } catch (e) {
      // Someone else took it a moment ago.
      if (isDuplicate(e))
        throw this.taken(name, number, taken.add(number), mine);
      throw e;
    }
  }

  /** Changes one of your channels. */
  async updateOne(
    userId: string,
    id: number,
    update: UpdateChannelDto,
  ): Promise<MyChannelDto> {
    return this.change(userId, await this.findMine(userId, id), update);
  }

  /** Deletes one of your channels. Its videos stay on your profile. */
  async remove(userId: string, id: number): Promise<void> {
    await this.channelRepository.remove(await this.findMine(userId, id));
  }

  /** GET /channel/me: your first channel; everything off if you have none. */
  async getMine(userId: string): Promise<MyChannelDto> {
    const channel = await this.channelRepository.findOrNew(userId);
    return this.toMine(channel);
  }

  /** PATCH /channel/me: changes your first channel, making it if you have none. */
  async update(
    userId: string,
    update: UpdateChannelDto,
  ): Promise<MyChannelDto> {
    const channel = await this.channelRepository.findOrNew(userId);
    return this.change(userId, channel, update);
  }

  /** What's on a channel, in what order, and its switches. */
  private async change(
    userId: string,
    channel: Channel,
    update: UpdateChannelDto,
  ): Promise<MyChannelDto> {
    checkUpdateShape(update);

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
    if (update.number !== undefined && update.number !== channel.number) {
      await this.renumber(userId, channel, update.number);
    } else if (channel.number == null) {
      await this.number(channel, await this.baseName(userId));
    }
    try {
      return this.toMine(await this.channelRepository.save(channel));
    } catch (e) {
      // Someone took that number a moment ago.
      if (isDuplicate(e) && update.number !== undefined) {
        const mine = await this.channelRepository.findAllByUser(userId);
        const taken = await this.channelRepository.takenNumbers(channel.name);
        throw this.taken(
          channel.name,
          update.number,
          taken.add(update.number),
          mine,
        );
      }
      throw e;
    }
  }

  /** A new number for a channel, keeping its name; refused when anyone has it. */
  private async renumber(
    userId: string,
    channel: Channel,
    number: number,
  ): Promise<void> {
    const name = channel.name || (await this.baseName(userId));
    const taken = await this.channelRepository.takenNumbers(name);
    if (taken.has(number)) {
      const mine = await this.channelRepository.findAllByUser(userId);
      throw this.taken(name, number, taken, mine);
    }
    channel.name = name;
    channel.number = number;
  }

  private async findMine(userId: string, id: number): Promise<Channel> {
    const channel = Number.isInteger(id)
      ? await this.channelRepository.findMine(userId, id)
      : null;
    if (!channel) throw new NotFoundException('No such channel');
    return channel;
  }

  /** What this user's channels are called, from their name now. */
  private async baseName(userId: string): Promise<string> {
    const user = await this.userRepository.getAuth0User(userId);
    return channelBaseName(user?.username);
  }

  private ownNumbers(channels: Channel[], name: string): number[] {
    return channels.flatMap((c) =>
      c.name === name && c.number != null ? [c.number] : [],
    );
  }

  /** Gives a channel without a number the first free one, and saves it if it's saved already. */
  private async number(channel: Channel, name: string): Promise<void> {
    const taken = await this.channelRepository.takenNumbers(name);
    const mine = await this.channelRepository.findAllByUser(channel.userId);
    channel.name = name;
    channel.number =
      suggestNumbers(taken, this.ownNumbers(mine, name), 1)[0] ?? null;
    if (channel.id) await this.channelRepository.save(channel);
  }

  private taken(
    name: string,
    number: number | undefined,
    taken: Set<number>,
    mine: Channel[],
  ): ConflictException {
    const next = suggestNumbers(taken, this.ownNumbers(mine, name), 1)[0];
    const what = number === undefined ? 'Every number' : `${name} ${number}`;
    return new ConflictException(
      next ? `${what} is taken. ${name} ${next} is free.` : `${what} is taken.`,
    );
  }

  /**
   * A few channels that are on, ready to play, leaving out what this viewer blocked or
   * reported, and subscribers-only channels they don't subscribe to.
   */
  async getFeed(viewerId?: string, limit?: number): Promise<ChannelDto[]> {
    const capped = Math.min(
      Math.max(Number(limit) || DEFAULT_FEED_CHANNELS, 1),
      MAX_FEED_CHANNELS,
    );
    const [channels, hidden] = await Promise.all([
      this.channelRepository.findEnabled(capped),
      this.moderationRepository.hiddenFor(viewerId),
    ]);
    const unblocked = channels.filter(
      (c) => !hidden.blockedUserIds.has(c.userId),
    );
    const subscribed = await this.videoService.subscribedTo(
      viewerId,
      unblocked.filter((c) => c.subscribersOnly).map((c) => c.userId),
    );
    const visible = unblocked.filter(
      (c) => !c.subscribersOnly || !lockedFor(c.userId, viewerId, subscribed),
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

  /**
   * One user's channel: their first that's on, if it has something to play. A subscribers-only
   * one comes back locked, with no videos, for anyone not subscribed.
   */
  async getForUser(
    userId: string,
    viewerId?: string,
  ): Promise<ChannelDto | null> {
    const channel = (await this.channelRepository.findAllByUser(userId)).find(
      (c) => c.enabled,
    );
    if (!channel) return null;
    const hidden = await this.moderationRepository.hiddenFor(viewerId);
    if (hidden.blockedUserIds.has(userId)) return null;
    const playable = await this.toPlayable(channel, (video) =>
      hidden.reportedVideoIds.has(video.id as number),
    );
    if (!playable || !channel.subscribersOnly) return playable;
    const subscribed = await this.videoService.subscribedTo(viewerId, [userId]);
    return lockedFor(userId, viewerId, subscribed)
      ? { ...playable, locked: true, videos: [] }
      : playable;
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
      id: channel.id ?? null,
      name: channel.name,
      number: channel.number,
      title: channelTitle(channel.name, channel.number),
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
      (await this.videoRepository.findByIds(channel.videoIds)).filter(
        (video) => !video.savingSince,
      ),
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
      name: channel.name,
      number: channel.number,
      title: channelTitle(channel.name, channel.number),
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

/** MySQL's duplicate key error: the name and number were taken in between. */
function isDuplicate(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    'code' in e &&
    (e as { code?: string }).code === 'ER_DUP_ENTRY'
  );
}
