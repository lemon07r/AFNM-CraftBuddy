#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { ROOT, descriptionBody, workshopDescriptionError } = require('./utils');

const WORKSHOP = 'docs/WORKSHOP_DESCRIPTION.md';
const BUN_SCRIPT_RE =
  /\bbun[ \t]+run[ \t]+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([\w:./-]+))/g;

function consistencyErrors(version, changelog, workshopDescription) {
  const errors = [];
  const topHeading = /^##\s+(.+)$/m.exec(changelog)?.[1];
  const changelogVersion =
    /^\[?v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\])?(?=\s|$)/.exec(
      topHeading ?? '',
    )?.[1];
  if (!changelogVersion) {
    errors.push(
      'CHANGELOG.md: first ## heading must start with a release version.',
    );
  } else if (changelogVersion !== version) {
    errors.push(
      `Version mismatch: package.json is ${version}, but top CHANGELOG.md release is ${changelogVersion}.`,
    );
  }
  const descriptionError = workshopDescriptionError(
    descriptionBody(workshopDescription),
  );
  if (descriptionError) errors.push(`${WORKSHOP}: ${descriptionError}`);
  if (workshopDescription.includes('`')) {
    errors.push(`${WORKSHOP}: use Steam BBCode, not backticks.`);
  }
  return errors;
}

function skillErrors(file, text) {
  const header = /^---\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(text);
  if (!header || header.index !== 0) {
    return [`${file}: missing skill frontmatter.`];
  }
  const field = (key) => {
    const value = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm')
      .exec(header[1])?.[1]
      .trim();
    return value?.replace(/^(?:"(.*)"|'(.*)')$/, '$1$2').trim();
  };
  const name = path.basename(path.dirname(file));
  const errors = [];
  if (field('name') !== name) {
    errors.push(`${file}: frontmatter name must be ${name}.`);
  }
  const description = field('description');
  const blockDescription =
    /^description:[ \t]*[|>][+-]?[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]+\S/m;
  if (
    !description ||
    (/^[|>][+-]?$/.test(description) && !blockDescription.test(header[1]))
  ) {
    errors.push(`${file}: frontmatter must have a description.`);
  }
  return errors;
}

function scriptErrors(file, text, scripts) {
  const missing = new Set();
  for (const [, double, single, bare] of text.matchAll(BUN_SCRIPT_RE)) {
    const script = double ?? single ?? bare.replace(/\.+$/, '');
    if (!Object.hasOwn(scripts, script)) missing.add(script);
  }
  return [...missing].map(
    (script) => `${file}: bun run ${script} is not a package.json script.`,
  );
}

function checkRepository(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const list = (dir) => fs.readdirSync(path.join(root, dir)).sort();
  const pkg = JSON.parse(read('package.json'));
  const errors = consistencyErrors(
    pkg.version,
    read('CHANGELOG.md'),
    read(WORKSHOP),
  );
  const docs = list('docs')
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`);
  const skills = list('.agents/skills')
    .map((name) => `.agents/skills/${name}/SKILL.md`)
    .filter((file) => fs.existsSync(path.join(root, file)));
  for (const file of [...skills, 'AGENTS.md', 'README.md', ...docs]) {
    const text = read(file);
    if (file.startsWith('.agents/')) errors.push(...skillErrors(file, text));
    errors.push(...scriptErrors(file, text, pkg.scripts ?? {}));
  }
  return errors;
}

function main() {
  const errors = checkRepository(ROOT);
  if (errors.length) {
    console.error('Documentation consistency checks failed:');
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    console.log(
      'OK: package/changelog versions agree; Workshop BBCode and size, skill frontmatter and documented Bun scripts pass.',
    );
  }
}

if (require.main === module) main();
module.exports = {
  consistencyErrors,
  skillErrors,
  scriptErrors,
  checkRepository,
};
