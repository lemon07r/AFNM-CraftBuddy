import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DifferentialCorpus } from './differentialCorpus';

let corpus: DifferentialCorpus | undefined;

export function loadTransitionCorpus(): DifferentialCorpus {
  return (corpus ??= JSON.parse(
    readFileSync(join(__dirname, 'transition_corpus.json'), 'utf8'),
  ) as DifferentialCorpus);
}
