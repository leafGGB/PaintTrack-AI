'use strict';

const { runProvidersAcceptance } = require('./accept-admin-readonly-local');

if (require.main === module) {
    runProvidersAcceptance({ args: process.argv.slice(2), environment: process.env }).then(({ exitCode, report, log }) => {
        process.exitCode = exitCode;
        console.log(JSON.stringify({ ...report, log }, null, 2));
    }).catch(() => {
        process.exitCode = 1;
        console.log(JSON.stringify({ scope: 'admin-providers-local', status: 'failed', code: 'ACCEPTANCE_FAILED' }));
    });
}

module.exports = { runProvidersAcceptance };
