/** Run mechanics parity in one Jest process; use --serial or --filter <name>. */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const SUITES = [
  'transitionCorpus',
  'skills',
  'gameAccuracy',
  'harmony',
  'outcome',
  'overcrit',
  'companions',
  'resourceInterceptors',
  'runtimeParity',
  'buffMechanics078',
  'runtime0717',
  'mechanics0719',
  'mechanics0721',
  'mechanics0723',
  'returningCycle',
  'harmonyBuffs',
  'survivabilityFloor',
];

const argv = process.argv.slice(2);
function option(name: string): string | undefined {
  const index = argv.indexOf(name);
  return index < 0 ? undefined : argv[index + 1];
}

const filter = option('--filter');
const timeoutSeconds = Number(option('--timeout') ?? 120);
if (
  !Number.isFinite(timeoutSeconds) ||
  timeoutSeconds <= 0 ||
  (argv.includes('--filter') && (!filter || filter.startsWith('--'))) ||
  (argv.includes('--timeout') && !option('--timeout'))
) {
  console.error(
    'Usage: optimizer:parity [--serial] [--filter name] [--timeout seconds]',
  );
  process.exit(2);
}

const suites = SUITES.filter((suite) => !filter || suite.includes(filter));
if (!suites.length) {
  console.error('No suites matched the given options.');
  process.exit(2);
}

const child = spawn(
  'bun',
  [
    'run',
    'jest',
    '--silent',
    ...(argv.includes('--serial') ? ['--runInBand'] : []),
    '--runTestsByPath',
    ...suites.map((suite) => `src/__tests__/${suite}.test.ts`),
  ],
  { cwd: resolve(__dirname, '../..'), stdio: 'inherit' },
);

const deadline = setTimeout(() => {
  console.error(`Jest parity run exceeded ${timeoutSeconds}s.`);
  child.kill('SIGTERM');
}, timeoutSeconds * 1000);
child.on('error', (error) => console.error(error));
child.on('close', (code) => {
  clearTimeout(deadline);
  process.exitCode = code ?? 1;
});
