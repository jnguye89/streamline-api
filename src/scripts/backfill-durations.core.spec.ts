import { backfillDurations, parseArgs } from './backfill-durations.core';

describe('backfillDurations', () => {
  const videos = [
    { id: 1, videoPath: 'o/1.mov', processedPath: 'p/1.mp4' },
    { id: 2, videoPath: 'o/2.mov', processedPath: null },
    { id: 3, videoPath: 'o/3.mov' },
  ];
  const lengths: Record<string, number | null> = {
    'signed:p/1.mp4': 61.5,
    'signed:o/2.mov': 3600,
    'signed:o/3.mov': null,
  };

  const run = (dryRun: boolean) => {
    const save = jest.fn(() => Promise.resolve());
    const probe = jest.fn((url: string) => Promise.resolve(lengths[url]));
    const result = backfillDurations({
      dryRun,
      concurrency: 2,
      findMissing: () => Promise.resolve(videos),
      sign: (key) => Promise.resolve(`signed:${key}`),
      probe,
      save,
      log: () => {},
    });
    return { result, save, probe };
  };

  it('saves each length it can read, from the file that plays', async () => {
    const { result, save, probe } = run(false);
    await expect(result).resolves.toEqual({
      checked: 3,
      saved: 2,
      failed: [3],
    });
    expect(probe).toHaveBeenCalledWith('signed:p/1.mp4');
    expect(save).toHaveBeenCalledWith(1, 61.5);
    expect(save).toHaveBeenCalledWith(2, 3600);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('saves nothing on a dry run', async () => {
    const { result, save } = run(true);
    await expect(result).resolves.toMatchObject({ saved: 2 });
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps going past a file that can’t be read', async () => {
    const save = jest.fn(() => Promise.resolve());
    const result = await backfillDurations({
      dryRun: false,
      concurrency: 1,
      findMissing: () => Promise.resolve(videos.slice(0, 2)),
      sign: (key) => Promise.resolve(key),
      probe: (url) =>
        url === 'p/1.mp4'
          ? Promise.reject(new Error('403 Forbidden'))
          : Promise.resolve(10),
      save,
      log: () => {},
    });
    expect(result).toEqual({ checked: 2, saved: 1, failed: [1] });
    expect(save).toHaveBeenCalledWith(2, 10);
  });
});

describe('parseArgs', () => {
  it('reads the options', () => {
    expect(parseArgs([])).toEqual({ dryRun: false, concurrency: 4 });
    expect(
      parseArgs(['--dry-run', '--limit', '10', '--concurrency', '99']),
    ).toEqual({ dryRun: true, limit: 10, concurrency: 16 });
  });

  it.each([['--limit'], ['--limit', '0'], ['--fast']])(
    'refuses %p',
    (...args) => {
      expect(() => parseArgs(args)).toThrow();
    },
  );
});
