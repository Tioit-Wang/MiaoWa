'use strict';

const history = require('./data-history.cjs');
const daily = require('./data-daily.cjs');
const agent = require('./data-agent.cjs');

module.exports.cases = {
  'E2E-DATA-01': { priority: 'P0', phases: [history.layout] },
  'E2E-DATA-02': { priority: 'P1', phases: [history.paginate] },
  'E2E-DATA-03': { priority: 'P0', phases: [agent.origins] },
  'E2E-DATA-04': { priority: 'P0', phases: [history.restoreBody] },
  'E2E-DATA-05': { priority: 'P0', phases: [history.publishLock] },
  'E2E-DATA-06': { priority: 'P0', phases: [agent.publishedAgent] },
  'E2E-DATA-07': { priority: 'P0', phases: [history.unlock] },
  'E2E-DATA-08': { priority: 'P0', phases: [daily.singleGoal] },
  'E2E-DATA-09': { priority: 'P0', phases: [daily.realFirstLast] },
  'E2E-DATA-10': { priority: 'P1', phases: [daily.formatting] },
  'E2E-DATA-11': { priority: 'P1', phases: [daily.replaceUndo] },
  'E2E-DATA-12': { priority: 'P0', phases: [daily.multiChapter] },
  'E2E-DATA-13': { priority: 'P0', phases: [daily.beforeRestart, daily.afterRestart] },
  'E2E-DATA-14': { priority: 'P1', phases: [daily.controlledMidnight] },
  'E2E-DATA-15': { priority: 'P1', phases: [agent.legacyAndAttributes] },
};
