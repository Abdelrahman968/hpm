import { log } from '../utils/log.js';

/**
 * `hpm completion [bash|zsh]` — prints a shell completion script to
 * stdout, meant to be eval'd:
 *
 *   echo 'eval "$(hpm completion)"' >> ~/.bashrc
 *
 * Generated from the actual list of top-level commands kept here rather
 * than left to drift; zsh loads the same bash-style completion via
 * `bashcompinit` rather than needing a separate implementation.
 */
const COMMANDS = [
  'init', 'install', 'i', 'add', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade',
  'outdated', 'list', 'ls', 'run', 'exec', 'why', 'view', 'info', 'search', 'licenses',
  'audit', 'clean', 'manage', 'version', 'store', 'cache', 'config', 'doctor', 'help',
  'completion',
];

const GLOBAL_FLAGS = ['--verbose', '--silent', '--version', '-v', '--help', '-h'];

function bashScript() {
  const commandList = COMMANDS.join(' ');
  return `# hpm bash completion
# Install: echo 'eval "$(hpm completion bash)"' >> ~/.bashrc
_hpm_completions() {
  local cur prev
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"

  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "${commandList} ${GLOBAL_FLAGS.join(' ')}" -- "$cur") )
    return 0
  fi

  case "$prev" in
    run)
      if [ -f package.json ]; then
        local scripts
        scripts=$(node -e "try{console.log(Object.keys(require('./package.json').scripts||{}).join(' '))}catch(e){}" 2>/dev/null)
        COMPREPLY=( $(compgen -W "$scripts" -- "$cur") )
      fi
      return 0
      ;;
    store)
      COMPREPLY=( $(compgen -W "path status usage prune" -- "$cur") )
      return 0
      ;;
    cache)
      COMPREPLY=( $(compgen -W "clean" -- "$cur") )
      return 0
      ;;
    config)
      COMPREPLY=( $(compgen -W "get set" -- "$cur") )
      return 0
      ;;
  esac

  COMPREPLY=( $(compgen -W "${GLOBAL_FLAGS.join(' ')}" -- "$cur") )
}
complete -F _hpm_completions hpm
`;
}

function zshScript() {
  return `# hpm zsh completion
# Install: echo 'eval "$(hpm completion zsh)"' >> ~/.zshrc
autoload -U +X bashcompinit && bashcompinit
${bashScript()}`;
}

export async function cmdCompletion(shell) {
  const target = shell || detectShell();
  if (target === 'zsh') {
    log.raw(zshScript());
  } else if (target === 'bash') {
    log.raw(bashScript());
  } else {
    log.error(`Unsupported shell "${target}". Supported: bash, zsh.`);
    log.dim('Usage: hpm completion [bash|zsh]');
    process.exitCode = 1;
  }
}

function detectShell() {
  const shellPath = process.env.SHELL || '';
  if (shellPath.includes('zsh')) return 'zsh';
  return 'bash';
}
