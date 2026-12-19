// A loader that only blinks is worse than none. It waits a moment before it shows, and once it
// shows, the work it stands for lasts long enough to read it.
export const loaderDelay = 150;
export const loaderHold = 400;

export function steady<A extends unknown[], T>(work: (...args: A) => Promise<T>) {
  return async (...args: A) => {
    const start = Date.now();
    try {
      return await work(...args);
    } finally {
      const shown = Date.now() - start - loaderDelay;
      if (shown >= 0 && shown < loaderHold)
        await new Promise((resolve) => setTimeout(resolve, loaderHold - shown));
    }
  };
}
