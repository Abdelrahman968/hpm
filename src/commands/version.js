import { loadConfig } from '../config/config.js';
import { Store } from '../store/store.js';
import { box } from '../utils/log.js';
import { VERSION } from '../cli/helpText.js';
import chalk from 'chalk';

export async function cmdVersion() {
  const config = await loadConfig();
  const store = new Store({ storeDir: config.storeDir(), locksDir: config.locksDir() });
  await store.init();
  const { packages } = await store.usage();

  box({
    title: `hpm v${VERSION}`,
    lines: [
      `${chalk.gray('Node.js:')}       ${process.version}`,
      `${chalk.gray('Platform:')}      ${process.platform} (${process.arch})`,
      `${chalk.gray('Registry:')}      ${config.registry()}`,
      `${chalk.gray('Store:')}         ${config.storeDir()}`,
      `${chalk.gray('Cached pkgs:')}   ${packages}`,
    ],
    color: 'cyan',
  });
}
