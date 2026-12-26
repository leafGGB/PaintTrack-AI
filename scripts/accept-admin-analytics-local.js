'use strict';

const { runAnalyticsAcceptance } = require('./accept-admin-readonly-local');

if (require.main === module) {
    runAnalyticsAcceptance({ args: process.argv.slice(2), environment: process.env }).then(({ exitCode, report, log }) => {
        process.exitCode = exitCode;
        console.log(JSON.stringify({ ...report, log }, null, 2));
    }).catch(() => {
        process.exitCode = 1;
        console.log(JSON.stringify({ scope: 'admin-analytics-local', status: 'failed', code: 'ACCEPTANCE_FAILED' }));
    });
}

module.exports = { runAnalyticsAcceptance };
