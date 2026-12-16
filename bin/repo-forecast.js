#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { forecast, VERSION } from '../src/forecast.js';
import { renderReport } from '../src/report.js';
import { hasCommits, isGitRepo } from '../src/git.js';

const HELP = `
repo-forecast ${VERSION}: a weather forecast for your codebase

Usage
  repo-forecast [path | git-url] [options]

Examples
  repo-forecast                               analyse the repo you are in
  repo-forecast ../my-app --open              analyse another folder and open the report
  repo-forecast https://github.com/expressjs/express

Options
  -o, --out <file>      HTML report path (default: repo-forecast.html)
      --json <file>     also write the raw data as JSON
      --since <date>    only use history after this date, e.g. "2 years ago"
      --horizon <days>  back-test window in days (default: 180, widened to 365 if needed)
      --include-tests   score test files too (excluded by default)
      --no-backtest     skip the accuracy back-test
      --top <n>         storm warnings to print (default: 5)
      --open            open the report in your browser when done
  -q, --quiet           no terminal output except errors
  -h, --help            show this help
  -v, --version         show the version
`;

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = c('1');
const dim = c('2');
const blue = c('34');
const yellow = c('33');
const red = c('31');
const green = c('32');

function fail(msg) {
  console.error(red(`✖ ${msg}`));
  process.exit(1);
}

function openFile(file) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '""', file] : [file];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

const looksLikeUrl = (s) => /^(https?:\/\/|git@|ssh:\/\/)/.test(s);

async function main() {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o', default: 'repo-forecast.html' },
        json: { type: 'string' },
        since: { type: 'string' },
        horizon: { type: 'string' },
        'include-tests': { type: 'boolean', default: false },
        'no-backtest': { type: 'boolean', default: false },
        top: { type: 'string', default: '5' },
        open: { type: 'boolean', default: false },
        quiet: { type: 'boolean', short: 'q', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (err) {
    fail(`${err.message}\nRun repo-forecast --help for usage.`);
  }
  const { values: o, positionals } = args;
  if (o.help) return console.log(HELP);
  if (o.version) return console.log(VERSION);
  const log = o.quiet ? () => {} : (...a) => console.log(...a);
  const target = positionals[0] ?? '.';
  let repo = path.resolve(target);
  let cleanup = null;

  if (looksLikeUrl(target)) {
    const dir = mkdtempSync(path.join(tmpdir(), 'repo-forecast-'));
    cleanup = () => rmSync(dir, { recursive: true, force: true });
    log(dim(`Cloning ${target} …`));
    try {
      execFileSync('git', ['clone', '--quiet', '--bare', target, dir], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      cleanup();
      fail(`Could not clone ${target}: ${String(err.stderr || err.message).trim()}`);
    }
    repo = dir;
  } else if (!isGitRepo(repo)) {
    fail(`${repo} is not inside a git repository.`);
  }
  if (!hasCommits(repo)) {
    cleanup?.();
    fail('This repository has no commits yet, so there is no history to forecast from.');
  }

  const horizon = o.horizon ? Number(o.horizon) : undefined;
  if (o.horizon && !(horizon > 0)) fail('--horizon must be a positive number of days');

  let data;
  try {
    data = await forecast(repo, {
      since: o.since,
      includeTests: o['include-tests'],
      backtest: !o['no-backtest'],
      horizonDays: horizon,
      onProgress: (m) => log(dim(`  ${m} …`)),
    });
  } finally {
    cleanup?.();
  }
  if (looksLikeUrl(target)) data.repo.name = target.replace(/\.git$/, '').split(/[/:]/).pop();
  if (!data.files.length) fail('No source files found to analyse.');

  const out = path.resolve(o.out);
  writeFileSync(out, renderReport(data));
  if (o.json) writeFileSync(path.resolve(o.json), JSON.stringify(data, null, 2));

  const t = data.totals;
  log('');
  log(`${t.climate.weather.icon}  ${bold(`${t.climate.weather.label} in ${data.repo.name}`)}`);
  log(
    dim(
      `   ${(t.climate.fixRatio * 100).toFixed(0)}% of the last ${t.climate.commits} commits were bug fixes · ${t.files} files · ${t.commits} commits · ${t.authors} contributors`,
    ),
  );
  log('');
  log(bold('Storm warnings'));
  const top = Math.max(0, Number(o.top) || 0);
  const riskColor = (r) => (r >= 80 ? red : r >= 60 ? yellow : r >= 40 ? blue : green);
  for (const f of data.files.slice(0, top)) {
    const icon = { storm: '⛈️ ', rain: '🌧️ ', cloudy: '⛅', fair: '🌤️ ', sunny: '☀️ ' }[f.weather];
    log(`  ${icon} ${riskColor(f.risk)(String(f.risk).padStart(3))}  ${f.path}`);
    log(dim(`        ${f.reasons[0]}`));
  }
  const s = data.skill;
  log('');
  if (s && !s.skipped) {
    log(
      `${bold('Forecast accuracy')}  back-tested over ${s.horizonDays} days: top ${s.topK} files were ${green(`${s.lift ? s.lift.toFixed(1) : '?'}×`)} more likely to need a fix (${s.hits}/${s.topK} hit, AUC ${s.auc?.toFixed(2) ?? '—'})`,
    );
  } else if (s) {
    log(dim(`Forecast accuracy: not back-tested (${s.reason})`));
  }
  const hidden = data.coupling.filter((p) => p.hidden).length;
  if (hidden) log(`${bold('Hidden fronts')}      ${hidden} file pairs change together without importing each other`);
  log(`${bold('Bus factor')}         ${data.knowledge.busFactor}`);
  log('');
  log(`📄 Report: ${blue(out)}  ${dim(`(${(data.elapsedMs / 1000).toFixed(1)}s)`)}`);
  if (o.open) openFile(out);
}

main().catch((err) => fail(err.stack || err.message));
