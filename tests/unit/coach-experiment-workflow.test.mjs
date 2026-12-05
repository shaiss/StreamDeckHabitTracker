// Regression pins for #115 coach-experiment.yml hygiene. These tests assert
// only the committed workflow: least-privilege permissions, HABIT_KEY via
// the experiment step env, and the experiment curl's x-habit-key header.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW = join(ROOT, '.github/workflows/coach-experiment.yml');

const SECRET_IN_RUN_RE = /\$\{\{\s*secrets\.HABIT_KEY\s*\}\}/;
const SECRET_ENV_RE = /^\s*HABIT_KEY:\s*\$\{\{\s*secrets\.HABIT_KEY\s*\}\}\s*$/m;
// Real line: RESP=$(curl -sS --max-time 120 -H "x-habit-key: $HABIT_KEY" "$URL")
// Comment lines (first non-space is #) are stripped before this is applied.
const EXPERIMENT_CURL_HEADER = new RegExp(
  String.raw`curl\b[^\n]*-H\s+"x-habit-key:\s*(?:\$HABIT_KEY|\$\{HABIT_KEY\})"[^\n]*"\$URL"`
);

function loadWorkflow() {
  assert.ok(existsSync(WORKFLOW), 'coach-experiment.yml must exist');
  const text = readFileSync(WORKFLOW, 'utf8');
  assert.ok(text.trim().length > 0, 'coach-experiment.yml must be non-empty');
  return text;
}

function leading(line) {
  return line.match(/^(\s*)/)[1].length;
}

/** Drop lines whose first non-space character is `#`. */
function uncommentedLines(text) {
  return text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

function hasExperimentCurlHeader(body) {
  return EXPERIMENT_CURL_HEADER.test(uncommentedLines(body));
}

/** Text before the top-level `jobs:` key. */
function preambleBeforeJobs(text) {
  const m = text.match(/^jobs:\s*$/m);
  assert.ok(m, 'workflow must declare a top-level jobs: key');
  return text.slice(0, m.index);
}

/** The `experiment:` job block under top-level `jobs:`. */
function experimentJob(text) {
  const jobs = text.match(/^jobs:\s*$/m);
  assert.ok(jobs, 'workflow must declare a top-level jobs: key');
  const rest = text.slice(jobs.index);
  const job = rest.match(/^(\s+)experiment:\s*$/m);
  assert.ok(job, 'workflow must declare a jobs.experiment job');
  const indent = job[1].length;
  const lines = rest.slice(job.index).split('\n');
  const chunk = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '') {
      chunk.push(lines[i]);
      continue;
    }
    if (leading(lines[i]) <= indent) break;
    chunk.push(lines[i]);
  }
  return chunk.join('\n');
}

/** The first named step under jobs.experiment.steps. */
function experimentStep(text) {
  const job = experimentJob(text);
  const steps = job.match(/^(\s+)steps:\s*$/m);
  assert.ok(steps, 'experiment job must declare steps:');
  const stepsBlock = job.slice(steps.index);
  const step = stepsBlock.match(/^(\s+)-\s+name:.+$/m);
  assert.ok(step, 'experiment job must have a named step');
  const indent = step[1].length;
  const lines = stepsBlock.slice(step.index).split('\n');
  const chunk = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '') {
      chunk.push(lines[i]);
      continue;
    }
    if (leading(lines[i]) <= indent) break;
    chunk.push(lines[i]);
  }
  return chunk.join('\n');
}

/** Bodies of `run: |` blocks (the form used in the committed workflow). */
function runScriptBodies(text) {
  const bodies = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)run:\s*\|\s*$/);
    if (!m) continue;
    const indent = m[1].length;
    const chunk = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === '') {
        chunk.push(lines[j]);
        continue;
      }
      if (leading(lines[j]) <= indent) break;
      chunk.push(lines[j]);
      i = j;
    }
    bodies.push(chunk.join('\n'));
  }
  return bodies;
}

test('coach-experiment.yml exists and is non-empty', () => {
  loadWorkflow();
});

test('top-level permissions: {} appears before jobs:', () => {
  const preamble = preambleBeforeJobs(loadWorkflow());
  assert.match(
    preamble,
    /^permissions:\s*\{\s*\}\s*$/m,
    'expected top-level permissions: {} before jobs:'
  );
});

test('HABIT_KEY is set in the experiment step env, not in run text', () => {
  const text = loadWorkflow();
  const step = experimentStep(text);
  assert.match(step, /^\s*env:\s*$/m, 'experiment step must declare an env: block');
  assert.match(
    step,
    SECRET_ENV_RE,
    'HABIT_KEY must be set from secrets in the experiment step env'
  );

  const bodies = runScriptBodies(step);
  assert.ok(bodies.length > 0, 'expected a run: | script body');
  for (const body of bodies) {
    assert.doesNotMatch(
      body,
      SECRET_IN_RUN_RE,
      'run: script body must not contain ${{ secrets.HABIT_KEY }}'
    );
  }
});

test('experiment curl sends x-habit-key and does not put the key in the URL', () => {
  const bodies = runScriptBodies(experimentStep(loadWorkflow()));
  assert.equal(bodies.length, 1, 'committed workflow has one run: | body');
  const body = bodies[0];

  assert.match(
    body,
    /URL="\$BASE\/api\/experiment\?/,
    'run script must assign the experiment URL'
  );
  assert.doesNotMatch(
    body,
    /[?&]key=/,
    'experiment URL must not carry ?key= / &key='
  );
  assert.ok(
    hasExperimentCurlHeader(body),
    'experiment curl must send -H "x-habit-key: $HABIT_KEY" (or ${HABIT_KEY}) to "$URL"'
  );
});

test('header assertion fails if the experiment curl omits x-habit-key', () => {
  const body = runScriptBodies(experimentStep(loadWorkflow()))[0];
  const stripped = body.replace(
    /-H\s+"x-habit-key:\s*(?:\$HABIT_KEY|\$\{HABIT_KEY\})"\s*/,
    ''
  );
  assert.ok(hasExperimentCurlHeader(body));
  assert.ok(
    !hasExperimentCurlHeader(stripped),
    'removing the header from the curl line must fail the header check'
  );
});

test('header assertion fails if the only matching curl is commented out', () => {
  const body = [
    'URL="$BASE/api/experiment?run=1"',
    '# RESP=$(curl -sS --max-time 120 -H "x-habit-key: $HABIT_KEY" "$URL")',
    'RESP=$(curl -sS --max-time 120 "$URL")',
  ].join('\n');
  assert.ok(
    EXPERIMENT_CURL_HEADER.test(body),
    'sanity: the commented line would match if comments were not stripped'
  );
  assert.ok(
    !hasExperimentCurlHeader(body),
    'a commented-out curl line must not satisfy the header check'
  );
});

test('experiment step is taken from jobs.experiment, not an earlier job', () => {
  const yaml = [
    'permissions: {}',
    'jobs:',
    '  decoy:',
    '    steps:',
    '      - name: Run experiment on the live deployment',
    '        env:',
    '          HABIT_KEY: decoy-value',
    '        run: |',
    '          echo "decoy step"',
    '  experiment:',
    '    steps:',
    '      - name: Run experiment on the live deployment',
    '        env:',
    '          HABIT_KEY: ${{ secrets.HABIT_KEY }}',
    '        run: |',
    '          URL="$BASE/api/experiment?run=1"',
    '          RESP=$(curl -sS --max-time 120 -H "x-habit-key: $HABIT_KEY" "$URL")',
  ].join('\n');
  const step = experimentStep(yaml);
  assert.match(step, SECRET_ENV_RE);
  assert.doesNotMatch(
    step,
    /decoy-value|decoy step/,
    'a same-named step in an earlier job must not be selected'
  );
  assert.ok(hasExperimentCurlHeader(runScriptBodies(step)[0]));
});
