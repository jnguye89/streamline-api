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

  async findByUser(userId: string): Promise<Channel | null> {
    return this.repo.findOne({ where: { userId } });
  }

  /** Their channel, or a new unsaved one with everything off. */
  async findOrNew(userId: string): Promise<Channel> {
    return (
      (await this.findByUser(userId)) ??
      this.repo.create({
        userId,
        enabled: false,
        loop: false,
        adBreaks: false,
        autoAddFree: false,
        subscribersOnly: false,
        videoIds: [],
      })
    );
  }

  async save(channel: Channel): Promise<Channel> {
    return this.repo.save(channel);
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
   * Keeps a channel in step with one of its owner's videos changing who can watch it: private,
   * rent or buy, and subscribers (unless the channel is subscribers only) leave; one that just
   * became free joins the end when the owner asked for that.
   */
  async syncVideo(
    userId: string,
    videoId: number,
    visibility: VideoVisibility,
    previous: VideoVisibility | undefined,
  ): Promise<void> {
    const channel = await this.findByUser(userId);
    if (!channel) return;
    const on = channel.videoIds.includes(videoId);
    const leaves =
      visibility === VideoVisibility.PRIVATE ||
      visibility === VideoVisibility.RENT_BUY ||
      (visibility === VideoVisibility.SUBSCRIBERS && !channel.subscribersOnly);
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

  async removeVideo(userId: string, videoId: number): Promise<void> {
    const channel = await this.findByUser(userId);
    if (!channel?.videoIds.includes(videoId)) return;
    channel.videoIds = channel.videoIds.filter((id) => id !== videoId);
    await this.repo.save(channel);
  }
}
