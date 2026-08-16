import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import chalk from 'chalk';

let rl;
let closed = true;

/**
 * Lazily creates (or recreates) the shared readline interface. We
 * recreate rather than reuse-forever because the underlying stream can
 * end and auto-close the interface (piped/non-interactive stdin, or a
 * long-running action between two prompts on some platforms) — after
 * that, any further `question()` call throws ERR_USE_AFTER_CLOSE. Since
 * commands like `hpm manage` prompt in a loop interleaved with real work
 * (installs, network calls) between questions, we can't assume the first
 * interface we created is still usable by the time the next prompt runs.
 */
function getRl() {
  if (!rl || closed) {
    rl = readline.createInterface({ input: stdin, output: stdout });
    closed = false;
    rl.once('close', () => {
      closed = true;
    });
  }
  return rl;
}

export async function closePrompt() {
  if (rl && !closed) {
    rl.close();
  }
  closed = true;
  rl = undefined;
}

/** Free-text prompt with an optional default shown in parentheses. */
export async function ask(question, defaultValue = '') {
  const suffix = defaultValue ? chalk.gray(` (${defaultValue})`) : '';
  const answer = await getRl().question(`${chalk.cyan('?')} ${question}${suffix}: `);
  const trimmed = answer.trim();
  return trimmed === '' ? defaultValue : trimmed;
}

/** Yes/no prompt. */
export async function confirm(question, defaultYes = true) {
  const suffix = defaultYes ? chalk.gray(' (Y/n)') : chalk.gray(' (y/N)');
  const answer = (await getRl().question(`${chalk.cyan('?')} ${question}${suffix}: `)).trim().toLowerCase();
  if (answer === '') return defaultYes;
  return answer === 'y' || answer === 'yes';
}

/**
 * Numbered single-choice prompt: prints each option with an index, accepts
 * either the number or (case-insensitively) the option text itself, and
 * re-prompts on invalid input rather than silently falling back.
 */
export async function choose(question, options, defaultIndex = 0) {
  console.log(`${chalk.cyan('?')} ${question}`);
  options.forEach((opt, i) => {
    const marker = i === defaultIndex ? chalk.green('❯') : ' ';
    console.log(`  ${marker} ${chalk.bold(String(i + 1))}) ${opt}`);
  });
  while (true) {
    const raw = (await getRl().question(chalk.gray(`  Enter a number (default: ${defaultIndex + 1}): `))).trim();
    if (raw === '') return options[defaultIndex];
    const asNum = Number(raw);
    if (Number.isInteger(asNum) && asNum >= 1 && asNum <= options.length) {
      return options[asNum - 1];
    }
    const match = options.find((o) => o.toLowerCase() === raw.toLowerCase());
    if (match) return match;
    console.log(chalk.yellow(`  Please enter a number between 1 and ${options.length}.`));
  }
}
