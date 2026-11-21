/**
 * Prettier for the Script Editor's Format Document. Text in, text out: no
 * editor in here, so it can be tested alone (scriptPrettier.test.js).
 *
 * Prettier is loaded the first time it is needed, so it never slows down
 * the start of the app.
 */

const OPTIONS = {
  printWidth: 100,
  tabWidth: 2,
  singleQuote: true,
  semi: true,
  trailingComma: 'all',
  endOfLine: 'lf',
};

let loading = null;

function loadPrettier() {
  if (!loading) {
    loading = Promise.all([
      import('prettier/standalone'),
      import('prettier/plugins/babel'),
      import('prettier/plugins/estree'),
    ]).catch((err) => {
      loading = null; // try again next time
      throw err;
    });
  }
  return loading;
}

/**
 * The text, formatted by Prettier. Returns null when it cannot be formatted
 * (for example a syntax error), so the caller can fall back to something safer.
 *
 * @param {string} text
 * @returns {Promise<string|null>}
 */
export async function prettifyScript(text) {
  try {
    const [prettier, babel, estree] = await loadPrettier();
    const format = prettier.format || prettier.default?.format;
    return await format(text, {
      ...OPTIONS,
      parser: 'babel',
      plugins: [babel.default || babel, estree.default || estree],
    });
  } catch {
    return null;
  }
}