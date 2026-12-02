// Découpe le texte d'une carte en segments texte / code (logique pure).
// Les blocs ``` sont du code ; la réponse d'une carte `type=code` sans bloc est entièrement du code.

export function splitContent(text, { type = 'texte', isAnswer = false } = {}) {
  const src = text ?? '';
  if (!src.includes('```')) {
    const kind = type === 'code' && isAnswer ? 'code' : 'text';
    return src.trim() ? [{ kind, value: src.trim() }] : [];
  }
  return src
    .split('```')
    .map((part, i) => {
      if (!(i % 2)) return { kind: 'text', value: part.trim() };
      // Partie impaire = bloc de code. En-tête facultatif : langage, puis nom de fichier
      // (```python agent.py) affiché dans l'onglet du bloc.
      const head = part.match(HEADER);
      const value = (head ? part.slice(head[0].length) : part).replace(/\r?\n$/, '');
      return head?.[1] ? { kind: 'code', value, file: head[1] } : { kind: 'code', value };
    })
    .filter((s) => s.value);
}

const HEADER = /^[\w+#-]*(?:[ \t]+([\w.\/-]+\.\w+))?[ \t]*\r?\n/;

/** Remplace l'indentation en tête de ligne (HTML highlight.js) par des guides, un par niveau de 4 espaces. */
export function indentGuides(lineHtml) {
  const lead = /^ +/.exec(lineHtml)?.[0].length ?? 0;
  const levels = Math.floor(lead / 4);
  if (!levels) return lineHtml;
  return '<span class="ig">    </span>'.repeat(levels) + lineHtml.slice(levels * 4);
}

/** Découpe le texte autour des `code en ligne` : segments { kind: 'text' | 'inline', value }. */
export function splitInline(text) {
  const parts = String(text ?? '').split(/`([^`\n]+)`/);
  return parts
    .map((value, i) => ({ kind: i % 2 ? 'inline' : 'text', value }))
    .filter((s) => s.value);
}

/** Vrai si chaque ligne non vide est un commentaire Python (`# …`). */
export function isCommentOnly(code) {
  const lines = String(code ?? '').split(/\r?\n/).filter((l) => l.trim());
  return lines.length > 0 && lines.every((l) => l.trim().startsWith('#'));
}

/** Retire les marqueurs `#` d'un bloc de commentaires pour l'afficher comme du texte. */
export function uncomment(code) {
  return String(code ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^#+ ?/, ''))
    .join('\n')
    .trim();
}

/**
 * Découpe le HTML produit par highlight.js en lignes, en refermant puis rouvrant les <span>
 * ouverts à chaque retour à la ligne (une chaîne ou un commentaire peut couvrir plusieurs lignes).
 */
export function splitHighlightedLines(html) {
  const lines = [];
  const open = [];
  let line = '';
  for (const token of String(html ?? '').split(/(<span[^>]*>|<\/span>)/)) {
    if (!token) continue;
    if (token.startsWith('<span')) {
      open.push(token);
      line += token;
    } else if (token === '</span>') {
      open.pop();
      line += token;
    } else {
      const pieces = token.split('\n');
      pieces.forEach((piece, i) => {
        if (i) {
          lines.push(line + '</span>'.repeat(open.length));
          line = open.join('');
        }
        line += piece;
      });
    }
  }
  lines.push(line);
  return lines;
}
