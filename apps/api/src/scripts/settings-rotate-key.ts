import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { SettingsService } from '../modules/settings/index.js';

function parseRotateArgs(argv: readonly string[]): {
  readonly reason?: string;
  readonly force: boolean;
} {
  let reason: string | undefined;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--force') {
      force = true;
    } else if (arg === '--reason' && argv[i + 1]) {
      reason = argv[i + 1];
      i++;
    } else if (arg.startsWith('--reason=')) {
      reason = arg.slice('--reason='.length);
    }
  }
  return { ...(reason !== undefined ? { reason } : {}), force };
}

async function run(): Promise<void> {
  const args = parseRotateArgs(process.argv.slice(2));
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const settingsService = app.get(SettingsService);
    const result = await settingsService.rotateEncryptionKeys({
      actorUserId: 'cli:settings:rotate-key',
      ...(args.reason !== undefined ? { reason: args.reason } : {}),
      force: args.force,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await app.close();
  }
}

run().catch((err: unknown) => {
  process.stderr.write(
    `settings:rotate-key failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
