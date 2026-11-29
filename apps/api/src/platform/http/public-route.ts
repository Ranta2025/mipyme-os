import { SetMetadata } from '@nestjs/common';

/**
 * Marks a route as reachable without a session (S5).
 *
 * The global session guard closes every route by default and only these marks
 * open one: health, setup status, setup and login. Marking is a decision someone
 * writes next to the handler, so a new endpoint cannot be public by accident.
 */
export const PUBLIC_ROUTE_KEY = 'api:public-route';

export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_ROUTE_KEY, true);
