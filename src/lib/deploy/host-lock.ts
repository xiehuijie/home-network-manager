/**
 * 按主机 ID（hostId）维度的进程内并发互斥锁。
 * 防止同一台主机在同一时刻并发执行多个配置下发或系统维护任务（如同时跑 apt / systemctl），
 * 避免锁冲突或配置文件互相覆盖。
 */

const hostLockChains = new Map<string, Promise<void>>();

export async function withHostDeployLock<T>(hostId: string, fn: () => Promise<T>): Promise<T> {
  const prev = hostLockChains.get(hostId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  hostLockChains.set(hostId, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (hostLockChains.get(hostId) === chained) {
      hostLockChains.delete(hostId);
    }
  }
}

export function isHostDeployLocked(hostId: string): boolean {
  return hostLockChains.has(hostId);
}
