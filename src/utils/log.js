import chalk from 'chalk';

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, verbose: 4 };
let currentLevel = LEVELS.info;

export function setLogLevel(level) {
  currentLevel = LEVELS[level] ?? LEVELS.info;
}

function ts() {
  return new Date().toISOString().split('T')[1].split('.')[0];
}

export const log = {
  error(msg) {
    if (currentLevel >= LEVELS.error) console.error(chalk.red('✖'), msg);
  },
  warn(msg) {
    if (currentLevel >= LEVELS.warn) console.error(chalk.yellow('⚠'), msg);
  },
  info(msg) {
    if (currentLevel >= LEVELS.info) console.log(msg);
  },
  success(msg) {
    if (currentLevel >= LEVELS.info) console.log(chalk.green('✔'), msg);
  },
  step(msg) {
    if (currentLevel >= LEVELS.info) console.log(chalk.cyan('→'), msg);
  },
  offline(msg) {
    if (currentLevel >= LEVELS.info) console.log(chalk.magenta('📡'), chalk.magenta(msg));
  },
  verbose(msg) {
    if (currentLevel >= LEVELS.verbose) console.log(chalk.gray(`[${ts()}]`), chalk.gray(msg));
  },
  dim(msg) {
    if (currentLevel >= LEVELS.info) console.log(chalk.gray(msg));
  },
  raw(msg) {
    console.log(msg);
  },
  blank() {
    if (currentLevel >= LEVELS.info) console.log();
  },
};

/**
 * Draw a bordered box in the terminal — used for the install summary and
 * the init preview, so the most important information at the end of a
 * command isn't just another line lost in a scroll of log output.
 */
export function box({ title, lines = [], color = 'cyan' } = {}) {
  if (currentLevel < LEVELS.info) return;
  const colorFn = chalk[color] || chalk.cyan;
  const width = Math.max(
    title ? title.length : 0,
    ...lines.map((l) => stripAnsiLength(l)),
    20
  );
  const top = `┌─${'─'.repeat(width)}─┐`;
  const bottom = `└─${'─'.repeat(width)}─┘`;
  console.log(colorFn(top));
  if (title) {
    console.log(colorFn('│ ') + chalk.bold(title.padEnd(width)) + colorFn(' │'));
    console.log(colorFn(`├─${'─'.repeat(width)}─┤`));
  }
  for (const line of lines) {
    const pad = width - stripAnsiLength(line);
    console.log(colorFn('│ ') + line + ' '.repeat(Math.max(pad, 0)) + colorFn(' │'));
  }
  console.log(colorFn(bottom));
}

function stripAnsiLength(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, '').length;
}

/** Small banner shown once at the top of interactive commands like `init`. */
export function banner(text) {
  if (currentLevel < LEVELS.info) return;
  console.log();
  console.log(chalk.bold.cyan(text));
  console.log(chalk.gray('─'.repeat(text.length)));
}

export function isVerbose() {
  return currentLevel >= LEVELS.verbose;
}

export function isSilent() {
  return currentLevel <= LEVELS.silent;
}

/**
 * Produce a human-readable, actionable error block instead of a raw stack trace.
 */
export function printFriendlyError({ title, reason, causes = [], suggestions = [] }) {
  console.error();
  console.error(chalk.red.bold(`✖ ${title}`));
  if (reason) {
    console.error();
    console.error(chalk.bold('Reason:'));
    console.error(`  ${reason}`);
  }
  if (causes.length) {
    console.error();
    console.error(chalk.bold('Possible causes:'));
    for (const c of causes) console.error(`  - ${c}`);
  }
  if (suggestions.length) {
    console.error();
    console.error(chalk.bold('Try:'));
    for (const s of suggestions) console.error(`  ${chalk.cyan(s)}`);
  }
  console.error();
}
