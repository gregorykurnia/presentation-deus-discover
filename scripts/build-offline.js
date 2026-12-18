// Offline build: one self-contained deck.html (inline CSS, JS, deck content, font as a
// data: URI) that works from file://, plus dist/offline/ (deck.html + only the
// referenced images that exist) as a copy-to-USB bundle.
//
//   npm run export:offline [-- --source local|published]
//
// Approach: Vite's programmatic build() of present.html (kept in memory, nothing
// written by Vite), then a small inline step below. vite-plugin-singlefile was not
// added: the step is ~20 lines and keeps the first classic <script> (the readable
// SHOW_PLACEHOLDER_HIGHLIGHT flag, Ruling R1a) exactly as authored.
import { build } from 'vite';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nullMissingSrcs, startsWithFlagScript } from './lib/offline-transform.js';
import { deckAssets, paths, pdfIsStale } from './lib/print-deck.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// dist/offline/ and deck.html, or under DECK_OUT_DIR (see scripts/lib/print-deck.js).
const outDir = paths.offlineDir;

function parseArgs(argv) {
  const i = argv.indexOf('--source');
  const eq = argv.find((a) => a.startsWith('--source='));
  return { source: eq ? eq.slice('--source='.length) : i >= 0 ? argv[i + 1] : 'local' };
}

/**
 * The deck bundled in place of content/deck.json: the DECK_FILE deck when set.
 * Ruling R3: repo-relative srcs whose file is not on disk become null in the built
 * deck (the deck file itself is untouched).
 */
function nullMissingAssets() {
  return {
    name: 'deus-null-missing-assets',
    enforce: 'pre', // run before Vite's JSON plugin turns the file into a JS module
    transform(code, id) {
      if (!id.split('?')[0].endsWith(`${join('content', 'deck.json')}`)) return null;
      const deck = JSON.parse(readFileSync(paths.deckFile, 'utf8'));
      nullMissingSrcs(deck, (p) => existsSync(join(root, p)));
      return { code: JSON.stringify(deck), map: null };
    },
  };
}

/** Escapes text placed inside an inline <script>/<style> so it cannot close the tag early. */
const safeInline = (s, tag) => s.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1');

async function buildHtml() {
  const result = await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [nullMissingAssets()],
    build: {
      write: false,
      assetsInlineLimit: 100_000_000, // DM Sans woff2 becomes a data: URI
      cssCodeSplit: false,
      modulePreload: false,
      // present.js loads the deck with import() (so ?source=draft never fetches it);
      // inlined here so the offline file stays one script.
      rollupOptions: { input: join(root, 'present.html'), output: { codeSplitting: false } },
    },
  });
  const files = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
  const htmlFile = files.find((f) => f.fileName.endsWith('.html'));
  let html = String(htmlFile.source);
  const byName = new Map(files.map((f) => [f.fileName, f]));
  const lookup = (href) => byName.get(href.replace(/^\.?\//, ''));

  html = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (m, href) => {
    const css = lookup(href);
    return css ? `<style>\n${safeInline(String(css.source), 'style')}\n  </style>` : m;
  });
  html = html.replace(/<script\b[^>]*type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (m, src) => {
    const js = lookup(src);
    return js ? `<script type="module">\n${safeInline(js.code, 'script')}\n  </script>` : m;
  });
  html = html.replace(/\s*<link\b[^>]*rel="modulepreload"[^>]*>/g, '');

  const leftover = html.match(/<(script|link)\b[^>]*(src|href)="(?!data:|#)[^"]*"/);
  if (leftover) throw new Error(`deck.html still references an external file: ${leftover[0]}`);
  if (!startsWithFlagScript(html)) {
    throw new Error('first <script> must be the classic SHOW_PLACEHOLDER_HIGHLIGHT flag script (R1a)');
  }
  return html;
}

async function main() {
  const { source } = parseArgs(process.argv.slice(2));
  if (source === 'published') {
    console.error('--source published is available after Phase 3 (Task 12)');
    process.exit(1);
  }
  if (source !== 'local') {
    console.error(`unknown --source "${source}" (expected local)`);
    process.exit(1);
  }

  const deck = JSON.parse(readFileSync(paths.deckFile, 'utf8'));
  let html = await buildHtml();
  // A deck may name its own page language and tab title (the Indonesian site: lang "id").
  if (deck.lang) html = html.replace(/<html lang="[^"]*">/, `<html lang="${deck.lang}">`);
  if (deck.title) html = html.replace(/<title>[^<]*<\/title>/, `<title>${deck.title.replace(/[<&]/g, '')}</title>`);

  const assets = deckAssets(deck);

  // Export to PDF button: only with a PDF made from this exact deck (npm run pdf), so the
  // download always matches the slides. On Vercel a PDF left behind by a deck change fails
  // the build (the live site and its PDF stay as they were); locally it only warns, because
  // npm run pdf itself builds first.
  const pdfName = basename(paths.pdf);
  const withPdf = existsSync(paths.pdf) && !pdfIsStale();
  if (withPdf) {
    html = html.replace('</head>', `  <meta name="deck-pdf" content="${pdfName}">\n</head>`);
  } else if (existsSync(paths.pdf)) {
    const msg = `${pdfName} was made from an older deck: run npm run pdf and commit ${pdfName} and ${basename(paths.pdfStamp)}`;
    if (process.env.VERCEL) throw new Error(msg);
    console.warn(`${msg} (no Export to PDF button in this build)`);
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'assets'), { recursive: true });
  writeFileSync(join(outDir, 'deck.html'), html);
  for (const p of assets) {
    mkdirSync(dirname(join(outDir, p)), { recursive: true });
    cpSync(join(root, p), join(outDir, p));
  }
  if (withPdf) cpSync(paths.pdf, join(outDir, pdfName));
  writeFileSync(paths.deckHtml, html);

  const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
  const where = (p) => (relative(root, p).startsWith('..') ? p : relative(root, p));
  console.log(`${where(paths.deckHtml)}: ${kb(statSync(paths.deckHtml).size)}`);
  console.log(`${where(outDir)}/: deck.html + ${assets.length} assets${withPdf ? ` + ${pdfName}` : ''}`);
  for (const p of assets) console.log(`  ${p}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
