/**
 * dsh-turn-pins — host half.
 *
 * Deliberately empty. Everything this plugin does is browser-side: it injects a
 * pin button into each chat response, keeps the pinned list in `localStorage`,
 * and scrolls the transcript. No tools, no prompt text, no session events — so
 * it has no effect on what the model sees.
 *
 * It exists only so the bundle is a complete Cordis plugin (the browser half is
 * declared separately through `dsh.client` in package.json).
 */

const PKG = 'dsh-turn-pins';

module.exports = {
  name: PKG,
  apply() {
    /* no host work; the browser half owns all state */
  },
};
