// api/delete-site.js — owner-gated deletion: removes the published HTML bytes
// AND the order's photo bytes + rows, then marks deleted. Audit + financial
// rows are retained; personal content is erased.
'use strict';
module.exports = require('./_site-manage').makeHandler('delete');
