const fs = require('node:fs');
if (fs.existsSync('/tmp/fail-browser')) process.exit(1);
if (process.argv.includes('--watch')) setInterval(() => {}, 1000);
