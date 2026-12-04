// api/delete-site.js — owner-gated deletion (marks deleted; bytes retained
// for abuse review and purged by retention policy, never served again).
'use strict';
module.exports = require('./_site-manage').makeHandler('delete');
