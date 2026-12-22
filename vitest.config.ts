import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    // CI runs on ubuntu-latest, which is UTC, and under UTC a date bug that
    // shifts the day cannot express itself — `new Date('2026-01-17')` is still
    // the 17th locally, so a test written to catch it passes against the broken
    // code. This codebase has shipped a day-shift three times; pinning a
    // negative offset means those regressions fail the suite everywhere rather
    // than only on a developer's machine west of Greenwich.
    //
    // The positive-offset direction is covered by construction instead: the
    // day-key tests compose `toCalendarDay` with `parseDisplayDate`, both of
    // which read local parts, so they hold at any offset.
    env: { TZ: 'America/New_York' },
    // Only the frontend needs a DOM. Starting one for every server file was half
    // of the run's time, and slow enough to push server tests past their timeout.
    projects: [
      {
        extends: true,
        test: {
          name: 'client',
          environment: 'happy-dom',
          setupFiles: ['./src/test/setup.ts'],
          include: ['src/**/*.test.{ts,tsx}']
        }
      },
      {
        extends: true,
        test: {
          name: 'server',
          environment: 'node',
          include: ['server/**/*.test.ts']
        }
      }
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      // Application code only: exclude generated output, type-only modules,
      // config, and the tests themselves.
      include: ['src/**/*.{ts,tsx}', 'server/**/*.ts'],
      exclude: [
        'node_modules/',
        'src/test/',
        '**/*.test.{ts,tsx}',
        '**/*.test-helper.ts',
        '**/*.d.ts',
        '**/*.config.*',
        '**/dist/**',
        // Type declarations carry no executable logic
        'src/types/**',
        'server/types/**',
        // Generated shadcn/ui primitives, vendored rather than authored
        'src/components/ui/**'
      ],
      // The bar applies to the layers where defects actually live: money maths,
      // data access, validation and state. React screens are covered by
      // interaction tests rather than by chasing a line percentage through
      // ~21k lines of markup, so they are not held to this threshold.
      thresholds: {
        'src/utils/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
        'src/services/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
        'src/hooks/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
        'src/contexts/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
        'server/services/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
        'server/middleware/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
        'server/utils/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
        'server/shared/**': { statements: 90, branches: 85, functions: 90, lines: 90 }
      }
    }
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      '@shared': path.resolve(import.meta.dirname, './server/shared')
    }
  }
});
