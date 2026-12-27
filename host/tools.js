'use strict';
const tabId = { type: 'integer', description: 'Tab ID from tabs_context or tabs_create.' };
const ref = { type: 'string', description: 'Element reference from read_page or find, e.g. "ref_12" or "f5:ref_3".' };
const point = (description) => ({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description });
const tool = (name, description, properties, required = [], annotations = {}) =>
  ({ name, description, inputSchema: { type: 'object', properties, required }, annotations });
const RO = { readOnlyHint: true };

module.exports = [
  tool('tabs_context', 'List the Firefox tabs you may use: tabs you opened and tabs the user shared. Call this first.', {}, [], RO),
  tool('tabs_create', 'Open a new tab in a separate Firefox window for Claude, optionally at a URL.', { url: { type: 'string' } }),
  tool('tabs_close', 'Close a tab you opened. A tab shared by the user is only released, not closed.', { tabId }, ['tabId']),
  tool('navigate', 'Go to a URL, or "back", "forward" or "reload". Waits for the page to load.', {
    tabId, url: { type: 'string', description: 'URL (https:// is assumed), "back", "forward" or "reload".' },
  }, ['tabId', 'url']),
  tool('computer', 'Use mouse and keyboard on a page, or take a screenshot. Coordinates are pixels in the most recent screenshot image of the tab. Prefer ref over coordinate for clicks.', {
    tabId,
    action: { type: 'string', enum: ['screenshot', 'zoom', 'left_click', 'right_click', 'double_click', 'triple_click', 'hover', 'left_click_drag', 'type', 'key', 'scroll', 'scroll_to', 'wait'] },
    coordinate: point('[x, y] for clicks, hover and scroll; end point for left_click_drag.'),
    start_coordinate: point('[x, y] start point for left_click_drag.'),
    ref,
    region: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[x0, y0, x1, y1] to enlarge, for zoom.' },
    text: { type: 'string', description: 'Text for type (goes to the focused element). For key: keys separated by spaces, e.g. "Enter", "ctrl+a Backspace", "ArrowDown".' },
    modifiers: { type: 'string', description: 'Held during a click, e.g. "ctrl" or "ctrl+shift".' },
    repeat: { type: 'integer', minimum: 1, maximum: 100, description: 'Repeat count for key.' },
    scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
    scroll_amount: { type: 'number', description: 'Scroll steps of about 100 px each; default 3.' },
    duration: { type: 'number', description: 'Seconds for wait, up to 30.' },
    accept_dialogs: { type: 'boolean', description: 'Answer confirm() dialogs triggered by this action with OK. By default they are cancelled and reported. Only set this if the user approved the action.' },
  }, ['tabId', 'action']),
  tool('read_page', 'Get the page as an indented accessibility-style tree with element refs. Includes iframes and shadow DOM.', {
    tabId,
    filter: { type: 'string', enum: ['all', 'interactive'], description: '"interactive" lists only links, buttons, fields etc. Default "all".' },
    viewport_only: { type: 'boolean', description: 'Only elements currently in view. Default false.' },
    ref: { ...ref, description: 'Only read the subtree of this element.' },
    max_chars: { type: 'integer', description: 'Output limit, default 40000.' },
  }, ['tabId'], RO),
  tool('find', 'Find elements by keywords matched against role, label, text, placeholder and name. Literal matching: use words that appear on the page, in the page language.', {
    tabId, query: { type: 'string' },
  }, ['tabId', 'query'], RO),
  tool('form_input', 'Set the value of a form element: text, number, date, checkbox/radio (true/false) or select (option value or label).', {
    tabId, ref, value: { type: ['string', 'number', 'boolean'] },
  }, ['tabId', 'ref', 'value']),
  tool('get_page_text', 'Get the readable text of the page, preferring the main article.', { tabId, max_chars: { type: 'integer', description: 'Default 50000.' } }, ['tabId'], RO),
  tool('javascript', 'Run JavaScript in the page. The value of the last expression is returned; code containing "await" runs as an async function, use "return" there.', {
    tabId, code: { type: 'string' },
  }, ['tabId', 'code']),
  tool('read_console_messages', 'Read console output and uncaught errors collected since the page loaded.', {
    tabId, pattern: { type: 'string', description: 'Regular expression filter.' }, only_errors: { type: 'boolean' }, limit: { type: 'integer', description: 'Default 100.' }, clear: { type: 'boolean' },
  }, ['tabId'], RO),
  tool('read_network_requests', 'Read requests made by the page (method, status, type, URL; no bodies).', {
    tabId, url_pattern: { type: 'string', description: 'Substring filter.' }, limit: { type: 'integer', description: 'Default 100.' }, clear: { type: 'boolean' },
  }, ['tabId'], RO),
  tool('resize_window', 'Resize the window that contains the tab.', { tabId, width: { type: 'integer' }, height: { type: 'integer' } }, ['tabId', 'width', 'height']),
];
