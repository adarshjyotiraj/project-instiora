import { Types } from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { createDashboardCache } from './cache.js';

const attendance = {
  overall: { regular: { attended: 3, missed: 1 }, extra: { attended: 1, missed: 0 } },
  batches: {},
};
const scope = { instituteId: new Types.ObjectId(), termId: new Types.ObjectId() };

function redisFixture() {
  let seconds = 0;
  const entries = new Map<string, { value: string; expiresAt: number }>();
  const get = vi.fn(async (key: string) => {
    const entry = entries.get(key);
    return entry && seconds < entry.expiresAt ? entry.value : null;
  });
  const set = vi.fn(async (key: string, value: string, _expiry: 'EX', ttl: number) => {
    entries.set(key, { value, expiresAt: seconds + ttl });
    return 'OK';
  });
  return { get, set, advance: (elapsed: number) => { seconds += elapsed; } };
}

describe('admin attendance dashboard cache', () => {
  it('reuses a snapshot across instances until the Redis expiry, then reloads it', async () => {
    const redis = redisFixture();
    const firstInstance = createDashboardCache(redis);
    const secondInstance = createDashboardCache(redis);
    const load = vi.fn(async () => attendance);

    await expect(firstInstance.attendance(scope, load)).resolves.toEqual(attendance);
    await expect(secondInstance.attendance(scope, load)).resolves.toEqual(attendance);
    expect(load).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(expect.any(String), JSON.stringify(attendance), 'EX', 30);

    redis.advance(30);
    await expect(secondInstance.attendance(scope, load)).resolves.toEqual(attendance);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('isolates aggregates by institute and term and keys them by canonical IDs', async () => {
    const redis = redisFixture();
    const cache = createDashboardCache(redis);
    const load = vi.fn(async () => attendance);
    await cache.attendance(scope, load);
    await cache.attendance({ instituteId: new Types.ObjectId(), termId: scope.termId }, load);
    await cache.attendance({ instituteId: scope.instituteId, termId: new Types.ObjectId() }, load);
    await cache.attendance({
      instituteId: new Types.ObjectId(scope.instituteId.toHexString().toUpperCase()),
      termId: new Types.ObjectId(scope.termId.toHexString().toUpperCase()),
    }, load);

    expect(load).toHaveBeenCalledTimes(3);
    expect(new Set(redis.set.mock.calls.map(([key]) => key)).size).toBe(3);
  });

  it('reloads malformed cache entries and falls back to Mongo when Redis fails', async () => {
    const redis = redisFixture();
    const reportFailure = vi.fn();
    const cache = createDashboardCache(redis, reportFailure);
    const load = vi.fn(async () => attendance);

    redis.get.mockResolvedValueOnce('{');
    await expect(cache.attendance(scope, load)).resolves.toEqual(attendance);
    redis.get.mockResolvedValueOnce(JSON.stringify({ ...attendance, overall: { regular: { attended: -2, missed: 1 } } }));
    await expect(cache.attendance(scope, load)).resolves.toEqual(attendance);
    redis.get.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(cache.attendance(scope, load)).resolves.toEqual(attendance);
    redis.get.mockResolvedValueOnce(null);
    redis.set.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(cache.attendance(scope, load)).resolves.toEqual(attendance);

    expect(load).toHaveBeenCalledTimes(4);
    expect(reportFailure).toHaveBeenCalledWith('read');
    expect(reportFailure).toHaveBeenCalledWith('write');
  });

  it('lets database errors propagate and leaves the cache empty for the next request', async () => {
    const redis = redisFixture();
    const cache = createDashboardCache(redis);
    const load = vi.fn(async () => attendance).mockRejectedValueOnce(new Error('Mongo unavailable'));

    await expect(cache.attendance(scope, load)).rejects.toThrow('Mongo unavailable');
    expect(redis.set).not.toHaveBeenCalled();
    await expect(cache.attendance(scope, load)).resolves.toEqual(attendance);
  });
});
