import { describe, expect, it } from 'vitest';
import { AppController } from './app.controller';

describe('AppController', () => {
  it('returns the API placeholder payload', () => {
    const controller = new AppController();

    expect(controller.getPlaceholder()).toEqual({
      app: 'MiPyME OS API',
      status: 'ok',
    });
  });
});
