import { PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_ROUTE_KEY } from '../../../platform/http/public-route';
import { createApplication } from '../../../bootstrap';
import { testConfig } from '../../../platform/testing/app-harness.test-support';
import { PERMISSION_ROUTE_KEY, type RouteDeclaration } from './permission-route';

/**
 * Closed-by-default over every route the API registers (S12).
 *
 * The guard refuses a private route that declares nothing, so the only way an
 * endpoint can be reachable is `@Public()` or `@AnySignedIn()`/
 * `@RequirePermission(...)`. This test walks the controllers the container
 * actually registered — not a hand-written list — and fails for a route that
 * declares none of them. It also pins the complete set of public routes: adding
 * a route to it is a decision, not an accident, and every user-management route
 * must ask for the capability the S11 table names.
 *
 * No database is needed: only the container and the metadata are read.
 */

interface RouteInfo {
  readonly controller: string;
  readonly handler: string;
  readonly path: string;
  readonly isPublic: boolean;
  readonly declaration: RouteDeclaration | undefined;
}

let close: (() => Promise<void>) | undefined;
let routes: readonly RouteInfo[] = [];

function metadata<T>(key: string, handler: object, controller: object): T | undefined {
  const own = Reflect.getMetadata(key, handler) as T | undefined;
  return own ?? (Reflect.getMetadata(key, controller) as T | undefined);
}

beforeAll(async () => {
  const handle = await createApplication(
    testConfig({ databaseUrl: 'postgres://mipyme:mipyme@127.0.0.1:1/mipyme' }),
  );
  close = async () => await handle.app.close();

  const modules = handle.app.get(ModulesContainer, { strict: false });
  const found: RouteInfo[] = [];
  for (const module of modules.values()) {
    for (const wrapper of module.controllers.values()) {
      const instance = wrapper.instance as object | null;
      if (instance === null) {
        continue;
      }
      const controller = wrapper.metatype;
      if (controller === null) {
        continue;
      }
      const prototype = Object.getPrototypeOf(instance) as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        if (name === 'constructor') {
          continue;
        }
        const handler = prototype[name];
        if (typeof handler !== 'function') {
          continue;
        }
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) {
          continue;
        }
        found.push({
          controller: controller.name,
          handler: name,
          path: String(Reflect.getMetadata(PATH_METADATA, handler)),
          isPublic: metadata<boolean>(PUBLIC_ROUTE_KEY, handler, controller) === true,
          declaration: metadata<RouteDeclaration>(PERMISSION_ROUTE_KEY, handler, controller),
        });
      }
    }
  }
  routes = found;
}, 30_000);

afterAll(async () => {
  await close?.();
});

describe('every registered route declares how it is protected (S12)', () => {
  it('registers routes at all, so the walk cannot pass vacuously', () => {
    expect(routes.length).toBeGreaterThanOrEqual(9);
    expect(routes.map((route) => `${route.controller}.${route.handler}`)).toEqual(
      expect.arrayContaining([
        'UsersController.list',
        'UsersController.create',
        'UsersController.update',
        'UsersController.deactivate',
        'UsersController.reactivate',
        'UsersController.resetPassword',
        'SessionController.changePassword',
      ]),
    );
  });

  it('leaves no route without a public mark or a permission declaration', () => {
    const undeclared = routes
      .filter((route) => !route.isPublic && route.declaration === undefined)
      .map((route) => `${route.controller}.${route.handler}`);

    expect(undeclared).toEqual([]);
  });

  it('keeps the public surface to health, setup status, setup and login', () => {
    const publicRoutes = routes
      .filter((route) => route.isPublic)
      .map((route) => `${route.controller}.${route.handler}`)
      .sort();

    expect(publicRoutes).toEqual([
      'HealthController.getHealth',
      'SessionController.login',
      'SetupController.setup',
      'SetupController.status',
    ]);
  });

  it('asks the S11 capability on every user-management and own-password route', () => {
    const byHandler = new Map(routes.map((route) => [route.handler, route]));
    const expected: Readonly<Record<string, RouteDeclaration>> = {
      list: { kind: 'permission', permission: 'viewUserList' },
      create: { kind: 'permission', permission: 'manageBasicUsers' },
      update: { kind: 'permission', permission: 'manageBasicUsers' },
      deactivate: { kind: 'permission', permission: 'manageBasicUsers' },
      reactivate: { kind: 'permission', permission: 'manageBasicUsers' },
      resetPassword: { kind: 'permission', permission: 'manageBasicUsers' },
      changePassword: { kind: 'any-signed-in' },
      logout: { kind: 'any-signed-in' },
      session: { kind: 'any-signed-in' },
    };

    for (const [handler, declaration] of Object.entries(expected)) {
      expect(byHandler.get(handler)?.declaration, handler).toEqual(declaration);
    }
  });

  it('names the user actions on the paths of the contract', () => {
    const userPaths = routes
      .filter((route) => route.controller === 'UsersController')
      .map((route) => route.path)
      .sort();

    expect(userPaths).toEqual(
      ['/', '/', ':userId', ':userId/deactivate', ':userId/password', ':userId/reactivate'].sort(),
    );
  });
});
