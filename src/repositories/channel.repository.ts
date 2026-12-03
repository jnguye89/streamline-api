import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Channel } from 'src/entity/channel.entity';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import {
  isFreeVisibility,
  MAX_CHANNEL_VIDEOS,
} from 'src/services/channel-rules';
import { Repository } from 'typeorm';

@Injectable()
export class ChannelRepository {
  constructor(
    @InjectRepository(Channel) private readonly repo: Repository<Channel>,
  ) {}

  /** All of a user's channels, in number order (unnumbered ones first, oldest first). */
  async findAllByUser(userId: string): Promise<Channel[]> {
    return this.repo.find({
      where: { userId },
      order: { number: 'ASC', id: 'ASC' },
    });
  }

  /** Their first channel. */
  async findByUser(userId: string): Promise<Channel | null> {
    return (await this.findAllByUser(userId))[0] ?? null;
  }

  /** One of this user's channels; null when it isn't theirs or doesn't exist. */
  async findMine(userId: string, id: number): Promise<Channel | null> {
    return this.repo.findOne({ where: { id, userId } });
  }

  /** Their first channel, or a new unsaved one with everything off. */
  async findOrNew(userId: string): Promise<Channel> {
    return (await this.findByUser(userId)) ?? this.newChannel(userId, '', null);
  }

  newChannel(userId: string, name: string, number: number | null): Channel {
    return this.repo.create({
      userId,
      name,
      number,
      enabled: false,
      loop: false,
      adBreaks: false,
      autoAddFree: false,
      subscribersOnly: false,
      videoIds: [],
    });
  }

  /** The numbers already used with this name, by anyone. */
  async takenNumbers(name: string): Promise<Set<number>> {
    const rows = await this.repo.find({
      where: { name },
      select: { number: true },
    });
    return new Set(
      rows.flatMap((row) => (row.number == null ? [] : [row.number])),
    );
  }

  async save(channel: Channel): Promise<Channel> {
    return this.repo.save(channel);
  }

  async remove(channel: Channel): Promise<void> {
    await this.repo.remove(channel);
  }

  /** Some channels that are on, in no particular order. */
  async findEnabled(limit: number): Promise<Channel[]> {
    return this.repo
      .createQueryBuilder('channel')
      .where('channel.enabled = :enabled', { enabled: true })
      .orderBy('RAND()')
      .limit(limit)
      .getMany();
  }

  /**
   * Keeps each of a user's channels in step with one of their videos changing who can watch it:
   * private, rent or buy, and subscribers (unless that channel is subscribers only) leave; one
   * that just became free joins the end of every channel whose owner asked for that.
   */
  async syncVideo(
    userId: string,
    videoId: number,
    visibility: VideoVisibility,
    previous: VideoVisibility | undefined,
  ): Promise<void> {
    for (const channel of await this.findAllByUser(userId)) {
      const on = channel.videoIds.includes(videoId);
      const leaves =
        visibility === VideoVisibility.PRIVATE ||
        visibility === VideoVisibility.RENT_BUY ||
        (visibility === VideoVisibility.SUBSCRIBERS &&
          !channel.subscribersOnly);
      if (on && leaves) {
        channel.videoIds = channel.videoIds.filter((id) => id !== videoId);
        await this.repo.save(channel);
      } else if (
        !on &&
        channel.autoAddFree &&
        channel.videoIds.length < MAX_CHANNEL_VIDEOS &&
        isFreeVisibility(visibility) &&
        !isFreeVisibility(previous)
      ) {
        channel.videoIds = [...channel.videoIds, videoId];
        await this.repo.save(channel);
      }
    }
  }

  /** Off every one of the user's channels (the video was deleted). */
  async removeVideo(userId: string, videoId: number): Promise<void> {
    for (const channel of await this.findAllByUser(userId)) {
      if (!channel.videoIds.includes(videoId)) continue;
      channel.videoIds = channel.videoIds.filter((id) => id !== videoId);
      await this.repo.save(channel);
    }
  }
}
