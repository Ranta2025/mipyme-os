import { AsyncLocalStorage } from 'node:async_hooks';

/** Per-request data shared by the middleware, the controllers and the filter. */
export interface RequestContext {
  readonly requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Runs the rest of the request inside the context, so any code called later in
 * the same async chain (services, adapters, the exception filter) can read it
 * without threading an extra parameter through every signature.
 */
export function runWithRequestContext<T>(context: RequestContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}
