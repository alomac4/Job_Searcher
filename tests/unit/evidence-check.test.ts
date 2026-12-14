import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEvidenceText } from '../../packages/research/src/evidence-check.js';
test('static evidence checks normalize text only, exclude scripts/templates/comments, and never interpret eligibility', () => {
  const html = '<p>We hire <b>engineers</b> in the United&nbsp;States.</p><script>Secret script quote</script><template>Secret template quote</template><!-- Secret comment quote -->';
  const found = checkEvidenceText(html, 'We hire engineers in the United States.'); assert.equal(found.result, 'quote-found'); assert.match(found.contentHash, /^[a-f0-9]{64}$/);
  for (const quote of ['Secret script quote', 'Secret template quote', 'Secret comment quote', 'we hire engineers', 'We hire all remote engineers']) assert.equal(checkEvidenceText(html, quote).result, 'quote-not-found');
  assert.throws(() => checkEvidenceText(html, '')); assert.throws(() => checkEvidenceText(html, 'x'.repeat(2001)));
});