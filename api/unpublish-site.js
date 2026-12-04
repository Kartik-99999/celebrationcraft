// api/unpublish-site.js — owner-gated unpublish (reversible via republish).
'use strict';
module.exports = require('./_site-manage').makeHandler('unpublish');
