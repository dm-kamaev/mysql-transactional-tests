/** @type {import('ts-jest/dist/types').InitialOptionsTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  transformIgnorePatterns: ['^.+\\.js$'],
  // modulePathIgnorePatterns: ['ptm'],

  bail: 1,
  verbose: true,
  testPathIgnorePatterns: ['dist'],
  coveragePathIgnorePatterns: ['test/client', 'test/prisma/generated'],
  // automock: false,
  // setupFilesAfterEnv: ['./test/jest-setup.ts'],
  coverageReporters: ['json-summary', 'text', 'lcov'],
  coverageThreshold: {
    global: {
      statements: 80,
    },
  },
};
