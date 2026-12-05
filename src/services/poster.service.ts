import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  CreatePosterDto,
  MyPostersDto,
  PosterDto,
  PosterTvDto,
  UpdatePosterDto,
} from 'src/dto/poster.dto';
import { Poster, PosterItem } from 'src/entity/poster.entity';
import { PosterRepository } from 'src/repositories/poster.repository';
import {
  checkPosterUpdate,
  cleanPosterName,
  defaultPosterName,
  MAX_POSTER_ITEMS,
  MAX_POSTERS_PER_USER,
  posterItemKind,
  posterTvState,
} from './poster-rules';
import { EventsService } from './events/events.service';
import { S3Service } from './third-party/s3.service';

/** The socket event a TV listens for, in the user's own room. */
export const POSTER_TV_EVENT = 'poster:tv';

@Injectable()
export class PosterService {
  private readonly logger = new Logger(PosterService.name);

  constructor(
    private posterRepository: PosterRepository,
    private s3Service: S3Service,
    private eventsService: EventsService,
  ) {}

  /** What your TV should show now. */
  async tvState(userId: string): Promise<PosterTvDto> {
    const { showing, rotation } = posterTvState(
      await this.posterRepository.findAllByUser(userId),
    );
    return {
      poster: showing && toDto(showing),
      rotation: rotation.map(toDto),
      at: Date.now(),
    };
  }

  async listMine(userId: string): Promise<MyPostersDto> {
    const posters = await this.posterRepository.findAllByUser(userId);
    return {
      posters: posters.map(toDto),
      max: MAX_POSTERS_PER_USER,
      maxItems: MAX_POSTER_ITEMS,
    };
  }

  async create(userId: string, body: CreatePosterDto): Promise<PosterDto> {
    const posters = await this.posterRepository.findAllByUser(userId);
    if (posters.length >= MAX_POSTERS_PER_USER) {
      throw new ConflictException(
        `You can have up to ${MAX_POSTERS_PER_USER} posters`,
      );
    }
    let name = defaultPosterName(posters.map((p) => p.name));
    if (body?.name !== undefined) {
      const cleaned = cleanPosterName(body.name);
      if (cleaned === null)
        throw new BadRequestException('A name is 1 to 40 characters');
      name = cleaned;
    }
    return toDto(await this.posterRepository.create(userId, name));
  }

  async update(
    userId: string,
    id: number,
    body: UpdatePosterDto,
  ): Promise<PosterDto> {
    checkPosterUpdate(body);
    const poster = await this.findMine(userId, id);
    let removed: PosterItem[] = [];

    if (body.name !== undefined) poster.name = cleanPosterName(body.name)!;
    if (body.secondsPerPicture !== undefined)
      poster.secondsPerPicture = body.secondsPerPicture;
    if (body.alternate !== undefined) poster.alternate = body.alternate;
    if (body.loop !== undefined) poster.loop = body.loop;
    if (body.onTv !== undefined) poster.onTv = body.onTv;

    if (body.itemIds !== undefined) {
      const byId = new Map(poster.items.map((item) => [item.id, item]));
      if (body.itemIds.some((itemId) => !byId.has(itemId))) {
        throw new BadRequestException('That picture isn’t on this poster');
      }
      const kept = new Set(body.itemIds);
      removed = poster.items.filter((item) => !kept.has(item.id));
      poster.items = body.itemIds.map((itemId) => byId.get(itemId)!);
    }
    if (body.currentItemId !== undefined) {
      if (
        body.currentItemId !== null &&
        !poster.items.some((item) => item.id === body.currentItemId)
      ) {
        throw new BadRequestException('That picture isn’t on this poster');
      }
      poster.currentItemId = body.currentItemId;
    }
    // The one showing was taken off: show the first instead.
    if (!poster.items.some((item) => item.id === poster.currentItemId)) {
      poster.currentItemId = poster.items[0]?.id ?? null;
    }

    const saved = await this.posterRepository.save(poster);
    if (body.onTv)
      await this.posterRepository.takeOthersOffTv(userId, poster.id);
    await this.deleteFiles(removed);
    await this.pushToTv(userId);
    return toDto(saved);
  }

  async remove(userId: string, id: number): Promise<void> {
    const poster = await this.findMine(userId, id);
    await this.posterRepository.remove(poster);
    await this.deleteFiles(poster.items);
    await this.pushToTv(userId);
  }

  /** Adds a picture or video to the end; the first one added is the one showing. */
  async addItem(
    userId: string,
    id: number,
    file: Express.Multer.File | undefined,
  ): Promise<PosterDto> {
    const poster = await this.findMine(userId, id);
    if (!file) throw new BadRequestException('Send the picture as "file"');
    const kind = posterItemKind(file.mimetype);
    if (!kind)
      throw new BadRequestException('A poster takes pictures and videos');
    if (poster.items.length >= MAX_POSTER_ITEMS) {
      throw new ConflictException(
        `A poster can have up to ${MAX_POSTER_ITEMS} pictures`,
      );
    }

    const url = await this.s3Service.uploadPublic(file, 'posters');
    const item: PosterItem = { id: randomUUID(), kind, url };
    poster.items = [...poster.items, item];
    poster.currentItemId ??= item.id;
    const saved = await this.posterRepository.save(poster);
    await this.pushToTv(userId);
    return toDto(saved);
  }

  private async findMine(userId: string, id: number): Promise<Poster> {
    const poster = await this.posterRepository.findMine(userId, id);
    if (!poster) throw new NotFoundException('No such poster');
    return poster;
  }

  /**
   * Sends your TV what it should show now. The change is saved either way: a TV that misses this
   * catches up from GET /poster/tv when it reconnects.
   */
  private async pushToTv(userId: string): Promise<void> {
    try {
      this.eventsService.notifyUser(
        userId,
        POSTER_TV_EVENT,
        await this.tvState(userId),
      );
    } catch (e: unknown) {
      this.logger.error(
        `Couldn't send poster:tv to ${userId}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** The change is saved either way; a file left behind is only logged. */
  private async deleteFiles(items: PosterItem[]): Promise<void> {
    const keys = items.flatMap((item) => this.s3Service.keyFor(item.url) ?? []);
    if (!keys.length) return;
    try {
      await this.s3Service.deleteObjects(keys);
    } catch (e: unknown) {
      this.logger.error(
        `Couldn't delete poster files ${keys.join(', ')}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}

function toDto(poster: Poster): PosterDto {
  return {
    id: poster.id,
    name: poster.name,
    items: poster.items,
    currentItemId: poster.currentItemId,
    secondsPerPicture: poster.secondsPerPicture,
    alternate: poster.alternate,
    loop: poster.loop,
    onTv: poster.onTv,
  };
}
