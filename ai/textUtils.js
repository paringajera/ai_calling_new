/**
 * ai/textUtils.js
 * Small text-cleanup helpers shared across TTS provider implementations.
 */

/**
 * Strip common markdown formatting from LLM output before it reaches TTS —
 * a spoken reply should never contain **bold**, headers, or bullet markers.
 * @param {string} text
 * @returns {string}
 */
function stripMarkdown(text) {
    return text
        .replace(/\*\*(.+?)\*\*/g, '$1')       // **bold**
        .replace(/__(.+?)__/g, '$1')            // __bold__
        .replace(/\*(.+?)\*/g, '$1')            // *italic*
        .replace(/_(.+?)_/g, '$1')              // _italic_
        .replace(/`{1,3}([^`]+?)`{1,3}/g, '$1') // `code` / ```code```
        .replace(/^#{1,6}\s+/gm, '')            // # headers
        .replace(/^\s*[-*+]\s+/gm, '')          // bullet list markers
        .trim();
}

module.exports = { stripMarkdown };
