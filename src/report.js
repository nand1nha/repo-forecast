// Builds a single, self-contained HTML file (no network needed to view it).
import { readFileSync } from 'node:fs';

const asset = (name) => readFileSync(new URL(`./client/${name}`, import.meta.url), 'utf8');

/** Serialise data so it is safe inside a <script> element. */
export function safeJson(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c');
}

export function renderReport(data) {
  const title = `${data.repo.name} · Repo Forecast`.replace(/[<&]/g, '');
  // Function replacers so "$&"-style sequences in the content are left alone.
  return asset('template.html')
    .replace('__TITLE__', () => title)
    .replace('/*__STYLE__*/', () => asset('style.css'))
    .replace('/*__DATA__*/', () => safeJson(data))
    .replace('/*__SCRIPT__*/', () => asset('app.js'));
}
