// The site's Export to PDF button serves the committed DEUS-Pitch.pdf; it must show the
// deck as it is now. Fails after any change to the slides until `npm run pdf` is rerun.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { deckFingerprint, paths } from '../../scripts/lib/print-deck.js';

describe('DEUS-Pitch.pdf', () => {
  it('was made from the current deck (else run npm run pdf and commit the PDF and its .sha256)', () => {
    expect(existsSync(paths.pdf)).toBe(true);
    expect(readFileSync(paths.pdfStamp, 'utf8').trim()).toBe(deckFingerprint());
  });

  it('fingerprint is stable and 64 hex characters', () => {
    const a = deckFingerprint();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(deckFingerprint()).toBe(a);
  });
});
