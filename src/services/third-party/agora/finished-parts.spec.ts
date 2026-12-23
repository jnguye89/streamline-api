import { finishedParts } from './recording-files';

const now = Date.UTC(2026, 11, 1, 12);
const ago = (minutes: number) => new Date(now - minutes * 60_000);
const key = (n: number) => `videos/original/${'b'.repeat(32)}_host-1_${n}.mp4`;
const part = (n: number, minutes: number) => ({
  key: key(n),
  modified: ago(minutes),
});

describe('finishedParts', () => {
  it('returns every part in order, past ten of them', () => {
    const parts = Array.from({ length: 11 }, (_, n) => part(n, 2)).reverse();
    expect(finishedParts(parts, ago(5), [], now)).toEqual(
      Array.from({ length: 11 }, (_, n) => key(n)),
    );
  });

  it('waits for the last part of a long recording', () => {
    const first = part(0, 60);
    expect(finishedParts([first], ago(3), [], now)).toBeNull();
    expect(finishedParts([first, part(1, 0.5)], ago(3), [], now)).toBeNull();
    expect(finishedParts([first, part(1, 1.5)], ago(3), [], now)).toHaveLength(
      2,
    );
  });

  it('waits while a part is missing in between', () => {
    expect(
      finishedParts([part(0, 60), part(2, 2)], ago(5), [], now),
    ).toBeNull();
  });

  it('takes one that stopped by itself, after a while', () => {
    expect(finishedParts([part(0, 20)], ago(9), [], now)).toBeNull();
    expect(finishedParts([part(0, 20)], ago(11), [], now)).toEqual([key(0)]);
  });

  it('goes by what Agora says it uploaded', () => {
    const files = [part(0, 0)];
    expect(finishedParts(files, ago(0), [key(0)], now)).toEqual([key(0)]);
    expect(finishedParts(files, ago(0), [key(0), key(1)], now)).toBeNull();
  });

  it('ignores the streaming copy', () => {
    const hls = { key: `videos/original/${'b'.repeat(32)}_host-1.m3u8` };
    expect(finishedParts([hls], ago(60), [], now)).toBeNull();
  });
});
