import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { PosterTvDto } from 'src/dto/poster.dto';
import { Poster, PosterItem } from 'src/entity/poster.entity';
import {
  checkPosterUpdate,
  cleanPosterName,
  defaultPosterName,
  MAX_POSTER_ITEMS,
  MAX_POSTERS_PER_USER,
  posterItemKind,
  posterTvState,
} from './poster-rules';
import { POSTER_TV_EVENT, PosterService } from './poster.service';

describe('poster rules', () => {
  it('cleans names', () => {
    expect(cleanPosterName('  Happy   hour ')).toBe('Happy hour');
    expect(cleanPosterName('   ')).toBeNull();
    expect(cleanPosterName('x'.repeat(41))).toBeNull();
    expect(cleanPosterName(3)).toBeNull();
  });

  it('names a new poster with the next free number', () => {
    expect(defaultPosterName([])).toBe('Poster 1');
    expect(defaultPosterName(['Menu', 'poster 1', 'Poster 3'])).toBe(
      'Poster 2',
    );
  });

  it('tells pictures from videos', () => {
    expect(posterItemKind('image/jpeg')).toBe('image');
    expect(posterItemKind('video/quicktime')).toBe('video');
    expect(posterItemKind('application/pdf')).toBeNull();
    expect(posterItemKind(undefined)).toBeNull();
  });

  it.each([
    { name: '' },
    { secondsPerPicture: 7 },
    { loop: 'yes' },
    { itemIds: ['a', 'a'] },
    { itemIds: 'a' },
    { currentItemId: 4 },
  ])('turns away %j', (body) => {
    expect(() => checkPosterUpdate(body as never)).toThrow(BadRequestException);
  });

  it('takes a good change', () => {
    expect(() =>
      checkPosterUpdate({
        name: 'Menu',
        secondsPerPicture: 15,
        alternate: true,
        loop: false,
        onTv: true,
        itemIds: ['a', 'b'],
        currentItemId: null,
      }),
    ).not.toThrow();
  });
});

describe('posterTvState', () => {
  const p = (id: number, over: Partial<Poster> = {}): Poster =>
    ({
      id,
      items: [{ id: `${id}`, kind: 'image', url: `u${id}` }],
      onTv: false,
      alternate: false,
      ...over,
    }) as Poster;

  it('shows nothing when no poster is on the TV', () => {
    expect(posterTvState([p(1), p(2, { alternate: true })])).toEqual({
      showing: null,
      rotation: [],
    });
  });

  it('shows only the one on the TV with Alternate off', () => {
    const state = posterTvState([
      p(1),
      p(2, { onTv: true }),
      p(3, { alternate: true }),
    ]);
    expect(state.showing?.id).toBe(2);
    expect(state.rotation).toEqual([]);
  });

  it('takes turns with the other Alternate posters that have pictures', () => {
    const state = posterTvState([
      p(1, { alternate: true }),
      p(2, { onTv: true, alternate: true }),
      p(3),
      p(4, { alternate: true, items: [] }),
    ]);
    expect(state.showing?.id).toBe(2);
    expect(state.rotation.map((r) => r.id)).toEqual([1, 2]);
  });
});

describe('PosterService', () => {
  const me = 'auth0|me';
  let posters: Poster[];
  let repo: Record<string, jest.Mock>;
  let s3: Record<string, jest.Mock>;
  let events: { notifyUser: jest.Mock };
  let service: PosterService;

  const item = (id: string): PosterItem => ({
    id,
    kind: 'image',
    url: `https://bucket/posters/${id}.jpg`,
  });
  const poster = (id: number, items: PosterItem[] = []): Poster =>
    ({
      id,
      userId: me,
      name: `Poster ${id}`,
      items,
      currentItemId: items[0]?.id ?? null,
      secondsPerPicture: 10,
      alternate: false,
      loop: true,
      onTv: false,
    }) as Poster;
  const file = (mimetype: string) => ({ mimetype }) as Express.Multer.File;

  beforeEach(() => {
    posters = [];
    repo = {
      findAllByUser: jest.fn(() => Promise.resolve(posters)),
      findMine: jest.fn((_user: string, id: number) =>
        Promise.resolve(posters.find((p) => p.id === id) ?? null),
      ),
      create: jest.fn((userId: string, name: string) =>
        Promise.resolve({ ...poster(9), userId, name }),
      ),
      save: jest.fn((p: Poster) => Promise.resolve(p)),
      takeOthersOffTv: jest.fn(() => Promise.resolve()),
      remove: jest.fn(() => Promise.resolve()),
    };
    s3 = {
      uploadPublic: jest.fn(() =>
        Promise.resolve('https://bucket/posters/new.jpg'),
      ),
      keyFor: jest.fn((url: string) => url.replace('https://bucket/', '')),
      deleteObjects: jest.fn(() => Promise.resolve()),
    };
    events = { notifyUser: jest.fn() };
    service = new PosterService(repo as never, s3 as never, events as never);
  });

  it('lists yours with the limits', async () => {
    posters = [poster(1)];
    await expect(service.listMine(me)).resolves.toMatchObject({
      posters: [{ id: 1, name: 'Poster 1' }],
      max: MAX_POSTERS_PER_USER,
      maxItems: MAX_POSTER_ITEMS,
    });
  });

  it('makes a poster, named or not', async () => {
    posters = [poster(1)];
    await expect(service.create(me, {})).resolves.toMatchObject({
      name: 'Poster 2',
    });
    await expect(service.create(me, { name: ' Menu ' })).resolves.toMatchObject(
      {
        name: 'Menu',
      },
    );
    await expect(service.create(me, { name: '' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('stops at the most posters', async () => {
    posters = Array.from({ length: MAX_POSTERS_PER_USER }, (_, i) =>
      poster(i + 1),
    );
    await expect(service.create(me, {})).rejects.toThrow(ConflictException);
  });

  it('finds only your own', async () => {
    await expect(service.update(me, 5, { loop: false })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('reorders, and deletes the files of pictures taken off', async () => {
    posters = [poster(1, [item('a'), item('b'), item('c')])];
    const saved = await service.update(me, 1, { itemIds: ['c', 'b'] });
    expect(saved.items.map((i) => i.id)).toEqual(['c', 'b']);
    // "a" was showing: the first left shows instead.
    expect(saved.currentItemId).toBe('c');
    expect(s3.deleteObjects).toHaveBeenCalledWith(['posters/a.jpg']);
  });

  it('won’t take a picture that isn’t on it', async () => {
    posters = [poster(1, [item('a')])];
    await expect(
      service.update(me, 1, { itemIds: ['a', 'z'] }),
    ).rejects.toThrow(BadRequestException);
    await expect(service.update(me, 1, { currentItemId: 'z' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('puts one on the TV and takes the others off', async () => {
    posters = [poster(1)];
    await expect(service.update(me, 1, { onTv: true })).resolves.toMatchObject({
      onTv: true,
    });
    expect(repo.takeOthersOffTv).toHaveBeenCalledWith(me, 1);
  });

  it('saves its settings', async () => {
    posters = [poster(1)];
    await expect(
      service.update(me, 1, {
        name: 'Happy hour',
        secondsPerPicture: 30,
        alternate: true,
      }),
    ).resolves.toMatchObject({
      name: 'Happy hour',
      secondsPerPicture: 30,
      alternate: true,
    });
  });

  it('adds a picture, showing the first one added', async () => {
    posters = [poster(1)];
    const saved = await service.addItem(me, 1, file('image/png'));
    expect(s3.uploadPublic).toHaveBeenCalledWith(expect.anything(), 'posters');
    expect(saved.items).toHaveLength(1);
    expect(saved.items[0]).toMatchObject({
      kind: 'image',
      url: 'https://bucket/posters/new.jpg',
    });
    expect(saved.currentItemId).toBe(saved.items[0].id);
  });

  it('turns away files that aren’t pictures, and a full poster', async () => {
    posters = [
      poster(1),
      poster(
        2,
        Array.from({ length: MAX_POSTER_ITEMS }, (_, i) => item(`${i}`)),
      ),
    ];
    await expect(service.addItem(me, 1, file('text/plain'))).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.addItem(me, 1, undefined)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.addItem(me, 2, file('image/png'))).rejects.toThrow(
      ConflictException,
    );
    expect(s3.uploadPublic).not.toHaveBeenCalled();
  });

  it('deletes a poster with its files', async () => {
    posters = [poster(1, [item('a')])];
    await service.remove(me, 1);
    expect(repo.remove).toHaveBeenCalled();
    expect(s3.deleteObjects).toHaveBeenCalledWith(['posters/a.jpg']);
  });

  it('says what the TV shows', async () => {
    posters = [
      { ...poster(1, [item('a')]), onTv: true, alternate: true },
      { ...poster(2, [item('b')]), alternate: true },
      poster(3, [item('c')]),
    ];
    const state = await service.tvState(me);
    expect(state.poster).toMatchObject({ id: 1, onTv: true });
    expect(state.rotation.map((r) => r.id)).toEqual([1, 2]);
    expect(typeof state.at).toBe('number');
  });

  it('sends the TV the new state after each change', async () => {
    posters = [poster(1, [item('a')])];
    await service.update(me, 1, { onTv: true });
    const [user, event, state] = events.notifyUser.mock.lastCall as [
      string,
      string,
      PosterTvDto,
    ];
    expect([user, event]).toEqual([me, POSTER_TV_EVENT]);
    expect(state.poster).toMatchObject({ id: 1, onTv: true });
    await service.addItem(me, 1, file('image/png'));
    await service.remove(me, 1);
    expect(events.notifyUser).toHaveBeenCalledTimes(3);
  });

  it('saves the change even when the TV can’t be told', async () => {
    posters = [poster(1)];
    events.notifyUser.mockImplementation(() => {
      throw new Error('socket down');
    });
    await expect(service.update(me, 1, { loop: false })).resolves.toMatchObject(
      { loop: false },
    );
  });
});
