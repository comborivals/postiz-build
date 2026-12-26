// Tests of the chunked-upload overlay (comborivals/postiz-build). Upstream has
// no runnable unit-test setup, so this config runs only our spec, with the
// jest and ts-jest already in the monorepo's dev dependencies.
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  testMatch: [
    '<rootDir>/src/upload/chunked.upload.store.spec.ts',
    '<rootDir>/src/upload/upload.ticket.spec.ts',
    '<rootDir>/src/posts/post.content.update.spec.ts',
    '<rootDir>/src/integrations/social/snapchat.api.spec.ts',
    '<rootDir>/src/integrations/social/tiktok-browser.api.spec.ts',
  ],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        diagnostics: false,
        tsconfig: {
          module: 'commonjs',
          target: 'es2022',
          esModuleInterop: true,
          isolatedModules: true,
          types: ['node', 'jest'],
        },
      },
    ],
  },
};
