import { test } from 'node:test';
import assert from 'node:assert/strict';

import { splitInline, isCommentOnly, uncomment, splitHighlightedLines, colorIdentifiers } from '../docs/js/content.js';

test('splitInline : extrait le code en ligne entre backticks', () => {
  assert.deepEqual(splitInline('Que renvoie `v.model_dump()` si `v` est un `Verdict` ?'), [
    { kind: 'text', value: 'Que renvoie ' },
    { kind: 'inline', value: 'v.model_dump()' },
    { kind: 'text', value: ' si ' },
    { kind: 'inline', value: 'v' },
    { kind: 'text', value: ' est un ' },
    { kind: 'inline', value: 'Verdict' },
    { kind: 'text', value: ' ?' },
  ]);
  assert.deepEqual(splitInline('sans code'), [{ kind: 'text', value: 'sans code' }]);
  assert.deepEqual(splitInline('un ` seul'), [{ kind: 'text', value: 'un ` seul' }]);
});

test('isCommentOnly / uncomment : réponse faite uniquement de commentaires', () => {
  const src = '# Rien, aucune erreur.\n# Un TypedDict n\'est qu\'une annotation.';
  assert.equal(isCommentOnly(src), true);
  assert.equal(uncomment(src), 'Rien, aucune erreur.\nUn TypedDict n\'est qu\'une annotation.');
  assert.equal(isCommentOnly('x = 1  # commentaire'), false);
  assert.equal(isCommentOnly('   '), false);
});

test('splitHighlightedLines : une ligne par retour, spans refermés puis rouverts', () => {
  const html = 'a = <span class="hljs-string">"""x\ny"""</span>\nb';
  assert.deepEqual(splitHighlightedLines(html), [
    'a = <span class="hljs-string">"""x</span>',
    '<span class="hljs-string">y"""</span>',
    'b',
  ]);
  assert.deepEqual(splitHighlightedLines('seule'), ['seule']);
  assert.deepEqual(splitHighlightedLines(''), ['']);
});

test('splitContent : nom de fichier facultatif dans l\'en-tête du bloc', async () => {
  const { splitContent } = await import('../docs/js/content.js');
  assert.deepEqual(splitContent('Q ?\n```python agent.py\nx = 1\n```'), [
    { kind: 'text', value: 'Q ?' },
    { kind: 'code', value: 'x = 1', file: 'agent.py' },
  ]);
  assert.deepEqual(splitContent('```python\nx = 1\n```'), [{ kind: 'code', value: 'x = 1' }]);
  assert.deepEqual(splitContent('```\nx = 1\n```'), [{ kind: 'code', value: 'x = 1' }]);
});

test('indentGuides : un guide par niveau de 4 espaces en tête de ligne', async () => {
  const { indentGuides } = await import('../docs/js/content.js');
  const g = '<span class="ig">    </span>';
  assert.equal(indentGuides('x = 1'), 'x = 1');
  assert.equal(indentGuides('    x'), `${g}x`);
  assert.equal(indentGuides('         x'), `${g}${g} x`);
  assert.equal(indentGuides('  x'), '  x');
});

test('colorIdentifiers : appels de fonction et variables, sans toucher aux chaînes', () => {
  const html = 'v = df[<span class="hljs-string">&quot;m&quot;</span>].head(<span class="hljs-number">5</span>)';
  assert.equal(
    colorIdentifiers(html),
    '<span class="hljs-variable">v</span> = <span class="hljs-variable">df</span>[<span class="hljs-string">&quot;m&quot;</span>]'
      + '.<span class="hljs-title function_ invoke__">head</span>(<span class="hljs-number">5</span>)',
  );
  // Les entités HTML (&gt;) restent intactes.
  assert.equal(colorIdentifiers('a &gt; b'), '<span class="hljs-variable">a</span> &gt; <span class="hljs-variable">b</span>');
  // Les paramètres sont colorés, pas les commentaires.
  assert.equal(
    colorIdentifiers('<span class="hljs-params">df</span><span class="hljs-comment"># df</span>'),
    '<span class="hljs-params"><span class="hljs-variable">df</span></span><span class="hljs-comment"># df</span>',
  );
});
