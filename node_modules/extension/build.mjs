import { build, context } from 'esbuild';

const opts = {
  entryPoints: ['src/background.ts', 'src/content.ts'],
  bundle: true,
  format: 'iife',
  target: 'chrome110',
  outdir: 'dist',
  logLevel: 'info',
};

if (process.argv.includes('--watch')) {
  const ctx = await context(opts);
  await ctx.watch();
  console.log('watching...');
} else {
  await build(opts);
}
