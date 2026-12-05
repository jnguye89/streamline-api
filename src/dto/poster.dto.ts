import type { PosterItem } from 'src/entity/poster.entity';

export class PosterDto {
  id!: number;
  name!: string;
  items!: PosterItem[];
  currentItemId!: string | null;
  secondsPerPicture!: number;
  alternate!: boolean;
  loop!: boolean;
  onTv!: boolean;
}

export class MyPostersDto {
  posters!: PosterDto[];
  /** Most posters one person can have. */
  max!: number;
  /** Most pictures on one poster. */
  maxItems!: number;
}

export class CreatePosterDto {
  /** Left out: "Poster 1", or the next free number. */
  name?: string;
}

export class UpdatePosterDto {
  name?: string;
  secondsPerPicture?: number;
  alternate?: boolean;
  loop?: boolean;
  /** True puts this poster on your TV and takes any other off. */
  onTv?: boolean;
  /** The pictures in their new order. One left out is deleted. */
  itemIds?: string[];
  currentItemId?: string | null;
}

/**
 * What your TV should show: GET /poster/tv, and pushed as "poster:tv" on the /ws socket (to the
 * user's own room, after "user:register") whenever it may have changed. Always the whole state,
 * so the TV replaces what it has rather than patching it.
 *
 * The TV runs the show itself: each picture stays up for its poster's secondsPerPicture and each
 * video plays to its end, starting at currentItemId (it jumps there whenever that changes). After
 * the last picture it starts over when the poster's loop is on, or stays on the last one.
 * With a rotation, each poster plays through once and then the next in the list takes over,
 * round and round, starting with the one on the TV; loop doesn't apply then.
 */
export class PosterTvDto {
  /** The poster on your TV; null when none is, and the TV shows nothing of yours. */
  poster!: PosterDto | null;
  /** The posters taking turns (Alternate on), in order; empty when only `poster` shows. */
  rotation!: PosterDto[];
  /** When this was made (ms since 1970). A TV ignores one older than what it already has. */
  at!: number;
}
