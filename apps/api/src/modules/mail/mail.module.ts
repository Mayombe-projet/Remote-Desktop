import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../../config/env';
import { MAILER, SmtpMailer } from './mailer';

@Global()
@Module({
  providers: [{ provide: MAILER, inject: [ENV], useFactory: (env: Env) => new SmtpMailer(env) }],
  exports: [MAILER],
})
export class MailModule {}
