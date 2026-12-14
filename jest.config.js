'use strict';

module.exports = {
  // Ignore build output and nested Claude Code worktrees (full copies of this repo
  // under .claude/worktrees/) so their tests and package.json files are not picked up.
  modulePathIgnorePatterns: ['<rootDir>/.homeybuild/', '<rootDir>/.claude/'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/.homeybuild/', '<rootDir>/.claude/'],
  // Every runtime file counts, also one no test requires (not only those a test loads); test
  // helpers and scripts do not
  collectCoverageFrom: ['app.js', 'api.js', 'lib/**/*.js', 'drivers/**/*.js', '!**/__tests__/**'],
  // Enforced by `npm run test:coverage` (CI), a little below the coverage when it was set
  // (96 % statements, lines and functions, 92 % branches, over every runtime file). Raise it when
  // coverage grows; lower it only with a reason in the pull request.
  coverageThreshold: {
    global: {
      statements: 95,
      branches: 90,
      functions: 95,
      lines: 95,
    },
  },
};
