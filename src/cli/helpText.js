import chalk from 'chalk';

const VERSION = '0.1.0';

/**
 * Command reference grouped by purpose, used both by `hpm help` and as a
 * "beforeAll" banner prepended to commander's own `-h`/`--help` output —
 * so both entry points into help feel like the same product instead of
 * one being a plain list and the other a maintained cheat-sheet.
 */
const GROUPS = [
  {
    title: 'Project setup',
    commands: [
      ['hpm init [-y]', 'create a package.json (interactive, or --yes for defaults)'],
      ['hpm clean', 'wipe node_modules + lockfile and reinstall from scratch'],
    ],
  },
  {
    title: 'Dependencies',
    commands: [
      ['hpm install [i]', 'install everything from package.json / hpm-lock.yaml'],
      ['hpm add <pkg...>', 'add dependencies (-D dev, -O optional, -E exact)'],
      ['hpm remove <pkg...> [rm]', 'remove dependencies'],
      ['hpm update [up]', 'resolve dependency ranges to their newest versions'],
      ['hpm outdated', 'show current vs. wanted vs. latest versions'],
    ],
  },
  {
    title: 'Running code',
    commands: [
      ['hpm run <script>', 'run a package.json script'],
      ['hpm exec <cmd>', 'run a command with node_modules/.bin on PATH'],
    ],
  },
  {
    title: 'Discovering & inspecting packages',
    commands: [
      ['hpm search <term>', 'search the registry for packages'],
      ['hpm view <pkg> [field]', 'show registry metadata, optionally one field'],
      ['hpm info <pkg>', 'alias of view with no field'],
      ['hpm why <pkg>', 'explain why a package is installed + store sharing'],
      ['hpm list [ls]', 'print the resolved dependency tree'],
      ['hpm licenses', 'summarize the licenses of every installed package'],
      ['hpm audit', 'check dependencies against the npm security advisory database'],
    ],
  },
  {
    title: 'Store, cache & config',
    commands: [
      ['hpm store path/status/usage/prune', 'manage the global content-addressable store'],
      ['hpm cache clean', 'clear the metadata cache'],
      ['hpm config get/set', 'read/write ~/.hpmrc'],
    ],
  },
  {
    title: 'Diagnostics & management',
    commands: [
      ['hpm doctor', 'diagnose your environment'],
      ['hpm manage', 'interactive menu for common tasks'],
      ['hpm version', 'detailed version/environment info'],
      ['hpm completion [bash|zsh]', 'print a shell completion script'],
      ['hpm node list/install/use/current', 'manage Node.js versions (nvm/n-style)'],
    ],
  },
];

function formatGroups() {
  const lines = [];
  const nameWidth = Math.max(...GROUPS.flatMap((g) => g.commands.map(([name]) => name.length)));
  for (const group of GROUPS) {
    lines.push('');
    lines.push(chalk.bold.underline(group.title));
    for (const [name, desc] of group.commands) {
      lines.push(`  ${chalk.cyan(name.padEnd(nameWidth))}  ${chalk.gray(desc)}`);
    }
  }
  return lines.join('\n');
}

export function bannerText() {
  return [
    '',
    chalk.bold.cyan(`hpm ${chalk.gray(`v${VERSION}`)}`) + chalk.gray('  — npm UX, pnpm/Yarn-inspired internals'),
    chalk.gray('One physical copy of every package version, shared across every project on this machine.'),
  ].join('\n');
}

export function fullHelpText() {
  return [
    bannerText(),
    formatGroups(),
    '',
    chalk.gray('Global flags:  --verbose  --silent  -v/-V/--version  -h/--help'),
    chalk.gray('Run `hpm <command> --help` for options on any specific command.'),
    '',
  ].join('\n');
}

export { VERSION };
