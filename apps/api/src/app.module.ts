import { Module } from '@nestjs/common';
import { AppController } from './app.controller';

/**
 * Composition root. Modules are registered here as their phase arrives.
 */
@Module({
  controllers: [AppController],
})
export class AppModule {}
