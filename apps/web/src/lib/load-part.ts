import { lazyRouteComponent } from "@tanstack/react-router";
import { ChunkUnreachableError, isChunkLoadError } from "./chunk-error";
import { askAgainForStyles, isServerThere } from "./server-there";

/**
 * Code that loads on demand, fit to be asked for again after it failed. Nothing asks by itself:
 * every opening is one try.
 */
export function loadAgain<T>(load: () => Promise<T>): () => Promise<T> {
  let hasFailed = false;
  return async () => {
    try {
      // Without this it would come up without its looks: a stylesheet is only asked for once.
      if (hasFailed) await askAgainForStyles();
      const loaded = await load();
      hasFailed = false;
      return loaded;
    } catch (error) {
      hasFailed = true;
      throw error;
    }
  };
}

/**
 * The router's `lazyRouteComponent`, for when the server is gone. The router answers code that is
 * missing by reloading the app once, which is right after an update, and without a server would
 * leave the person on the browser's own error page. So then it hears of another error.
 */
export const lazyPage: typeof lazyRouteComponent = (load, name) => {
  const ask = loadAgain(load);
  return lazyRouteComponent(async () => {
    try {
      return await ask();
    } catch (error) {
      if (isChunkLoadError(error) && !(await isServerThere())) throw new ChunkUnreachableError();
      throw error;
    }
  }, name);
};
